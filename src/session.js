const enc = new TextEncoder();

async function sign(text, secret) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(text));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSession(userId, secret) {
  const body = `${userId}.${Date.now() + 12 * 3600e3}`;
  return `${body}.${await sign(body, secret)}`;
}

// Returns the user ID, or null if the token is forged or expired.
export async function verifySession(token, secret) {
  const [id, exp, mac] = String(token || "").split(".");
  if (!mac || Number(exp) < Date.now()) return null;
  return mac === (await sign(`${id}.${exp}`, secret)) ? id : null;
}
