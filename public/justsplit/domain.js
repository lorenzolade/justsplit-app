// JustSplit — pure domain logic (money, splits, balances, expiry).
//
// One module for both sides: the browser loads it, and the Worker imports it
// (src/worker.js, bundled by wrangler).
//
// Money is always an integer in the currency's minor unit (cents for EUR).
// No floating point is used in any money computation.

const JS_MAX_AMOUNT = 100000000000; // 1e11 minor units
const JS_MAX_WEIGHT = 100;
const JS_CATEGORIES = ["cibo", "drink", "spesa", "trasporti", "alloggio", "svago", "altro"];

// Minor-unit digits of an ISO 4217 currency (EUR 2, JPY 0, KWD 3).
function currencyDecimals(code) {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: code })
      .resolvedOptions().maximumFractionDigits;
  } catch (_) {
    return 2;
  }
}

// Parse a user-typed amount ("12,50", "12.5", "1.234,56") into minor units.
// Returns null when the text is not a valid positive-or-zero amount.
function parseAmount(text, decimals) {
  let s = String(text == null ? "" : text).replace(/[\s ']/g, "");
  if (!s) return null;
  if (!/^[0-9.,]+$/.test(s)) return null;
  const lastSep = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  let intPart = s, fracPart = "";
  if (lastSep >= 0) {
    const tail = s.slice(lastSep + 1);
    if (tail.length > 0 && tail.length <= decimals) {
      intPart = s.slice(0, lastSep);
      fracPart = tail;
    } else if (tail.length === 0) {
      intPart = s.slice(0, lastSep);
    }
  }
  intPart = intPart.replace(/[.,]/g, "");
  if (fracPart && /[.,]/.test(fracPart)) return null;
  if (!intPart) intPart = "0";
  if (intPart.length > 15) return null;
  const frac = (fracPart + "0".repeat(decimals)).slice(0, decimals);
  const value = Number(intPart) * 10 ** decimals + (decimals ? Number(frac) : 0);
  if (!Number.isSafeInteger(value) || value > JS_MAX_AMOUNT) return null;
  return value;
}

// Minor units -> plain decimal string, no grouping ("12,50", or "12.50" with sep ".").
function minorToInput(amount, decimals, sep = ",") {
  const neg = amount < 0;
  const abs = Math.abs(amount);
  const unit = 10 ** decimals;
  const i = Math.floor(abs / unit);
  const f = abs % unit;
  const s = decimals ? i + sep + String(f).padStart(decimals, "0") : String(i);
  return (neg ? "-" : "") + s;
}

// Largest-remainder distribution of `total` units proportionally to `weights`.
// Ties go to the earlier index. Returns integer shares summing to `total`.
function distribute(total, weights) {
  const W = weights.reduce((a, b) => a + b, 0);
  if (W <= 0) throw new Error("ZERO_WEIGHT");
  const base = weights.map((w) => Math.floor((total * w) / W));
  const rem = weights.map((w, i) => (total * w) - base[i] * W);
  let left = total - base.reduce((a, b) => a + b, 0);
  const order = weights.map((_, i) => i).sort((a, b) => (rem[b] - rem[a]) || (a - b));
  for (let k = 0; left > 0; k++, left--) base[order[k % order.length]] += 1;
  return base;
}

// Compute the share of every participant.
//   mode "equal":  parts[i].value = per-person modifier (may be 0 or negative)
//   mode "exact":  parts[i].value = exact share
//   mode "shares": parts[i].value = integer weight >= 1
// `parts` must be in member-creation order (used to break ties).
// Returns [{ memberId, amount }] or throws Error(code).
function computeShares(amount, mode, parts) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > JS_MAX_AMOUNT) throw new Error("BAD_AMOUNT");
  if (!Array.isArray(parts) || parts.length === 0) throw new Error("NO_PARTICIPANTS");
  const seen = new Set();
  for (const p of parts) {
    if (seen.has(p.memberId)) throw new Error("DUPLICATE_PARTICIPANT");
    seen.add(p.memberId);
    if (!Number.isSafeInteger(p.value)) throw new Error("BAD_VALUE");
  }
  let shares;
  if (mode === "equal") {
    const mods = parts.reduce((a, p) => a + p.value, 0);
    const rest = amount - mods;
    if (rest < 0) throw new Error("MODIFIERS_EXCEED_TOTAL");
    const eq = distribute(rest, parts.map(() => 1));
    shares = parts.map((p, i) => eq[i] + p.value);
    if (shares.some((s) => s < 0)) throw new Error("NEGATIVE_SHARE");
  } else if (mode === "exact") {
    if (parts.some((p) => p.value < 0)) throw new Error("NEGATIVE_SHARE");
    const sum = parts.reduce((a, p) => a + p.value, 0);
    if (sum !== amount) throw new Error("EXACT_SUM_MISMATCH");
    shares = parts.map((p) => p.value);
  } else if (mode === "shares") {
    if (parts.some((p) => p.value < 1 || p.value > JS_MAX_WEIGHT)) throw new Error("BAD_WEIGHT");
    shares = distribute(amount, parts.map((p) => p.value));
  } else {
    throw new Error("BAD_MODE");
  }
  return parts.map((p, i) => ({ memberId: p.memberId, amount: shares[i] }));
}

