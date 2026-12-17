import { all, get, run } from "../../db.js";
import { json, readJson, reqStr, bad, unauthorized, conflict, notFound, int } from "../../http.js";
import {
  hashPassword, verifyPassword, createSession, sessionCookie, clearCookie,
  currentUser, destroySession, requireRole,
} from "../../auth.js";
import { audit } from "../../audit.js";
import { clientIp } from "../../http.js";

const attempts = new Map(); // ip -> {count, resetAt}
const WINDOW = 60_000;
const MAX_ATTEMPTS = 8;

function rateLimit(ip) {
  const t = Date.now();
  const rec = attempts.get(ip);
  if (!rec || rec.resetAt < t) {
    attempts.set(ip, { count: 1, resetAt: t + WINDOW });
    return;
  }
  rec.count++;
  if (rec.count > MAX_ATTEMPTS) {
    const wait = Math.ceil((rec.resetAt - t) / 1000);
    throw Object.assign(new Error(`Terlalu banyak percobaan. Coba lagi dalam ${wait} detik.`), {
      status: 429, code: "rate_limited",
    });
  }
}

function publicUser(u) {
  return { id: u.id, username: u.username, name: u.name, role: u.role, active: !!u.active };
}

export const authRoutes = [
  {
    method: "POST",
    path: "/api/auth/login",
    auth: false,
    async handler({ req, body }) {
      const ip = clientIp(req);
      rateLimit(ip);
      const username = reqStr(body.username, "Username").toLowerCase();
      const password = reqStr(body.password, "Password", { max: 200 });
      const user = get("SELECT * FROM users WHERE lower(username) = ?", [username]);
      if (!user || !user.active) throw unauthorized("Username atau password salah");
      const ok = await verifyPassword(password, user.password_hash);
      if (!ok) throw unauthorized("Username atau password salah");
      attempts.delete(ip);
      const { token } = await createSession(user, req);
      return json(
        { user: publicUser(user) },
        200,
        { "set-cookie": sessionCookie(token) },
      );
    },
  },
  {
    method: "POST",
    path: "/api/auth/logout",
    auth: false,
    handler({ req }) {
      destroySession(req);
      return json({ ok: true }, 200, { "set-cookie": clearCookie() });
    },
  },
  {
    method: "GET",
    path: "/api/auth/me",
    handler({ user }) {
      return json({ user: publicUser(user) });
    },
  },
  {
    method: "POST",
    path: "/api/auth/password",
    handler({ user, body }) {
      const oldPw = reqStr(body.current_password, "Password lama", { max: 200 });
      const newPw = reqStr(body.new_password, "Password baru", { max: 200 });
      if (newPw.length < 8) throw bad("Password baru minimal 8 karakter");
      const row = get("SELECT password_hash FROM users WHERE id = ?", [user.id]);
      return verifyPassword(oldPw, row.password_hash).then(async (ok) => {
        if (!ok) throw bad("Password lama salah");
        run("UPDATE users SET password_hash = ? WHERE id = ?", [await hashPassword(newPw), user.id]);
        run("DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id = ?)", [user.id, user.id]);
        audit({ user }, "update", "user", user.id, { action: "password_change" });
        return json({ ok: true });
      });
    },
  },

  // ── Manajemen user (admin) ──────────────────────────────────────────────
  {
    method: "GET",
    path: "/api/users",
    roles: ["admin"],
    handler() {
      const users = all("SELECT id, username, name, role, active, created_at, last_login_at FROM users ORDER BY username");
      return json({ users: users.map((u) => ({ ...u, active: !!u.active })) });
    },
  },
  {
    method: "POST",
    path: "/api/users",
    roles: ["admin"],
    async handler(ctx) {
      const b = ctx.body;
      const username = reqStr(b.username, "Username", { max: 60 }).toLowerCase().replace(/\s+/g, ".");
      const name = reqStr(b.name, "Nama");
      const role = reqStr(b.role, "Role");
      if (!["admin", "noc", "field", "viewer"].includes(role)) throw bad("Role tidak valid");
      const password = reqStr(b.password, "Password", { max: 200 });
      if (password.length < 8) throw bad("Password minimal 8 karakter");
      if (get("SELECT id FROM users WHERE lower(username) = ?", [username])) throw conflict("Username sudah dipakai");
      const res = run(
        "INSERT INTO users (username, name, role, password_hash) VALUES (?, ?, ?, ?)",
        [username, name, role, await hashPassword(password)],
      );
      audit(ctx, "create", "user", res.lastInsertRowid, { username, role });
      return json({ user: publicUser(get("SELECT * FROM users WHERE id = ?", [res.lastInsertRowid])) }, 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/users/:id",
    roles: ["admin"],
    handler(ctx) {
      const id = int(ctx.params.id, "id");
      const u = get("SELECT * FROM users WHERE id = ?", [id]);
      if (!u) throw notFound("User tidak ditemukan");
      const b = ctx.body;
      const name = b.name !== undefined ? reqStr(b.name, "Nama") : u.name;
      const role = b.role !== undefined ? reqStr(b.role, "Role") : u.role;
      if (!["admin", "noc", "field", "viewer"].includes(role)) throw bad("Role tidak valid");
      const active = b.active !== undefined ? (b.active ? 1 : 0) : u.active;
      if (id === ctx.user.id && (!active || role !== "admin")) throw bad("Tidak bisa menonaktifkan/menurunkan akun sendiri");
      run("UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?", [name, role, active, id]);
      if (!active) run("DELETE FROM sessions WHERE user_id = ?", [id]);
      audit(ctx, "update", "user", id, { name, role, active });
      return json({ user: publicUser(get("SELECT * FROM users WHERE id = ?", [id])) });
    },
  },
  {
    method: "DELETE",
    path: "/api/users/:id",
    roles: ["admin"],
    handler(ctx) {
      const id = int(ctx.params.id, "id");
      if (id === ctx.user.id) throw bad("Tidak bisa menghapus akun sendiri");
      const u = get("SELECT * FROM users WHERE id = ?", [id]);
      if (!u) throw notFound("User tidak ditemukan");
      run("DELETE FROM sessions WHERE user_id = ?", [id]);
      run("DELETE FROM users WHERE id = ?", [id]);
      audit(ctx, "delete", "user", id, { username: u.username });
      return json({ ok: true });
    },
  },
  {
    method: "POST",
    path: "/api/users/:id/password",
    roles: ["admin"],
    async handler(ctx) {
      const id = int(ctx.params.id, "id");
      const u = get("SELECT id FROM users WHERE id = ?", [id]);
      if (!u) throw notFound("User tidak ditemukan");
      const pw = reqStr(ctx.body.password, "Password", { max: 200 });
      if (pw.length < 8) throw bad("Password minimal 8 karakter");
      run("UPDATE users SET password_hash = ? WHERE id = ?", [await hashPassword(pw), id]);
      run("DELETE FROM sessions WHERE user_id = ?", [id]);
      audit(ctx, "update", "user", id, { action: "password_reset" });
      return json({ ok: true });
    },
  },
];
