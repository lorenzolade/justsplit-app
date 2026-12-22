// Test harness: runs the real `src/worker.js` against an in-memory SQLite database
// exposed through a minimal D1-compatible shim (node:sqlite, no dependencies),
// and serves public/ as the ASSETS binding.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const publicRoot = join(repoRoot, "public");

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) {
    for (const a of args) if (a === undefined) throw new Error("D1_TYPE_ERROR: undefined bind");
    return new Stmt(this.db, this.sql, args);
  }
  _rows() { return this.db.prepare(this.sql).all(...this.args).map((r) => ({ ...r })); }
  async first(col) {
    const r = this._rows()[0];
    if (!r) return null;
    return col ? r[col] : r;
  }
  async all() { return { results: this._rows(), success: true, meta: {} }; }
  async run() {
    const info = this.db.prepare(this.sql).run(...this.args);
    return { success: true, results: [], meta: { changes: Number(info.changes) } };
  }
  _exec() {
    const st = this.db.prepare(this.sql);
    if (/^\s*(select|with)|returning/i.test(this.sql)) return { results: st.all(...this.args).map((r) => ({ ...r })) };
    const info = st.run(...this.args);
    return { results: [], meta: { changes: Number(info.changes) } };
  }
}

export function makeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(readFileSync(join(repoRoot, "schema.sql"), "utf8"));
  return {
    raw: db,
    prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) {
      db.exec("BEGIN");
      try {
        const out = stmts.map((s) => s._exec());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };

// Mimics Workers static assets: "/dir/" -> "/dir/index.html".
export const assets = {
  async fetch(req) {
    const u = new URL(typeof req === "string" ? req : req.url);
    let p = decodeURIComponent(u.pathname);
    if (p.endsWith("/")) p += "index.html";
    const f = join(publicRoot, p);
    if (!f.startsWith(publicRoot) || !existsSync(f) || statSync(f).isDirectory()) {
      if (existsSync(join(f, "index.html"))) return new Response(readFileSync(join(f, "index.html")), { headers: { "content-type": TYPES[".html"] } });
      return new Response("Not found", { status: 404 });
    }
    return new Response(readFileSync(f), { headers: { "content-type": TYPES[extname(f)] || "application/octet-stream" } });
  },
};

export async function loadWorker() {
  return (await import(new URL("../src/worker.js", import.meta.url))).default;
}

// A browser-like client with its own cookie jar and IP.
export function client(worker, env, ip = "10.0.0.1", origin = "https://split.test") {
  const jar = new Map();
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  async function call(method, path, body, headers = {}) {
    const h = { "cf-connecting-ip": ip };
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body !== undefined) { h["content-type"] = "application/json"; h.origin = origin; }
    Object.assign(h, headers);
    const res = await worker.fetch(new Request(origin + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
    const sc = res.headers.get("set-cookie");
    if (sc) { const [kv] = sc.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    await Promise.all(pending.splice(0));
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("json") ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }
  const api = (m, p, b, h) => call(m, "/justsplit/api/v1" + p, b === undefined && m !== "GET" ? {} : b, h);
  return { call, jar, api };
}
