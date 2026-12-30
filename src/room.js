import { DurableObject } from "cloudflare:workers";
import { LEVELS, DAILY, DAILY_START, neighbours, placeMines, count, reveal, isWin } from "./game.js";
import { sign, verifySession } from "./session.js";

const today = () => new Date().toISOString().slice(0, 10);

// Opens a tile, or the unflagged neighbours of an open number.
function play(game, level, cell, flags) {
  const { mines, open: before } = game;
  let targets = [cell];
  if (before.includes(cell)) {
    // A plain tap that an earlier move already opened changes nothing.
    targets = [];
    if (Array.isArray(flags)) {
      const closed = neighbours(cell, level).filter((n) => !before.includes(n));
      if (closed.filter((n) => flags.includes(n)).length !== count(cell, mines, level)) return null;
      targets = closed.filter((n) => !flags.includes(n));
    }
  }
  const hit = targets.find((t) => mines.includes(t));
  const open = reveal(targets, mines, before, level);
  const status = hit !== undefined ? "lost" : isWin(open, level) ? "won" : "playing";
  const time = status === "playing" ? null : Date.now() - game.started;
  return { ...game, open, status, hit, time };
}

function view(game, level) {
  return {
    status: game.status,
    time: game.time,
    elapsed: Date.now() - game.started,
    hit: game.hit,
    day: game.day,
    cells: game.open.map((i) => [i, count(i, game.mines, level)]),
    mines: game.status === "playing" ? undefined : game.mines,
  };
}

const MAX_VIEWERS = 20;
// A link stops working after this long without a game.
const IDLE_MS = 2 * 3600e3;

