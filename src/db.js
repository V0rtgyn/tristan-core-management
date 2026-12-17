import { Database } from "bun:sqlite";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const dbPath = resolve(process.env.DB_PATH || "./data/app.db");
mkdirSync(dirname(dbPath), { recursive: true });

export const db = new Database(dbPath, { create: true, strict: true });
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA busy_timeout = 5000;");

export function migrate() {
  const sql = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
  db.exec(sql);
}

export function all(sql, params = []) {
  return db.query(sql).all(...params);
}
export function get(sql, params = []) {
  return db.query(sql).get(...params) ?? null;
}
export function run(sql, params = []) {
  return db.query(sql).run(...params);
}
export function tx(fn) {
  return db.transaction(fn)();
}

export function now() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

export function tableExists(name) {
  return !!get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", [name]);
}