// entries: [{ payerId, amount, shares: [{ memberId, amount }] }] (expenses and
// transfers alike; a transfer is payer=from with a single share for `to`).
// Returns { [memberId]: balance } for every id in memberIds (paid - owed).
function computeBalances(memberIds, entries) {
  const bal = {};
  for (const id of memberIds) bal[id] = 0;
  for (const e of entries) {
    bal[e.payerId] = (bal[e.payerId] || 0) + e.amount;
    for (const s of e.shares) bal[s.memberId] = (bal[s.memberId] || 0) - s.amount;
  }
  return bal;
}

// Debts between people: every participant owes their share to the payer;
// opposite debts of a pair cancel out. memberIds gives the stable order.
// Returns [{ from, to, amount }] with amount > 0.
function pairwiseDebts(memberIds, entries) {
  const idx = new Map(memberIds.map((id, i) => [id, i]));
  const owe = new Map(); // "a|b" -> what a owes b
  for (const e of entries) {
    for (const s of e.shares) {
      if (s.memberId === e.payerId || s.amount === 0) continue;
      const k = s.memberId + "|" + e.payerId;
      owe.set(k, (owe.get(k) || 0) + s.amount);
    }
  }
  const out = [];
  const done = new Set();
  for (const k of owe.keys()) {
    const [a, b] = k.split("|");
    const pk = a < b ? a + "|" + b : b + "|" + a;
    if (done.has(pk)) continue;
    done.add(pk);
    const net = (owe.get(a + "|" + b) || 0) - (owe.get(b + "|" + a) || 0);
    if (net > 0) out.push({ from: a, to: b, amount: net });
    else if (net < 0) out.push({ from: b, to: a, amount: -net });
  }
  const ord = (id) => (idx.has(id) ? idx.get(id) : 1e9);
  out.sort((x, y) => (ord(x.from) - ord(y.from)) || (ord(x.to) - ord(y.to)));
  return out;
}

// Greedy: the biggest debtor pays the biggest creditor, repeat. Zeroes every
// balance in at most n-1 transfers, but the leftovers it splits off can be a
// payment of a few cents (a 16.20 debt paid as 14.20 + 1.30 + 0.70).
function greedyDebts(memberIds, balances) {
  const order = new Map(memberIds.map((id, i) => [id, i]));
  const people = memberIds.map((id) => ({ id, b: balances[id] || 0 }));
  const out = [];
  for (;;) {
    let deb = null, cred = null;
    for (const p of people) {
      if (p.b < 0 && (!deb || p.b < deb.b || (p.b === deb.b && order.get(p.id) < order.get(deb.id)))) deb = p;
      if (p.b > 0 && (!cred || p.b > cred.b || (p.b === cred.b && order.get(p.id) < order.get(cred.id)))) cred = p;
    }
    if (!deb || !cred) break;
    const amt = Math.min(-deb.b, cred.b);
    out.push({ from: deb.id, to: cred.id, amount: amt });
    deb.b += amt;
    cred.b -= amt;
  }
  return out;
}