// One Room per player. It holds their current game and talks to them over a WebSocket.
export class Room extends DurableObject {
  async fetch(req) {
    if (req.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    // Hibernation API: an idle socket doesn't keep the object billed as running.
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ user: new URL(req.url).searchParams.get("user") });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return ws.close(1003, "bad message"); }
    const { user, authed, viewing } = ws.deserializeAttachment();
    // Viewers only watch: nothing they send after joining does anything.
    if (viewing) return;

    // The first message proves who is connected, which keeps the token out of logged URLs.
    if (!authed) {
      const who = await verifySession(msg?.auth, this.env.SESSION_SECRET);
      if (!who) return ws.close(4001, "unauthorized");
      if (msg.watch !== undefined) return this.join(ws, user, msg.watch);
      if (who.id !== user) return ws.close(4001, "unauthorized");
      ws.serializeAttachment({ user, authed: true });
      ws.send(JSON.stringify({ ready: true, sharing: Boolean(await this.watch()) }));
      return this.countViewers();
    }

    if (msg.type === "flags") return this.relayFlags(msg);

    let result;
    try {
      if (msg.type === "board") return await this.showBoard(msg);
      if (msg.type === "stop") return await this.endWatch();
      if (msg.type === "invite") result = await this.invite(msg);
      else if (msg.daily) {
        // The daily board is never shown to viewers. They are told to wait instead.
        await this.showBoard({ daily: true });
        result = await this.daily(user, msg);
      } else result = await this.move(user, msg);
    }
    catch (e) { console.error(e); result = { error: "something went wrong" }; }
    ws.send(JSON.stringify({ id: msg.id, ...result }));
  }

  async move(user, { gameId, level: key, cell, flags }) {
    if (!Object.hasOwn(LEVELS, key) || typeof gameId !== "string" || !/^[0-9a-f-]{36}$/.test(gameId)) return { error: "bad request" };
    const level = LEVELS[key];
    if (!Number.isInteger(cell) || cell < 0 || cell >= level.cols * level.rows) return { error: "bad cell" };

    this.game ??= await this.ctx.storage.get("game");
    let game = this.game;
    if (game?.id !== gameId) {
      // Reroll boards the first tap would clear outright, which would score 0.00s.
      let mines;
      do mines = placeMines(cell, level);
      while (isWin(reveal([cell], mines, [], level), level));
      game = { id: gameId, level: key, mines, open: [], status: "playing", started: Date.now() };
    }
    if (game.level !== key || game.status !== "playing") return { error: "no active game" };

    const next = play(game, level, cell, flags);
    if (!next) return { error: "flags don't match" };

    let best = false;
    if (next.status === "won") {
      const previous = await this.env.DB.prepare(
        "SELECT best_ms FROM scores WHERE level = ? AND user_id = ?"
      ).bind(key, user).first();
      best = !previous || next.time < previous.best_ms;
      await this.env.DB.prepare("INSERT OR IGNORE INTO games (id, user_id, level, status, time_ms) VALUES (?, ?, ?, 'won', ?)")
        .bind(gameId, user, key, next.time).run();
    }
    this.game = next;
    await this.ctx.storage.put("game", next);
    const state = view(next, level);
    if (await this.showBoard({ gameId, level: key }, false)) this.toViewers({ state, gameId, level: key, from: cell });
    return { ...state, best };
  }

  async watch() {
    const watch = await this.ctx.storage.get("watch");
    return watch && watch.expires > Date.now() ? watch : null;
  }

  viewers() {
    return this.ctx.getWebSockets().filter((s) => s.readyState === 1 && s.deserializeAttachment()?.viewing);
  }

  hosts() {
    return this.ctx.getWebSockets().filter((s) => {
      const a = s.deserializeAttachment();
      return s.readyState === 1 && a?.authed && !a.viewing;
    });
  }

  toViewers(data) {
    for (const s of this.viewers()) s.send(JSON.stringify(data));
  }

  // Tells the player how many are watching. They answer a rise by sending their flags.
  countViewers(leaving) {
    const viewers = this.viewers().filter((s) => s !== leaving).length;
    for (const s of this.hosts()) s.send(JSON.stringify({ viewers }));
  }

  async invite(board) {
    let watch = await this.watch();
    if (!watch) {
      await this.endWatch();
      const code = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
      watch = { code, expires: Date.now() + IDLE_MS };
      await this.ctx.storage.put("watch", watch);
    }
    await this.showBoard(board, false);
    return { code: watch.code };
  }

  // Records which board the player is on. Returns whether anyone is allowed to see it.
  async showBoard({ gameId, level, daily }, announce = true) {
    const watch = await this.watch();
    if (!watch) {
      await this.endWatch();
      return false;
    }
    if (!daily && (!Object.hasOwn(LEVELS, level) || typeof gameId !== "string" || !/^[0-9a-f-]{36}$/.test(gameId))) return false;
    // Only written when it needs to be, to save row writes.
    if (watch.expires - Date.now() < IDLE_MS / 2)
      await this.ctx.storage.put("watch", { ...watch, expires: Date.now() + IDLE_MS });
    const board = daily ? { paused: true } : { gameId, level };
    const current = await this.ctx.storage.get("current");
    if (current?.gameId !== board.gameId || current?.paused !== board.paused) {
      await this.ctx.storage.put("current", board);
      if (announce) this.toViewers(board);
    }
    return true;
  }

  async join(ws, user, code) {
    const watch = await this.watch();
    if (!watch || watch.code !== code) return ws.close(4004, "ended");
    if (this.viewers().length >= MAX_VIEWERS) return ws.close(4005, "full");
    ws.serializeAttachment({ user, authed: true, viewing: true });
    this.game ??= await this.ctx.storage.get("game");
    const player = await this.env.DB.prepare("SELECT name FROM users WHERE id = ?").bind(user).first();
    const current = (await this.ctx.storage.get("current")) || { paused: true };
    const state = current.gameId && this.game?.id === current.gameId ? view(this.game, LEVELS[current.level]) : null;
    ws.send(JSON.stringify({ watching: player?.name || "Someone", ...current, state }));
    this.countViewers();
  }

  async relayFlags({ gameId, flags }) {
    if (!(await this.watch()) || (await this.ctx.storage.get("current"))?.gameId !== gameId || !Array.isArray(flags) || flags.length > 216) return;
    this.toViewers({ flags: flags.filter(Number.isInteger) });
  }

  async endWatch() {
    if (!(await this.ctx.storage.get("watch"))) return;
    await this.ctx.storage.delete(["watch", "current"]);
    for (const s of this.viewers()) s.close(4004, "ended");
    this.countViewers();
  }

  webSocketClose(ws) {
    if (ws.deserializeAttachment()?.viewing) this.countViewers(ws);
  }

  // Without a cell this starts or resumes today's board. With one, it is a move.
  async daily(user, { day, cell, flags }) {
    let game = await this.ctx.storage.get("daily");

    if (cell === undefined) {
      if (game?.day === today()) return view(game, DAILY);
      const date = today();
      // The row is written first, so each player gets exactly one ranked attempt.
      const row = await this.env.DB.prepare("INSERT OR IGNORE INTO daily (day, user_id) VALUES (?, ?)").bind(date, user).run();
      if (!row.meta.changes) return { error: "already played today" };
      game = { day: date, mines: await this.dailyMines(date), open: [], status: "playing", started: Date.now() };
      game = play(game, DAILY, DAILY_START);
    } else {
      if (!Number.isInteger(cell) || cell < 0 || cell >= DAILY.cols * DAILY.rows) return { error: "bad cell" };
      if (game?.day !== day || game.status !== "playing") return { error: "no active game" };
      game = play(game, DAILY, cell, flags);
      if (!game) return { error: "flags don't match" };
      if (game.status !== "playing") {
        await this.env.DB.prepare("UPDATE daily SET status = ?, time_ms = ? WHERE day = ? AND user_id = ?")
          .bind(game.status, game.time, game.day, user).run();
      }
    }
    await this.ctx.storage.put("daily", game);
    return view(game, DAILY);
  }

  // Everyone gets the same board for a date, and it can't be worked out without the secret.
  async dailyMines(date) {
    let pool = "", round = 0, mines;
    do {
      // Gather enough random hex for one full shuffle.
      pool = "";
      while (pool.length < DAILY.cols * DAILY.rows * 8) pool += await sign(`daily:${date}:${round++}`, this.env.SESSION_SECRET);
      let at = 0;
      mines = placeMines(DAILY_START, DAILY, (n) => parseInt(pool.slice(at, (at += 8)), 16) % n);
    } while (isWin(reveal([DAILY_START], mines, [], DAILY), DAILY));
    return mines;
  }
}
