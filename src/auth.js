import { createHash, randomBytes } from "node:crypto";
import { all, get, run, now } from "./db.js";
import { cookie, unauthorized, forbidden } from "./http.js";

export const SESSION_COOKIE = "tcm_session";
const SESSION_DAYS = 7;
const ROLE_RANK = { viewer: 1, field: 2, noc: 3, admin: 4 };

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export async function hashPassword(pw) {
  return Bun.password.hash(pw, { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 });
}

export async function verifyPassword(pw, hash) {
  try {
    return await Bun.password.verify(pw, hash);
  } catch {
    return false;
  }
}

export async function createSession(user, req) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString().replace("T", " ").slice(0, 19);
  run(
    "INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?)",
    [sha256(token), user.id, expires, req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || null, (req.headers.get("user-agent") || "").slice(0, 250)],
  );
  run("UPDATE users SET last_login_at = ? WHERE id = ?", [now(), user.id]);
  run("DELETE FROM sessions WHERE expires_at < ?", [now()]);
  return { token, expires };
}

export function sessionCookie(token, secure = process.env.COOKIE_SECURE === "1") {
  const maxAge = SESSION_DAYS * 86400;
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function clearCookie(secure = process.env.COOKIE_SECURE === "1") {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

export function currentUser(req) {
  const token = cookie(req, SESSION_COOKIE);
  if (!token) return null;
  const row = get(
    `SELECT u.id, u.username, u.name, u.role, u.active
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
    [sha256(token), now()],
  );
  return row || null;
}

export function destroySession(req) {
  const token = cookie(req, SESSION_COOKIE);
  if (token) run("DELETE FROM sessions WHERE token_hash = ?", [sha256(token)]);
}

export function requireRole(user, roles) {
  if (!user) throw unauthorized();
  if (!roles || !roles.length) return;
  if (!roles.includes(user.role)) throw forbidden(`Butuh role: ${roles.join(" / ")}`);
}

export function atLeast(role, min) {
  return (ROLE_RANK[role] || 0) >= (ROLE_RANK[min] || 0);
}

export function listSessionsFor(userId) {
  return all("SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC", [userId]);
}