// Search budget (steps): a few ms even with 50 members.
const JS_SIMPLIFY_BUDGET = 12000;

// Simplified debts. Creditors are paid one after the other, smallest first:
// each takes whole debts, and when they don't add up to exactly what it is
// owed, one debtor pays the gap and carries the rest of their debt to the next
// creditor. The search picks which debts and which debtor, preferring
// (1) fewer transfers, then (2) the largest smallest transfer (then the
// second smallest...), so a split avoids payments of a few cents. Exact to the
// cent, nothing rounded away. It starts from the greedy plan and only replaces it with a better one,
// so it is never worse than greedy (at most n-1 transfers). Debtors owing the
// same amount are interchangeable (the search works on amounts; ties go to the
// member created first), so the same balances always give the same plan.
function simplifyDebts(memberIds, balances) {
  const order = new Map(memberIds.map((id, i) => [id, i]));
  const greedy = greedyDebts(memberIds, balances);
  if (greedy.length < 2) return greedy;

  const debtors = [], creditors = [];
  for (const id of memberIds) {
    const b = balances[id] || 0;
    if (b < 0) debtors.push({ id, amt: -b });
    else if (b > 0) creditors.push({ id, amt: b });
  }
  debtors.sort((a, b) => (b.amt - a.amt) || (order.get(a.id) - order.get(b.id)));
  creditors.sort((a, b) => (a.amt - b.amt) || (order.get(a.id) - order.get(b.id)));
  const vals = [], counts = [];
  for (const d of debtors) {
    if (vals.length && vals[vals.length - 1] === d.amt) counts[counts.length - 1]++;
    else { vals.push(d.amt); counts.push(1); }
  }
  const K = vals.length, C = creditors.length;

  // Plans compare by transfer count, then by their amounts sorted smallest
  // first: a larger smallest transfer wins, then a larger second smallest...
  const asc = (xs) => xs.map((x) => x.amount).sort((a, b) => a - b);
  let bestT = greedy.length, bestAmts = asc(greedy), bestPath = null;
  let steps = 0;
  const path = []; // { v: value index (a new debtor) or -1 (the carried one), c, amount }
  const beats = (amts) => {
    for (let i = 0; i < amts.length; i++) if (amts[i] !== bestAmts[i]) return amts[i] > bestAmts[i];
    return false;
  };
  // Could a plan with at least t transfers whose smallest is `min` still win?
  const promising = (t, min) => t < bestT || (t === bestT && min >= bestAmts[0]);

  // Whole debts left whose sum is at most `need`, largest first.
  function subsets(need, fn) {
    const take = new Array(K).fill(0);
    (function walk(i, left) {
      if (++steps > JS_SIMPLIFY_BUDGET) return;
      if (i === K) { fn(take, need - left); return; }
      for (let n = Math.min(counts[i], Math.floor(left / vals[i])); n >= 0; n--) {
        take[i] = n;
        walk(i + 1, left - n * vals[i]);
        if (steps > JS_SIMPLIFY_BUDGET) break;
      }
      take[i] = 0;
    })(0, need);
  }

  function search(ci, carry, t, min, left) {
    if (++steps > JS_SIMPLIFY_BUDGET) return;
    if (ci === C) {
      const amts = asc(path);
      if (t < bestT || (t === bestT && beats(amts))) { bestT = t; bestAmts = amts; bestPath = path.slice(); }
      return;
    }
    // Every debtor still to place costs at least one transfer.
    if (!promising(t + left + (carry > 0 ? 1 : 0), min)) return;
    let need = creditors[ci].amt;
    const mark = path.length;
    if (carry > 0) {
      const amount = Math.min(carry, need);
      path.push({ v: -1, c: ci, amount });
      if (carry >= need) {
        search(ci + 1, carry - need, t + 1, Math.min(min, amount), left);
        path.length = mark;
        return;
      }
      need -= carry; t += 1; min = Math.min(min, carry);
    }
    subsets(need, (take, sum) => {
      const base = path.length;
      let tt = t, mm = min, ll = left;
      for (let i = 0; i < K; i++) {
        for (let n = 0; n < take[i]; n++) path.push({ v: i, c: ci, amount: vals[i] });
        counts[i] -= take[i]; tt += take[i]; ll -= take[i];
        if (take[i]) mm = Math.min(mm, vals[i]);
      }
      const gap = need - sum;
      if (gap === 0) search(ci + 1, 0, tt, mm, ll);
      else if (ci < C - 1) {
        // One more debtor pays the gap and carries the rest onwards.
        for (let i = 0; i < K; i++) {
          if (!counts[i] || vals[i] <= gap) continue;
          counts[i]--;
          path.push({ v: i, c: ci, amount: gap });
          search(ci + 1, vals[i] - gap, tt + 1, Math.min(mm, gap), ll - 1);
          path.pop();
          counts[i]++;
        }
      }
      for (let i = 0; i < K; i++) counts[i] += take[i];
      path.length = base;
    });
    path.length = mark;
  }
  search(0, 0, 0, Infinity, debtors.length);
  if (!bestPath) return greedy;

  const queue = vals.map((v) => debtors.filter((d) => d.amt === v).map((d) => d.id));
  let carried = null;
  const out = bestPath.map((p) => {
    const from = p.v < 0 ? carried : queue[p.v].shift();
    if (p.v >= 0) carried = from; // a new debtor either pays whole or becomes the carried one
    return { from, to: creditors[p.c].id, amount: p.amount };
  });
  return out.sort((x, y) => (order.get(x.from) - order.get(y.from)) || (order.get(x.to) - order.get(y.to)));
}

