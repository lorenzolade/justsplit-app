// Run with: node --test test/
import test from "node:test";
import assert from "node:assert/strict";
import {
  currencyDecimals, parseAmount, minorToInput, computeShares, computeBalances,
  pairwiseDebts, greedyDebts, simplifyDebts, groupDebts, debtBetween, transferPreview, computeExpiry, JS_DAY,
} from "../public/justsplit/domain.js";

// Small deterministic PRNG so failures are reproducible.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));

test("currency decimals", () => {
  assert.equal(currencyDecimals("EUR"), 2);
  assert.equal(currencyDecimals("JPY"), 0);
  assert.equal(currencyDecimals("KWD"), 3);
});

test("parseAmount", () => {
  assert.equal(parseAmount("12,50", 2), 1250);
  assert.equal(parseAmount("12.5", 2), 1250);
  assert.equal(parseAmount("12", 2), 1200);
  assert.equal(parseAmount("1.234,56", 2), 123456);
  assert.equal(parseAmount("1,234.56", 2), 123456);
  assert.equal(parseAmount("1.000", 2), 100000);
  assert.equal(parseAmount("0,05", 2), 5);
  assert.equal(parseAmount("12,", 2), 1200);
  assert.equal(parseAmount("1500", 0), 1500);
  assert.equal(parseAmount("1,5", 0), 15);
  assert.equal(parseAmount("1,234", 3), 1234);
  assert.equal(parseAmount("", 2), null);
  assert.equal(parseAmount("abc", 2), null);
  assert.equal(parseAmount("-5", 2), null);
  assert.equal(minorToInput(1250, 2), "12,50");
  assert.equal(minorToInput(5, 2), "0,05");
  assert.equal(minorToInput(-1500, 0), "-1500");
  assert.equal(minorToInput(1250, 2, "."), "12.50");
  assert.equal(minorToInput(-7, 3, "."), "-0.007");
  assert.equal(parseAmount(minorToInput(123456, 2, "."), 2), 123456);
});

test("equal split with modifier (spec example)", () => {
  const r = computeShares(10000, "equal", [
    { memberId: "marco", value: 500 },
    { memberId: "b", value: 0 },
    { memberId: "c", value: 0 },
    { memberId: "d", value: 0 },
  ]);
  assert.deepEqual(r.map((x) => x.amount), [2875, 2375, 2375, 2375]);
});

test("equal split remainder goes to the earliest members", () => {
  const r = computeShares(1000, "equal", [0, 0, 0].map((v, i) => ({ memberId: "m" + i, value: v })));
  assert.deepEqual(r.map((x) => x.amount), [334, 333, 333]);
});

test("split errors", () => {
  assert.throws(() => computeShares(100, "equal", [{ memberId: "a", value: 200 }]), /MODIFIERS_EXCEED_TOTAL/);
  assert.throws(() => computeShares(100, "equal", [{ memberId: "a", value: -200 }, { memberId: "b", value: 0 }]), /NEGATIVE_SHARE/);
  assert.throws(() => computeShares(100, "exact", [{ memberId: "a", value: 60 }, { memberId: "b", value: 30 }]), /EXACT_SUM_MISMATCH/);
  assert.throws(() => computeShares(100, "shares", [{ memberId: "a", value: 0 }]), /BAD_WEIGHT/);
  assert.throws(() => computeShares(0, "equal", [{ memberId: "a", value: 0 }]), /BAD_AMOUNT/);
  assert.throws(() => computeShares(10, "equal", []), /NO_PARTICIPANTS/);
  assert.throws(() => computeShares(10, "nope", [{ memberId: "a", value: 0 }]), /BAD_MODE/);
});

test("weights split", () => {
  const r = computeShares(1000, "shares", [
    { memberId: "a", value: 2 }, { memberId: "b", value: 1 }, { memberId: "c", value: 1 },
  ]);
  assert.deepEqual(r.map((x) => x.amount), [500, 250, 250]);
  const r2 = computeShares(100, "shares", [
    { memberId: "a", value: 1 }, { memberId: "b", value: 1 }, { memberId: "c", value: 1 },
  ]);
  assert.deepEqual(r2.map((x) => x.amount), [34, 33, 33]);
});

