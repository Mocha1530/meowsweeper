const enc = new TextEncoder();

export async function sign(text, secret) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(text));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSession(userId, guildId, secret) {
  const body = `${userId}.${guildId || 0}.${Date.now() + 12 * 3600e3}`;
  return `${body}.${await sign(body, secret)}`;
}

// Returns who the token belongs to, or null if it is forged or expired.
export async function verifySession(token, secret) {
  const [id, guild, exp, mac] = String(token || "").split(".");
  if (!mac || Number(exp) < Date.now()) return null;
  if (mac !== (await sign(`${id}.${guild}.${exp}`, secret))) return null;
  return { id, guild: guild === "0" ? null : guild };
}