// The debts the group shows: greedy simplified transfers when the group has
// "simplify" on, otherwise the debts between people. The suggested-payments
// list and the transfer preview both use this, so they always agree.
function groupDebts(memberIds, entries, simplify) {
  return simplify ? simplifyDebts(memberIds, computeBalances(memberIds, entries)) : pairwiseDebts(memberIds, entries);
}

// What a owes b in that view: > 0 a owes b, < 0 b owes a, 0 no debt shown.
function debtBetween(memberIds, entries, simplify, a, b) {
  const d = groupDebts(memberIds, entries, simplify).find((x) => (x.from === a && x.to === b) || (x.from === b && x.to === a));
  if (!d) return 0;
  return d.from === a ? d.amount : -d.amount;
}

// Preview of recording a transfer of `amount` from `from` to `to`, measured
// against the debt the group shows (entries must leave out a transfer being
// edited). after = owed - amount, so paying exactly a suggested payment always
// reads as settled. (Recomputing the simplified view with the transfer added
// would not: the greedy plan reshuffles when payments are made out of order.)
// kind: "settled" (from owed to, nothing left), "partial" (from still owes
// to), "flips" (now to owes from), or null.
function transferPreview(memberIds, entries, simplify, from, to, amount) {
  const owed = debtBetween(memberIds, entries, simplify, from, to);
  const after = owed - amount;
  let kind = null;
  if (owed > 0 && after === 0) kind = "settled";
  else if (owed > 0 && after > 0) kind = "partial";
  else if (after < 0) kind = "flips";
  return { owed, after, kind };
}

const JS_DAY = 86400000;

// Expiry timestamp (ms) per the lifecycle rules.
function computeExpiry(o) {
  const days = o.openBalances ? o.openDays : o.settledDays;
  let exp = o.lastActivityAt + days * JS_DAY;
  if (o.maxLifetimeDays > 0) exp = Math.min(exp, o.createdAt + o.maxLifetimeDays * JS_DAY);
  return exp;
}

export {
  JS_MAX_AMOUNT, JS_MAX_WEIGHT, JS_CATEGORIES, JS_DAY,
  currencyDecimals, parseAmount, minorToInput, distribute, computeShares,
  computeBalances, pairwiseDebts, greedyDebts, simplifyDebts, groupDebts, debtBetween, transferPreview,
  computeExpiry,
};