test("property: every split sums to the amount and is deterministic", () => {
  const r = rng(42);
  for (let i = 0; i < 5000; i++) {
    const n = int(r, 1, 12);
    const amount = int(r, 1, r() < 0.1 ? 1e11 : 100000);
    const mode = ["equal", "exact", "shares"][int(r, 0, 2)];
    let parts;
    if (mode === "equal") {
      parts = Array.from({ length: n }, (_, k) => ({ memberId: "m" + k, value: r() < 0.3 ? int(r, -50, Math.floor(amount / (n * 2))) : 0 }));
    } else if (mode === "exact") {
      const cuts = Array.from({ length: n - 1 }, () => int(r, 0, amount)).sort((a, b) => a - b);
      const pts = [0, ...cuts, amount];
      parts = Array.from({ length: n }, (_, k) => ({ memberId: "m" + k, value: pts[k + 1] - pts[k] }));
    } else {
      parts = Array.from({ length: n }, (_, k) => ({ memberId: "m" + k, value: int(r, 1, 100) }));
    }
    let res;
    try { res = computeShares(amount, mode, parts); } catch (e) {
      assert.match(e.message, /NEGATIVE_SHARE|MODIFIERS_EXCEED_TOTAL/);
      continue;
    }
    assert.equal(res.reduce((a, x) => a + x.amount, 0), amount);
    assert.ok(res.every((x) => Number.isSafeInteger(x.amount) && x.amount >= 0));
    assert.deepEqual(computeShares(amount, mode, parts), res);
  }
});

test("property: balances sum to zero, pairwise and simplified debts settle them", () => {
  const r = rng(7);
  for (let i = 0; i < 2000; i++) {
    const n = int(r, 2, 8);
    const ids = Array.from({ length: n }, (_, k) => "m" + k);
    const entries = [];
    const ne = int(r, 0, 15);
    for (let j = 0; j < ne; j++) {
      const amount = int(r, 1, 50000);
      const payerId = ids[int(r, 0, n - 1)];
      if (r() < 0.2) {
        let to = ids[int(r, 0, n - 1)];
        if (to === payerId) to = ids[(ids.indexOf(payerId) + 1) % n];
        entries.push({ payerId, amount, shares: [{ memberId: to, amount }] });
      } else {
        const subset = ids.filter(() => r() < 0.7);
        const parts = (subset.length ? subset : [payerId]).map((id) => ({ memberId: id, value: int(r, 1, 3) }));
        entries.push({ payerId, amount, shares: computeShares(amount, "shares", parts) });
      }
    }
    const bal = computeBalances(ids, entries);
    assert.equal(Object.values(bal).reduce((a, b) => a + b, 0), 0);

    const apply = (debts) => {
      const b = { ...bal };
      for (const d of debts) { assert.ok(d.amount > 0); b[d.from] += d.amount; b[d.to] -= d.amount; }
      return b;
    };
    const simp = simplifyDebts(ids, bal);
    assert.ok(simp.length <= n - 1);
    assert.ok(Object.values(apply(simp)).every((v) => v === 0));
    const pw = pairwiseDebts(ids, entries);
    assert.ok(Object.values(apply(pw)).every((v) => v === 0));
  }
});

// Made-up dinner: 290.00 split between 10 people (29.00 each), four of whom
// paid something. Greedy breaks p3's 16.20 into 14.20 + 1.30 + 0.70.
const dinner = {
  ids: ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"],
  bal: { p1: 5870, p2: 3030, p3: -1620, p4: 10120, p5: -2900, p6: -2900, p7: -2900, p8: -2900, p9: -2900, p10: -2900 },
};
const settles = (ids, bal, debts) => {
  const b = { ...bal };
  for (const d of debts) { assert.ok(Number.isSafeInteger(d.amount) && d.amount > 0); b[d.from] += d.amount; b[d.to] -= d.amount; }
  return ids.every((id) => (b[id] || 0) === 0);
};

test("simplified: splits are not a few cents when they need not be", () => {
  const { ids, bal } = dinner;
  const g = greedyDebts(ids, bal);
  assert.ok(g.some((x) => x.amount < 100)); // the old plan
  const s = simplifyDebts(ids, bal);
  assert.ok(settles(ids, bal, s));
  assert.equal(s.length, g.length);
  assert.ok(Math.min(...s.map((x) => x.amount)) >= 1000);
  assert.deepEqual(simplifyDebts(ids, bal), s);
});

