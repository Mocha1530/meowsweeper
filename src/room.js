import { DurableObject } from "cloudflare:workers";
import { LEVELS, neighbours, placeMines, count, reveal, isWin } from "./game.js";
import { verifySession } from "./session.js";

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
      if ((await verifySession(msg?.auth, this.env.SESSION_SECRET)) !== user) return ws.close(4001, "unauthorized");
      ws.serializeAttachment({ user, authed: true });
      return ws.send(JSON.stringify({ ready: true }));
    }

    let result;
    try { result = await this.move(user, msg); }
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

    const { mines, open: before } = game;
    let targets = [cell];
    if (before.includes(cell)) {
      // A plain tap that an earlier move already opened changes nothing.
      targets = [];
      if (Array.isArray(flags)) {
        const closed = neighbours(cell, level).filter((n) => !before.includes(n));
        if (closed.filter((n) => flags.includes(n)).length !== count(cell, mines, level)) return { error: "flags don't match" };
        targets = closed.filter((n) => !flags.includes(n));
      }
    }

    const hit = targets.find((t) => mines.includes(t));
    const open = reveal(targets, mines, before, level);
    const status = hit !== undefined ? "lost" : isWin(open, level) ? "won" : "playing";
    const time = status === "playing" ? null : Date.now() - game.started;

    if (status === "won") {
      await this.env.DB.prepare("INSERT OR IGNORE INTO games (id, user_id, level, status, time_ms) VALUES (?, ?, ?, 'won', ?)")
        .bind(gameId, user, key, time).run();
    }
    this.game = { ...game, open, status };
    await this.ctx.storage.put("game", this.game);

    return {
      status,
      time,
      hit,
      cells: open.map((i) => [i, count(i, mines, level)]),
      mines: status === "playing" ? undefined : mines,
    };
  }
}
