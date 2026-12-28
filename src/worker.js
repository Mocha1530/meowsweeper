import {
  LEVELS,
  neighbours,
  placeMines,
  count,
  reveal,
  isWin,
} from "./game.js";

const json = (data, status = 200) => Response.json(data, { status });
const enc = new TextEncoder();

async function sign(text, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(text));
  return [...new Uint8Array(mac)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function userFrom(req, env) {
  const [id, exp, mac] = (req.headers.get("Authorization") || "")
    .replace("Bearer ", "")
    .split(".");
  if (!mac || Number(exp) < Date.now()) return null;
  return mac === (await sign(`${id}.${exp}`, env.SESSION_SECRET)) ? id : null;
}

async function login(req, env) {
  const { code } = await req.json();
  const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
    }),
  });
  if (!tokenRes.ok) return json({ error: "login failed" }, 401);
  const { access_token } = await tokenRes.json();
  const meRes = await fetch("https://discord.com/api/users/@me", {
    headers: { Authorization: `Bearer ${access_token}` },
  });
  if (!meRes.ok) return json({ error: "login failed" }, 401);
  const me = await meRes.json();
  await env.DB.prepare(
    "INSERT INTO users (id, name) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET name = ?2",
  )
    .bind(me.id, me.global_name || me.username)
    .run();
  const body = `${me.id}.${Date.now() + 12 * 3600e3}`;
  return json({
    access_token,
    session: `${body}.${await sign(body, env.SESSION_SECRET)}`,
  });
}

async function tap(req, env, userId) {
  const { gameId, level: key, cell, flags = [] } = await req.json();
  if (
    !Object.hasOwn(LEVELS, key) ||
    typeof gameId !== "string" ||
    !/^[0-9a-f-]{36}$/.test(gameId) ||
    !Array.isArray(flags)
  )
    return json({ error: "bad request" }, 400);
  const level = LEVELS[key];
  if (!Number.isInteger(cell) || cell < 0 || cell >= level.cols * level.rows)
    return json({ error: "bad cell" }, 400);

  let game = await env.DB.prepare("SELECT * FROM games WHERE id = ?")
    .bind(gameId)
    .first();
  if (!game) {
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM games WHERE user_id = ? AND status != 'won'",
      ).bind(userId),
      env.DB.prepare(
        "INSERT INTO games (id, user_id, level) VALUES (?, ?, ?)",
      ).bind(gameId, userId, key),
    ]);
    game = {
      user_id: userId,
      level: key,
      mines: null,
      open: "[]",
      status: "new",
      started_at: null,
      version: 0,
    };
  }
  if (
    game.user_id !== userId ||
    game.level !== key ||
    !["new", "playing"].includes(game.status)
  )
    return json({ error: "no active game" }, 409);

  const now = Date.now();
  const before = JSON.parse(game.open);
  let mines = game.mines && JSON.parse(game.mines);
  // Reroll boards the first tap would clear outright, which would score 0.00s.
  while (
    !mines ||
    (!game.mines && isWin(reveal([cell], mines, [], level), level))
  )
    mines = placeMines(cell, level);

  let targets = [cell];
  if (before.includes(cell)) {
    const closed = neighbours(cell, level).filter((n) => !before.includes(n));
    const flagged = closed.filter((n) => flags.includes(n));
    if (flagged.length !== count(cell, mines, level))
      return json({ error: "flags don't match" }, 409);
    targets = closed.filter((n) => !flags.includes(n));
  }

  const hit = targets.find((t) => mines.includes(t));
  const open = reveal(targets, mines, before, level);
  const status =
    hit !== undefined ? "lost" : isWin(open, level) ? "won" : "playing";
  const started = game.started_at ?? now;
  // const boom = mines.includes(cell);
  // const open = boom ? JSON.parse(game.open) : reveal(cell, mines, JSON.parse(game.open));
  // const status = boom ? "lost" : isWin(open) ? "won" : "playing";
  const time = status === "playing" ? null : now - started;

  // The version check stops two simultaneous taps from overwriting each other.
  const res = await env.DB.prepare(
    "UPDATE games SET mines=?, open=?, status=?, started_at=?, time_ms=?, version=version+1 WHERE id=? AND version=?",
  )
    .bind(
      JSON.stringify(mines),
      JSON.stringify(open),
      status,
      started,
      time,
      gameId,
      game.version,
    )
    .run();
  if (!res.meta.changes) return json({ error: "try again" }, 409);

  return json({
    status,
    time,
    hit,
    cells: open.map((i) => [i, count(i, mines, level)]),
    mines: status === "playing" ? undefined : mines,
  });
}

async function leaderboard(env, level) {
  if (!Object.hasOwn(LEVELS, level)) return json({ error: "bad level" }, 400);
  const top = async (select, order) =>
    (
      await env.DB.prepare(
        `SELECT u.name, ${select} AS score FROM games g JOIN users u ON u.id = g.user_id
       WHERE g.status = 'won' AND g.level = ? GROUP BY g.user_id ORDER BY score ${order} LIMIT 10`,
      )
        .bind(level)
        .all()
    ).results;
  return json({
    fastest: await top("MIN(g.time_ms)", "ASC"),
    wins: await top("COUNT(*)", "DESC"),
  });
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname === "/api/config")
      return json({ clientId: env.DISCORD_CLIENT_ID });
    if (pathname === "/api/login" && req.method === "POST")
      return login(req, env);

    const userId = await userFrom(req, env);
    if (!userId) return json({ error: "unauthorized" }, 401);
    if (pathname === "/api/leaderboard")
      return leaderboard(env, new URL(req.url).searchParams.get("level"));
    if (pathname === "/api/tap" && req.method === "POST")
      return tap(req, env, userId);
    return json({ error: "not found" }, 404);
  },
};