test("simplified: whole debts when they add up exactly", () => {
  const ids = ["a", "b", "c", "d", "e"];
  const bal = { a: 3000, b: 2000, c: -2000, d: -1800, e: -1200 };
  const s = simplifyDebts(ids, bal);
  assert.ok(settles(ids, bal, s));
  assert.equal(s.length, 3); // a <- d + e, b <- c; greedy splits e between a and b
  assert.ok(greedyDebts(ids, bal).length > 3);
});

test("property: simplified is never worse than greedy", () => {
  const r = rng(23);
  for (let i = 0; i < 1500; i++) {
    const n = int(r, 2, 14);
    const ids = Array.from({ length: n }, (_, k) => "m" + k);
    const entries = [];
    for (let j = int(r, 1, 8); j > 0; j--) {
      const amount = r() < 0.5 ? int(r, 1, 40) * 500 : int(r, 1, 30000);
      const parts = ids.filter(() => r() < 0.85).map((id) => ({ memberId: id, value: 0 }));
      if (parts.length) entries.push({ payerId: ids[int(r, 0, n - 1)], amount, shares: computeShares(amount, "equal", parts) });
    }
    const bal = computeBalances(ids, entries);
    const g = greedyDebts(ids, bal), s = simplifyDebts(ids, bal);
    assert.ok(settles(ids, bal, s));
    assert.ok(s.length <= g.length && s.length <= n - 1);
    if (s.length === g.length && s.length) {
      assert.ok(Math.min(...s.map((x) => x.amount)) >= Math.min(...g.map((x) => x.amount)));
    }
    assert.deepEqual(simplifyDebts(ids, bal), s);
  }
});

test("transfer reduces pairwise debt and can invert it", () => {
  const ids = ["anna", "luca"];
  const e1 = { payerId: "luca", amount: 2000, shares: [{ memberId: "anna", amount: 2000 }] };
  assert.deepEqual(pairwiseDebts(ids, [e1]), [{ from: "anna", to: "luca", amount: 2000 }]);
  const t = { payerId: "anna", amount: 1500, shares: [{ memberId: "luca", amount: 1500 }] };
  assert.deepEqual(pairwiseDebts(ids, [e1, t]), [{ from: "anna", to: "luca", amount: 500 }]);
  const t2 = { payerId: "anna", amount: 2500, shares: [{ memberId: "luca", amount: 2500 }] };
  assert.deepEqual(pairwiseDebts(ids, [e1, t2]), [{ from: "luca", to: "anna", amount: 500 }]);
});

// Alice +25.00, Carl 0, Bob -25.00; directly Bob owes Alice only 20.00,
// the other 5.00 runs Bob -> Carl -> Alice.
const viaCarl = {
  ids: ["alice", "carl", "bob"],
  entries: [
    { payerId: "alice", amount: 2000, shares: [{ memberId: "bob", amount: 2000 }] },
    { payerId: "carl", amount: 500, shares: [{ memberId: "bob", amount: 500 }] },
    { payerId: "alice", amount: 500, shares: [{ memberId: "carl", amount: 500 }] },
  ],
};
const pay = (from, to, amount) => ({ payerId: from, amount, shares: [{ memberId: to, amount }] });

test("simplified: the suggested payment through an intermediary previews as settled", () => {
  const { ids, entries } = viaCarl;
  assert.deepEqual(computeBalances(ids, entries), { alice: 2500, carl: 0, bob: -2500 });
  assert.deepEqual(groupDebts(ids, entries, true), [{ from: "bob", to: "alice", amount: 2500 }]);
  assert.equal(debtBetween(ids, entries, true, "bob", "alice"), 2500);
  assert.equal(debtBetween(ids, entries, true, "alice", "bob"), -2500);

  assert.deepEqual(transferPreview(ids, entries, true, "bob", "alice", 2500), { owed: 2500, after: 0, kind: "settled" });
  assert.deepEqual(transferPreview(ids, entries, true, "bob", "alice", 1000), { owed: 2500, after: 1500, kind: "partial" });
  assert.deepEqual(transferPreview(ids, entries, true, "bob", "alice", 2501), { owed: 2500, after: -1, kind: "flips" });
  assert.deepEqual(transferPreview(ids, entries, true, "bob", "alice", 3000), { owed: 2500, after: -500, kind: "flips" });
  // Every suggested payment previews as settled, and recording it settles the group.
  for (const d of groupDebts(ids, entries, true)) {
    assert.equal(transferPreview(ids, entries, true, d.from, d.to, d.amount).kind, "settled");
  }
  const done = [...entries, pay("bob", "alice", 2500)];
  assert.ok(Object.values(computeBalances(ids, done)).every((v) => v === 0));
  assert.deepEqual(groupDebts(ids, done, true), []);
});

