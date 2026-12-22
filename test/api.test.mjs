// End-to-end API tests against the real Worker code (node --test test/).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { makeD1, assets, loadWorker, client } from "./harness.mjs";

const worker = await loadWorker();
const today = new Date().toISOString().slice(0, 10);

function setup() {
  const env = { JUSTSPLIT_DB: makeD1(), ASSETS: assets };
  return { env, alice: client(worker, env, "10.0.0.1"), bob: client(worker, env, "10.0.0.2") };
}

async function createGroup(c, extra = {}) {
  const r = await c.api("POST", "/groups", {
    name: "Weekend a Bologna", currency: "EUR", members: ["Anna", "Luca", "Marco", "Sara"], meIndex: 0,
    password: "gatto-lampada-nord-fico", ...extra,
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}

test("create, join, add expenses, balances, transfer", async () => {
  const { env, alice, bob } = setup();
  const { groupId, adminToken } = await createGroup(alice);
  assert.match(groupId, /^[A-Za-z0-9_-]{22}$/);
  assert.ok(adminToken);
  assert.ok(alice.jar.get("jsd"));

  // Stored secrets are hashed.
  const g = env.JUSTSPLIT_DB.raw.prepare("SELECT * FROM groups").get();
  assert.notEqual(g.password_hash, "gatto-lampada-nord-fico");
  assert.notEqual(g.admin_token_hash, adminToken);

  let s = await alice.api("GET", `/groups/${groupId}`);
  assert.equal(s.status, 200);
  assert.equal(s.data.role, "admin");
  assert.equal(s.data.members.length, 4);
  const [anna, luca, marco, sara] = s.data.members.map((m) => m.id);
  assert.equal(s.data.meMemberId, anna);

  // Bob has no session yet.
  assert.equal((await bob.api("GET", `/groups/${groupId}`)).status, 401);
  const pv = await bob.api("GET", `/groups/${groupId}/preview`);
  assert.deepEqual(pv.data, { name: "Weekend a Bologna", status: "active" });
  assert.equal((await bob.api("POST", `/groups/${groupId}/sessions`, { password: "wrong-password" })).status, 401);
  const join = await bob.api("POST", `/groups/${groupId}/sessions`, { password: "  gatto-lampada-nord-fico " });
  assert.equal(join.status, 200);
  assert.equal(join.data.role, "member");
  assert.equal((await bob.api("PUT", `/groups/${groupId}/me`, { memberId: luca })).status, 200);

  // 100 € among 4, Marco +5 € (spec example), paid by Anna.
  const e1 = await alice.api("POST", `/groups/${groupId}/entries`, {
    type: "expense", description: "Cena", amount: 10000, date: today, payerId: anna, splitMode: "equal",
    parts: [{ memberId: marco, value: 500 }, { memberId: anna, value: 0 }, { memberId: luca, value: 0 }, { memberId: sara, value: 0 }],
    category: "cibo",
  });
  assert.equal(e1.status, 201, JSON.stringify(e1.data));

  s = await bob.api("GET", `/groups/${groupId}`);
  assert.equal(s.data.entries.length, 1);
  const shares = Object.fromEntries(s.data.entries[0].shares.map((x) => [x.memberId, x.amount]));
  assert.deepEqual(shares, { [anna]: 2375, [luca]: 2375, [marco]: 2875, [sara]: 2375 });
  assert.equal(s.data.meMemberId, luca);

  // Luca pays Anna back 10 €.
  const t = await bob.api("POST", `/groups/${groupId}/entries`, { type: "transfer", amount: 1000, date: today, fromId: luca, toId: anna });
  assert.equal(t.status, 201);

  const mine = await bob.api("GET", "/me/groups");
  assert.equal(mine.data.groups.length, 1);
  assert.equal(mine.data.groups[0].myBalance, -1375);

  const v1 = (await bob.api("GET", `/groups/${groupId}/version`)).data.version;
  assert.ok(v1 >= 3);

  // Validation errors.
  const bad = await bob.api("POST", `/groups/${groupId}/entries`, {
    type: "expense", description: "X", amount: 1000, date: today, payerId: anna, splitMode: "exact",
    parts: [{ memberId: anna, value: 400 }, { memberId: luca, value: 500 }],
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error.details.reason, "EXACT_SUM_MISMATCH");

  // History shows actor.
  const h = await alice.api("GET", `/groups/${groupId}/history`);
  assert.equal(h.data.items[0].action, "entry.create");
  assert.equal(h.data.items[0].actorId, luca);

  // CSV export.
  const csv = await alice.api("GET", `/groups/${groupId}/export.csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.data, /Cena;cibo;Anna;100,00;EUR;23,75;23,75;28,75;23,75/);
});

test("edit with version conflict, delete and restore", async () => {
  const { alice, bob } = setup();
  const { groupId } = await createGroup(alice);
  await bob.api("POST", `/groups/${groupId}/sessions`, { password: "gatto-lampada-nord-fico" });
  const s = await alice.api("GET", `/groups/${groupId}`);
  const [anna, luca] = s.data.members.map((m) => m.id);
  const body = { type: "expense", description: "Benzina", amount: 3000, date: today, payerId: anna, splitMode: "shares", parts: [{ memberId: anna, value: 2 }, { memberId: luca, value: 1 }] };
  const { data: { id } } = await alice.api("POST", `/groups/${groupId}/entries`, body);
  const ok = await alice.api("PATCH", `/groups/${groupId}/entries/${id}`, { ...body, amount: 3300, version: 1 });
  assert.equal(ok.status, 200);
  const conflict = await bob.api("PATCH", `/groups/${groupId}/entries/${id}`, { ...body, amount: 1, version: 1 });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error.code, "VERSION_CONFLICT");
  assert.equal(conflict.data.error.details.current.amount, 3300);

  assert.equal((await bob.api("DELETE", `/groups/${groupId}/entries/${id}`)).status, 200);
  assert.equal((await alice.api("GET", `/groups/${groupId}`)).data.entries.length, 0);
  const h = await alice.api("GET", `/groups/${groupId}/history`);
  assert.deepEqual(h.data.restorable, [id]);
  assert.equal((await alice.api("POST", `/groups/${groupId}/entries/${id}/restore`)).status, 200);
  assert.equal((await alice.api("GET", `/groups/${groupId}`)).data.entries.length, 1);
});

test("members: add, unique names, archive needs zero balance, delete only unused", async () => {
  const { alice } = setup();
  const { groupId } = await createGroup(alice);
  const s = await alice.api("GET", `/groups/${groupId}`);
  const [anna, luca, , sara] = s.data.members.map((m) => m.id);
  const add = await alice.api("POST", `/groups/${groupId}/members`, { name: "Paola" });
  assert.equal(add.status, 201);
  assert.equal((await alice.api("POST", `/groups/${groupId}/members`, { name: "paola" })).status, 409);
  await alice.api("POST", `/groups/${groupId}/entries`, { type: "transfer", amount: 500, date: today, fromId: anna, toId: luca });
  assert.equal((await alice.api("PATCH", `/groups/${groupId}/members/${luca}`, { archived: true })).status, 409);
  assert.equal((await alice.api("DELETE", `/groups/${groupId}/members/${luca}`)).status, 409);
  assert.equal((await alice.api("PATCH", `/groups/${groupId}/members/${sara}`, { archived: true })).status, 200);
  assert.equal((await alice.api("DELETE", `/groups/${groupId}/members/${add.data.id}`)).status, 200);
  assert.equal((await alice.api("PATCH", `/groups/${groupId}/members/${sara}`, { name: "Sara B." })).status, 200);
  const after = await alice.api("GET", `/groups/${groupId}`);
  assert.equal(after.data.members.length, 4);
  assert.equal(after.data.members.find((m) => m.id === sara).archived, true);
});

test("password change invalidates other sessions; admin link login; delete group", async () => {
  const { env, alice, bob } = setup();
  const { groupId, adminToken } = await createGroup(alice);
  await bob.api("POST", `/groups/${groupId}/sessions`, { password: "gatto-lampada-nord-fico" });
  assert.equal((await bob.api("PUT", `/groups/${groupId}/password`, { password: "nuova-password-1" })).status, 403);
  assert.equal((await alice.api("PUT", `/groups/${groupId}/password`, { password: "nuova-password-1" })).status, 200);
  assert.equal((await bob.api("GET", `/groups/${groupId}`)).status, 401);
  assert.equal((await alice.api("GET", `/groups/${groupId}`)).status, 200);

  const carl = client(worker, env, "10.0.0.3");
  assert.equal((await carl.api("POST", `/groups/${groupId}/sessions`, { password: "nuova-password-1", adminToken: "nope" })).status, 401);
  const adm = await carl.api("POST", `/groups/${groupId}/sessions`, { password: "nuova-password-1", adminToken });
  assert.equal(adm.data.role, "admin");

  assert.equal((await carl.api("DELETE", `/groups/${groupId}`, { confirmName: "sbagliato" })).status, 400);
  assert.equal((await carl.api("DELETE", `/groups/${groupId}`, { confirmName: "Weekend a Bologna" })).status, 200);
  assert.equal((await alice.api("GET", `/groups/${groupId}`)).status, 404);
  const counts = ["members", "entries", "sessions", "audit_log"].map((t) => env.JUSTSPLIT_DB.raw.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n);
  assert.deepEqual(counts, [0, 0, 0, 0]);
});

test("login rate limit after 5 failures from the same IP", async () => {
  const { alice, bob } = setup();
  const { groupId } = await createGroup(alice);
  for (let i = 0; i < 5; i++) assert.equal((await bob.api("POST", `/groups/${groupId}/sessions`, { password: "x" + i })).status, 401);
  const r = await bob.api("POST", `/groups/${groupId}/sessions`, { password: "gatto-lampada-nord-fico" });
  assert.equal(r.status, 429);
});

test("group creation is limited per IP per day", async () => {
  const { alice } = setup();
  for (let i = 0; i < 10; i++) await createGroup(alice);
  const r = await alice.api("POST", "/groups", { name: "x", currency: "EUR", members: ["a", "b"], password: "abcdefgh" });
  assert.equal(r.status, 429);
});

test("expiry: lazy expiration, admin restore, deletion after grace", async () => {
  const { env, alice, bob } = setup();
  const { groupId } = await createGroup(alice);
  await bob.api("POST", `/groups/${groupId}/sessions`, { password: "gatto-lampada-nord-fico" });
  const raw = env.JUSTSPLIT_DB.raw;
  const g = raw.prepare("SELECT created_at, expires_at FROM groups").get();
  assert.equal(g.expires_at - g.created_at, 14 * 86400000);

  raw.prepare("UPDATE groups SET expires_at = ?").run(Date.now() - 1000);
  const r = await bob.api("GET", `/groups/${groupId}`);
  assert.equal(r.status, 410);
  assert.equal(r.data.error.details.admin, false);
  const ra = await alice.api("GET", `/groups/${groupId}`);
  assert.equal(ra.data.error.details.canRestore, true);
  assert.equal((await bob.api("GET", `/groups/${groupId}/export.csv`)).status, 410);
  assert.equal((await alice.api("GET", `/groups/${groupId}/export.csv`)).status, 200);
  assert.equal((await alice.api("POST", `/groups/${groupId}/restore`)).status, 200);
  assert.equal((await bob.api("GET", `/groups/${groupId}`)).status, 200);

  raw.prepare("UPDATE groups SET status = 'expired', expires_at = ?, expired_at = ?").run(Date.now() - 8 * 86400000, Date.now() - 8 * 86400000);
  assert.equal((await alice.api("GET", `/groups/${groupId}`)).status, 404);
  assert.equal(raw.prepare("SELECT COUNT(*) n FROM members").get().n, 0);
});

test("writes answer with the group's new state, identical to a fresh GET", async () => {
  const { env, alice } = setup();
  const { groupId } = await createGroup(alice);
  const g = (await alice.api("GET", `/groups/${groupId}`)).data;
  const ids = g.members.map((m) => m.id);
  const add = await alice.api("POST", `/groups/${groupId}/entries`, {
    type: "expense", description: "Cena", amount: 4000, date: "2026-10-25", payerId: ids[0], splitMode: "equal", parts: ids.map((id) => ({ memberId: id, value: 1 })),
  });
  assert.equal(add.status, 201);
  assert.ok(add.data.id);
  assert.deepEqual(add.data.state, (await alice.api("GET", `/groups/${groupId}`)).data);
  const me = await alice.api("PUT", `/groups/${groupId}/me`, { memberId: ids[1] });
  assert.equal(me.data.state.meMemberId, ids[1]);

  // No state where the client must not redraw from one: an expired group, a deleted one.
  env.JUSTSPLIT_DB.raw.prepare("UPDATE groups SET status = 'expired', expired_at = ?").run(Date.now());
  const expired = await alice.api("PUT", `/groups/${groupId}/me`, { memberId: ids[0] });
  assert.equal(expired.status, 200);
  assert.equal(expired.data.state, undefined);
  const restore = await alice.api("POST", `/groups/${groupId}/restore`);
  assert.equal(restore.data.state.group.status, "active");
  const del = await alice.api("DELETE", `/groups/${groupId}`, { confirmName: "Weekend a Bologna" });
  assert.equal(del.status, 200);
  assert.equal(del.data.state, undefined);
});

test("the cron sweep expires groups, then deletes them after the grace period", async () => {
  const { env, alice } = setup();
  const { groupId } = await createGroup(alice);
  const raw = env.JUSTSPLIT_DB.raw;
  const sweep = async () => {
    const pending = [];
    await worker.scheduled({}, env, { waitUntil: (p) => pending.push(p) });
    await Promise.all(pending);
  };

  raw.prepare("UPDATE groups SET expires_at = ?").run(Date.now() - 1000);
  await sweep();
  assert.equal(raw.prepare("SELECT status FROM groups WHERE id = ?").get(groupId).status, "expired");

  raw.prepare("UPDATE groups SET expired_at = ?").run(Date.now() - 8 * 86400000);
  await sweep();
  assert.equal(raw.prepare("SELECT COUNT(*) n FROM groups").get().n, 0);
});

test("open balances extend the expiry window to 60 days", async () => {
  const { env, alice } = setup();
  const { groupId } = await createGroup(alice);
  const s = await alice.api("GET", `/groups/${groupId}`);
  const [anna, luca] = s.data.members.map((m) => m.id);
  await alice.api("POST", `/groups/${groupId}/entries`, { type: "transfer", amount: 500, date: today, fromId: anna, toId: luca });
  const g = env.JUSTSPLIT_DB.raw.prepare("SELECT open_balances, last_activity_at, expires_at FROM groups").get();
  assert.equal(g.open_balances, 1);
  assert.equal(g.expires_at - g.last_activity_at, 60 * 86400000);
});

test("CSRF: cross-origin writes are rejected", async () => {
  const { alice } = setup();
  const { groupId } = await createGroup(alice);
  const r = await alice.call("POST", `/justsplit/api/v1/groups/${groupId}/extend`, {}, { origin: "https://evil.example" });
  assert.equal(r.status, 403);
  const r2 = await alice.call("POST", `/justsplit/api/v1/groups/${groupId}/extend`, undefined, {});
  assert.equal(r2.status, 415);
  const r3 = await alice.api("POST", `/groups/${groupId}/extend`, {});
  assert.equal(r3.status, 200);
});

test("app shell with Open Graph name only", async () => {
  const { alice } = setup();
  const { groupId } = await createGroup(alice, { name: "Cena <da> Mario" });
  const r = await alice.call("GET", `/justsplit/g/${groupId}`);
  assert.equal(r.status, 200);
  assert.match(r.data, /<title>Cena &lt;da&gt; Mario - JustSplit<\/title>/);
  assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
  const home = await alice.call("GET", "/justsplit");
  assert.match(home.data, /<title>JustSplit<\/title>/);
  assert.match(r.data, /og:description" content="Spese condivise: apri il link per unirti\. · Shared expenses: open the link to join\."/);
  const js = await alice.call("GET", "/justsplit/app.js?v=x");
  assert.equal(js.status, 200);
  assert.equal(js.headers.get("cache-control"), "no-cache");
  const missing = await alice.call("GET", "/justsplit/g/AAAAAAAAAAAAAAAAAAAAAA");
  assert.match(missing.data, /<title>JustSplit<\/title>/);
});

test("error messages follow X-JustSplit-Lang, Italian by default", async () => {
  const { alice, bob } = setup();
  const { groupId } = await createGroup(alice);
  const it = await bob.api("POST", `/groups/${groupId}/sessions`, { password: "wrong-password" });
  assert.equal(it.status, 401);
  assert.equal(it.data.error.code, "WRONG_PASSWORD");
  assert.equal(it.data.error.message, "Password sbagliata.");
  const en = await bob.api("POST", `/groups/${groupId}/sessions`, { password: "wrong-password" }, { "x-justsplit-lang": "en" });
  assert.equal(en.data.error.code, "WRONG_PASSWORD");
  assert.equal(en.data.error.message, "Wrong password.");
  const other = await bob.api("GET", `/groups/${groupId}`, undefined, { "x-justsplit-lang": "de" });
  assert.equal(other.data.error.message, "Serve la password del gruppo.");
  const split = await alice.api("POST", `/groups/${groupId}/entries`, {
    type: "expense", description: "x", amount: 100, date: today, payerId: "nobody", splitMode: "equal", parts: [],
  }, { "x-justsplit-lang": "en" });
  assert.equal(split.data.error.message, "Who paid?");
  const limit = await alice.api("POST", "/groups", { name: "x", currency: "EUR", members: Array.from({ length: 51 }, (_, i) => "p" + i), password: "abcdefgh" }, { "x-justsplit-lang": "en" });
  assert.equal(limit.data.error.message, "At most 50 participants.");
});

test("every error key thrown by the worker has both translations", () => {
  const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
  const block = src.slice(src.indexOf("const JS_MSG = {"), src.indexOf("};", src.indexOf("const JS_MSG = {")));
  const keys = new Set([...block.matchAll(/^ {2}(\w+): \[/gm)].map((m) => m[1]));
  const thrown = [...src.matchAll(/jsFail\(\d+, "[A-Z_]+", (?:[^"]*\? )?"(\w+)"(?: : "(\w+)")?/g)].flatMap((m) => m.slice(1).filter(Boolean));
  const direct = [...src.matchAll(/jsMsg\(lang, "(\w+)"\)/g)].map((m) => m[1]);
  const limits = [...src.matchAll(/msg: "(\w+)"/g)].map((m) => m[1]);
  const params = [...src.matchAll(/_RE, "(\w+)"\]/g)].map((m) => m[1]);
  assert.ok(limits.length >= 5 && params.length === 3);
  assert.ok(thrown.length > 40);
  for (const k of [...thrown, ...direct, ...limits, ...params]) assert.ok(keys.has(k), `missing message ${k}`);
});

test("CSV export in English: comma separator, decimal point, English labels", async () => {
  const { alice } = setup();
  const { groupId } = await createGroup(alice);
  const s = await alice.api("GET", `/groups/${groupId}`);
  const [anna, luca] = s.data.members.map((m) => m.id);
  await alice.api("POST", `/groups/${groupId}/entries`, {
    type: "expense", description: "Dinner, drinks", amount: 1050, date: today, payerId: anna, splitMode: "equal",
    parts: [{ memberId: anna }, { memberId: luca }], category: "cibo",
  });
  const en = await alice.api("GET", `/groups/${groupId}/export.csv?lang=en`);
  assert.equal(en.status, 200);
  assert.match(en.data, /^Date,Type,Description,Category,Paid by,Amount,Currency,Anna,Luca,Marco,Sara,Note\r\n/);
  assert.match(en.data, /,Expense,"Dinner, drinks",food,Anna,10\.50,EUR,5\.25,5\.25,,,\r\n/);
  const it = await alice.api("GET", `/groups/${groupId}/export.csv`);
  assert.match(it.data, /^Data;Tipo;Descrizione;Categoria;Pagato da;Importo;Valuta;Anna;Luca;Marco;Sara;Nota\r\n/);
  assert.match(it.data, /;Spesa;Dinner, drinks;cibo;Anna;10,50;EUR;5,25;5,25;;;\r\n/);
});

test("drink is a valid category; unknown categories are still rejected", async () => {
  const { alice } = setup();
  const { groupId } = await createGroup(alice);
  const s = await alice.api("GET", `/groups/${groupId}`);
  const [anna, luca] = s.data.members.map((m) => m.id);
  const body = { type: "expense", description: "Spritz", amount: 1200, date: today, payerId: anna, splitMode: "equal", parts: [{ memberId: anna }, { memberId: luca }] };
  assert.equal((await alice.api("POST", `/groups/${groupId}/entries`, { ...body, category: "drink" })).status, 201);
  assert.equal((await alice.api("POST", `/groups/${groupId}/entries`, { ...body, category: "bar" })).status, 400);
  const en = await alice.api("GET", `/groups/${groupId}/export.csv?lang=en`);
  assert.match(en.data, /,Expense,Spritz,drinks,Anna,12\.00,EUR,/);
});

test("CSV export defuses cells that spreadsheets would run as formulas", async () => {
  const { alice } = setup();
  const { groupId } = await createGroup(alice);
  const s = await alice.api("GET", `/groups/${groupId}`);
  const [anna, luca] = s.data.members.map((m) => m.id);
  await alice.api("POST", `/groups/${groupId}/entries`, {
    type: "expense", description: "=HYPERLINK(\"http://x\")", amount: 100, date: today, payerId: anna, splitMode: "equal",
    parts: [{ memberId: anna }, { memberId: luca }], note: "-2+3",
  });
  const csv = (await alice.api("GET", `/groups/${groupId}/export.csv?lang=en`)).data;
  assert.match(csv, /,Expense,"'=HYPERLINK\(""http:\/\/x""\)",,Anna,1\.00,EUR,0\.50,0\.50,,,'-2\+3\r\n/);
});

test("limits count an IPv6 /64 as one network", async () => {
  const env = { JUSTSPLIT_DB: makeD1(), ASSETS: assets };
  for (let i = 0; i < 10; i++) await createGroup(client(worker, env, `2001:db8:1:2::${i + 1}`));
  const same = client(worker, env, "2001:0db8:0001:0002:ffff::9");
  const body = { name: "x", currency: "EUR", members: ["a", "b"], password: "abcdefgh" };
  assert.equal((await same.api("POST", "/groups", body)).status, 429);
  assert.equal((await client(worker, env, "2001:db8:1:3::1").api("POST", "/groups", body)).status, 201);
  // IPv4-mapped addresses count as their IPv4 address.
  for (let i = 0; i < 10; i++) await createGroup(client(worker, env, "::ffff:192.0.2.7"));
  assert.equal((await client(worker, env, "192.0.2.7").api("POST", "/groups", body)).status, 429);
});

test("D1 rows are charged to the network; a spent budget gets 429 for that network only", async () => {
  const { env, alice, bob } = setup();
  const { groupId } = await createGroup(alice);
  await bob.api("POST", `/groups/${groupId}/sessions`, { password: "gatto-lampada-nord-fico" });
  const raw = env.JUSTSPLIT_DB.raw;
  const total = () => raw.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM rate_counters").get().n;
  const [anna, luca] = (await alice.api("GET", `/groups/${groupId}`)).data.members.map((m) => m.id);
  for (let i = 0; i < 10; i++) await alice.api("POST", `/groups/${groupId}/entries`, { type: "transfer", amount: 100, date: today, fromId: anna, toId: luca });
  const before = total();
  assert.equal((await alice.api("GET", `/groups/${groupId}`)).status, 200);
  assert.ok(total() > before, "a full read is charged");

  // Spend alice's daily read budget (same key derivation as the worker).
  const day = new Date().toISOString().slice(0, 10);
  const digest = createHash("sha256").update(`justsplit|rowsRead|${day}|10.0.0.1`).digest("base64url");
  raw.prepare("INSERT OR REPLACE INTO rate_counters (key, window_start, count) VALUES (?, ?, ?)").run(digest, Date.now() - (Date.now() % 86400000), 1e6);
  const r = await alice.api("GET", `/groups/${groupId}`, undefined, { "x-justsplit-lang": "en" });
  assert.equal(r.status, 429);
  assert.equal(r.data.error.message, "Too many requests from this network today. Try again tomorrow.");
  assert.equal((await bob.api("GET", `/groups/${groupId}`)).status, 200);
});

test("JUSTSPLIT_IP_SALT changes the rate-limit keys, limits still apply", async () => {
  const keys = async (salt) => {
    const env = { JUSTSPLIT_DB: makeD1(), ASSETS: assets, JUSTSPLIT_IP_SALT: salt };
    const c = client(worker, env);
    for (let i = 0; i < 10; i++) await createGroup(c);
    const r = await c.api("POST", "/groups", { name: "x", currency: "EUR", members: ["a", "b"], password: "abcdefgh" });
    assert.equal(r.status, 429);
    return env.JUSTSPLIT_DB.raw.prepare("SELECT key FROM rate_counters").all().map((x) => x.key);
  };
  const plain = await keys(undefined), salted = await keys("s3cret");
  assert.ok(plain.length && salted.length);
  assert.ok(salted.every((k) => !plain.includes(k)));
});

test("soft-deleted entries count towards a stored-rows cap", async () => {
  const { env, alice } = setup();
  const { groupId } = await createGroup(alice);
  const s = await alice.api("GET", `/groups/${groupId}`);
  const [anna, luca] = s.data.members.map((m) => m.id);
  const raw = env.JUSTSPLIT_DB.raw;
  const ins = raw.prepare("INSERT INTO entries (id, group_id, type, amount, date, payer_id, split_mode, deleted_at, created_at, updated_at) VALUES (?, ?, 'expense', 1, ?, ?, 'equal', 1, 1, 1)");
  for (let i = 0; i < 4000; i++) ins.run("d" + String(i).padStart(11, "0"), groupId, today, anna);
  const r = await alice.api("POST", `/groups/${groupId}/entries`, { type: "transfer", amount: 100, date: today, fromId: anna, toId: luca });
  assert.equal(r.status, 422);
  assert.equal(r.data.error.code, "LIMIT_REACHED");
});

test("non-entry writes keep the open-balances expiry window", async () => {
  const { env, alice } = setup();
  const { groupId } = await createGroup(alice);
  const s = await alice.api("GET", `/groups/${groupId}`);
  const [anna, luca] = s.data.members.map((m) => m.id);
  await alice.api("POST", `/groups/${groupId}/entries`, { type: "transfer", amount: 500, date: today, fromId: anna, toId: luca });
  assert.equal((await alice.api("POST", `/groups/${groupId}/members`, { name: "Pia" })).status, 201);
  assert.equal((await alice.api("PATCH", `/groups/${groupId}`, { name: "Weekend" })).status, 200);
  const g = env.JUSTSPLIT_DB.raw.prepare("SELECT open_balances, last_activity_at, expires_at FROM groups").get();
  assert.equal(g.open_balances, 1);
  assert.equal(g.expires_at - g.last_activity_at, 60 * 86400000);
});

test("routing: unknown endpoints and malformed ids are 404s", async () => {
  const { alice } = setup();
  const { groupId } = await createGroup(alice);
  assert.equal((await alice.api("GET", `/groups/${groupId}/nope`)).data.error.code, "NOT_FOUND");
  assert.equal((await alice.api("GET", "/nope")).status, 404);
  assert.equal((await alice.api("GET", "/groups/short")).data.error.message, "Gruppo non trovato.");
  assert.equal((await alice.api("PATCH", `/groups/${groupId}/members/bad`, { name: "x" })).data.error.message, "Membro non trovato.");
  assert.equal((await alice.api("DELETE", `/groups/${groupId}/entries/AAAAAAAAAAAA`)).data.error.message, "Movimento non trovato.");
  assert.equal((await alice.api("PUT", `/groups/${groupId}`, {})).status, 404);
});
