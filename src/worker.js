import { LEVELS } from "./game.js";
import { createSession, verifySession } from "./session.js";

export { Room } from "./room.js";

const json = (data, status = 200) => Response.json(data, { status });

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
  return json({ access_token, session: await createSession(me.id, env.SESSION_SECRET) });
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

// Slash command support. Unused unless an Interactions Endpoint URL points here.
async function interactions(req, env) {
  const hex = (h) => Uint8Array.from((h || "").match(/../g) || [], (x) => parseInt(x, 16));
  const body = await req.text();
  const key = await crypto.subtle.importKey("raw", hex(env.DISCORD_PUBLIC_KEY), { name: "Ed25519" }, false, ["verify"]);
  const signed = new TextEncoder().encode(req.headers.get("X-Signature-Timestamp") + body);
  const ok = await crypto.subtle.verify("Ed25519", key, hex(req.headers.get("X-Signature-Ed25519")), signed);
  if (!ok) return new Response("bad signature", { status: 401 });
  // 1 = ping reply, 12 = launch Activity
  return json({ type: JSON.parse(body).type === 1 ? 1 : 12 });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const { pathname } = url;
    if (pathname === "/interactions" && req.method === "POST" && env.DISCORD_PUBLIC_KEY) return interactions(req, env);
    if (pathname === "/api/config") return json({ clientId: env.DISCORD_CLIENT_ID });
    if (pathname === "/api/login" && req.method === "POST") return login(req, env);
    if (pathname === "/api/socket") {
      const user = url.searchParams.get("user") || "";
      if (!/^\d{1,20}$/.test(user)) return json({ error: "bad user" }, 400);
      return env.ROOMS.get(env.ROOMS.idFromName(user)).fetch(req);
    }

    const bearer = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    if (!(await verifySession(bearer, env.SESSION_SECRET))) return json({ error: "unauthorized" }, 401);
    if (pathname === "/api/leaderboard") return leaderboard(env, url.searchParams.get("level"));
    return json({ error: "not found" }, 404);
  },
};
