import { LEVELS } from "./game.js";
import { createSession, verifySession } from "./session.js";

export { Room } from "./room.js";

const json = (data, status = 200) => Response.json(data, { status });

async function login(req, env) {
  const { code, guildId } = await req.json();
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

  // Only trust the server ID if Discord confirms this player is in it.
  let guild = null;
  if (/^\d{1,20}$/.test(guildId || "")) {
    const res = await fetch("https://discord.com/api/users/@me/guilds", { headers: { Authorization: `Bearer ${access_token}` } });
    if (res.ok && (await res.json()).some((g) => g.id === guildId)) {
      guild = guildId;
      await env.DB.prepare("INSERT OR IGNORE INTO members (guild_id, user_id) VALUES (?, ?)").bind(guild, me.id).run();
    }
  }
  return json({ access_token, guild: Boolean(guild), session: await createSession(me.id, guild, env.SESSION_SECRET) });
}

async function leaderboard(env, user, params) {
  const level = params.get("level");
  const daily = level === "daily";
  if (!daily && !Object.hasOwn(LEVELS, level)) return json({ error: "bad level" }, 400);
  const server = params.get("scope") === "server";
  if (server && !user.guild) return json({ error: "no server" }, 400);

  const top = async (score, order) => {
    const table = daily ? "daily" : "games";
    const filter = daily ? "day = ?" : "level = ?";
    const members = server ? "AND user_id IN (SELECT user_id FROM members WHERE guild_id = ?)" : "";
    const binds = [daily ? new Date().toISOString().slice(0, 10) : level, ...(server ? [user.guild] : []), user.id];
    const { results } = await env.DB.prepare(
      `WITH scores AS (
         SELECT user_id, ${score} AS score FROM ${table} WHERE status = 'won' AND ${filter} ${members} GROUP BY user_id
       ), ranked AS (
         SELECT user_id, score, RANK() OVER (ORDER BY score ${order}) AS rank FROM scores
       )
       SELECT u.name, r.score, r.rank, r.user_id = ? AS you FROM ranked r JOIN users u ON u.id = r.user_id
       WHERE r.rank <= 10 OR you ORDER BY r.rank`
    ).bind(...binds).all();
    const rows = results.slice(0, 10);
    const mine = results.find((r) => r.you);
    if (mine && !rows.includes(mine)) rows.push(mine);
    return rows;
  };
  return json({
    fastest: await top("MIN(time_ms)", "ASC"),
    wins: daily ? [] : await top("COUNT(*)", "DESC"),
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
    const user = await verifySession(bearer, env.SESSION_SECRET);
    if (!user) return json({ error: "unauthorized" }, 401);
    if (pathname === "/api/leaderboard") return leaderboard(env, user, url.searchParams);
    return json({ error: "not found" }, 404);
  },
};
