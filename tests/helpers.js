// Helper test: spawn server dengan DB sementara + seed, lalu sediakan fetch ber-cookie.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

// Minta port bebas dari OS agar beberapa file test bisa berjalan berurutan
// tanpa bertabrakan dengan sisa proses sebelumnya.
async function freePort() {
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const port = srv.port;
  srv.stop(true);
  return port;
}

export async function startServer() {
  const dir = mkdtempSync(join(tmpdir(), "tcm-test-"));
  const dbPath = join(dir, "test.db");
  const port = await freePort();
  const env = {
    ...process.env,
    DB_PATH: dbPath,
    PORT: String(port),
    HOST: "127.0.0.1",
    SEED_ADMIN_USER: "admin",
    SEED_ADMIN_PASSWORD: "test12345",
    SESSION_SECRET: "test-secret-test-secret-test-secret",
  };

  const seed = Bun.spawnSync(["bun", "src/seed.js"], { cwd: ROOT, env, stdout: "pipe", stderr: "pipe" });
  if (seed.exitCode !== 0) {
    throw new Error("seed gagal: " + seed.stderr.toString());
  }

  const proc = Bun.spawn(["bun", "server.js"], { cwd: ROOT, env, stdout: "pipe", stderr: "pipe" });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) { up = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!up) {
    proc.kill();
    let err = "";
    try { err = await new Response(proc.stderr).text(); } catch {}
    throw new Error("server tidak siap di port " + port + (err ? ": " + err.slice(-400) : ""));
  }

  let cookie = "";
  const api = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("json") ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  };

  const login = async (username = "admin", password = "test12345") => {
    const r = await api("POST", "/api/auth/login", { username, password });
    if (r.status !== 200) throw new Error("login gagal: " + JSON.stringify(r.data));
    return r.data.user;
  };

  const stop = () => { try { proc.kill(); } catch {} };

  return { base, dbPath, api, login, stop, dir, cookie: () => cookie };
}

export async function openDb(dbPath) {
  const { Database } = await import("bun:sqlite");
  return new Database(dbPath);
}
