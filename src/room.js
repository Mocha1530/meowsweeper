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
    const { user, authed } = ws.deserializeAttachment();

    // The first message proves who is connected, which keeps the token out of logged URLs.
    if (!authed) {
      if ((await verifySession(msg?.auth, this.env.SESSION_SECRET))?.id !== user) return ws.close(4001, "unauthorized");
      ws.serializeAttachment({ user, authed: true });
      return ws.send(JSON.stringify({ ready: true }));
    }

    let result;
    try { result = await (msg.daily ? this.daily(user, msg) : this.move(user, msg)); }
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
        "SELECT MIN(time_ms) AS time FROM games WHERE user_id = ? AND level = ? AND status = 'won'"
      ).bind(user, key).first();
      best = previous.time === null || next.time < previous.time;
      await this.env.DB.prepare("INSERT OR IGNORE INTO games (id, user_id, level, status, time_ms) VALUES (?, ?, ?, 'won', ?)")
        .bind(gameId, user, key, next.time).run();
    }
    this.game = next;
    await this.ctx.storage.put("game", next);
    return { ...view(next, level), best };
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