test("simplified: editing the recorded payment leaves it out of the preview", () => {
  const { ids, entries } = viaCarl;
  const recorded = [...entries, { id: "t1", ...pay("bob", "alice", 2500) }];
  const others = recorded.filter((e) => e.id !== "t1");
  assert.equal(transferPreview(ids, others, true, "bob", "alice", 2500).kind, "settled");
});

test("pairwise: the preview is unchanged, the direct debt minus the payment", () => {
  const { ids, entries } = viaCarl;
  assert.deepEqual(groupDebts(ids, entries, false), pairwiseDebts(ids, entries));
  assert.deepEqual(transferPreview(ids, entries, false, "bob", "alice", 2000), { owed: 2000, after: 0, kind: "settled" });
  assert.deepEqual(transferPreview(ids, entries, false, "bob", "alice", 2500), { owed: 2000, after: -500, kind: "flips" });
  assert.deepEqual(transferPreview(ids, entries, false, "bob", "carl", 100), { owed: 500, after: 400, kind: "partial" });
  assert.deepEqual(transferPreview(ids, entries, false, "alice", "bob", 100), { owed: -2000, after: -2100, kind: "flips" });
});

test("property: pairwise preview matches the old formula, every suggested payment settles", () => {
  const r = rng(11);
  for (let i = 0; i < 1000; i++) {
    const n = int(r, 2, 6);
    const ids = Array.from({ length: n }, (_, k) => "m" + k);
    const entries = [];
    for (let j = int(r, 0, 12); j > 0; j--) {
      const amount = int(r, 1, 20000);
      const payerId = ids[int(r, 0, n - 1)];
      const subset = ids.filter(() => r() < 0.7);
      const parts = (subset.length ? subset : [payerId]).map((id) => ({ memberId: id, value: int(r, 1, 3) }));
      entries.push({ payerId, amount, shares: computeShares(amount, "shares", parts) });
    }
    const a = ids[int(r, 0, n - 1)];
    const b = ids[(ids.indexOf(a) + int(r, 1, n - 1)) % n];
    const amt = int(r, 1, 30000);
    // Old app.js logic: direct debt, after = owed - amount.
    const d = pairwiseDebts(ids, entries).find((x) => (x.from === a && x.to === b) || (x.from === b && x.to === a));
    const owed = !d ? 0 : d.from === a ? d.amount : -d.amount;
    const after = owed - amt;
    const kind = owed > 0 && after === 0 ? "settled" : owed > 0 && after > 0 ? "partial" : after < 0 ? "flips" : null;
    assert.deepEqual(transferPreview(ids, entries, false, a, b, amt), { owed, after, kind });

    for (const simplify of [false, true]) {
      for (const x of groupDebts(ids, entries, simplify)) {
        assert.equal(transferPreview(ids, entries, simplify, x.from, x.to, x.amount).kind, "settled");
      }
    }
  }
});

test("expiry", () => {
  const base = { createdAt: 0, lastActivityAt: 10 * JS_DAY, settledDays: 14, openDays: 60, maxLifetimeDays: 180 };
  assert.equal(computeExpiry({ ...base, openBalances: false }), 24 * JS_DAY);
  assert.equal(computeExpiry({ ...base, openBalances: true }), 70 * JS_DAY);
  assert.equal(computeExpiry({ ...base, lastActivityAt: 170 * JS_DAY, openBalances: true }), 180 * JS_DAY);
  assert.equal(computeExpiry({ ...base, lastActivityAt: 170 * JS_DAY, openBalances: true, maxLifetimeDays: 0 }), 230 * JS_DAY);
});

test("module URLs carry an up-to-date cache-busting stamp", async () => {
  const { staleFiles } = await import("./stamp.mjs");
  assert.deepEqual(staleFiles(), [], "run: node test/stamp.mjs");
});
