// Engine tests: determinism, rules, league, comparison. node test_engine.mjs
import assert from 'node:assert';
import { playDuel, playLeg, runLeague, compareVersions, ordersFromSeed, hashDuelLog, exportDuelLog, importDuelLog, replayMatches, bidStatus, ORDERS_PER_DUEL, START_CAPACITY } from './game/src/engine.js';
import { BOTS, ALL_BOTS, botById } from './game/src/bots.js';

// Orders: 30, size 1..5, ceiling 8..28, deterministic per seed.
for (const seed of ['a', 'arena-42', '123', '']) {
  const o1 = ordersFromSeed(seed);
  assert.deepEqual(o1, ordersFromSeed(seed));
  assert.equal(o1.length, ORDERS_PER_DUEL);
  for (const o of o1) {
    assert.ok(o.size >= 1 && o.size <= 5);
    assert.ok(o.ceiling >= 8 && o.ceiling <= 28);
  }
}

// Determinism: same seed + bots => identical log and hash, every pairing.
for (const a of BOTS) for (const b of BOTS) {
  const d1 = playDuel(a, b, 'det-7');
  const d2 = playDuel(a, b, 'det-7');
  assert.deepEqual(d1, d2);
  assert.equal(d1.hash, hashDuelLog(d1));
  assert.match(d1.hash, /^[0-9a-f]{8}$/);
}

// Rules across many seeds: valid bids only, capacity/score accounting,
// lowest bid wins, ties to fixed seat priority, seats swapped in leg 2.
for (let s = 0; s < 60; s++) {
  const a = BOTS[s % BOTS.length];
  const b = BOTS[(s + 1) % BOTS.length];
  const duel = playDuel(a, b, 'seed-' + s);
  assert.deepEqual(duel.legs[0].bots, [a.id, b.id]);
  assert.deepEqual(duel.legs[1].bots, [b.id, a.id]);
  // Same order sequence in both legs.
  assert.deepEqual(
    duel.legs[0].log.map((e) => [e.size, e.ceiling]),
    duel.legs[1].log.map((e) => [e.size, e.ceiling]),
  );
  for (const leg of duel.legs) {
    const cap = [START_CAPACITY, START_CAPACITY];
    const score = [0, 0];
    for (const e of leg.log) {
      e.bids.forEach((bid, seat) => {
        if (bid !== null) {
          assert.ok(Number.isInteger(bid));
          assert.ok(bid > 3 * e.size && bid <= e.ceiling, 'bid in range');
          assert.ok(cap[seat] >= e.size, 'bidder had capacity');
        }
      });
      if (e.bids[0] !== null && e.bids[1] !== null && e.bids[0] !== e.bids[1]) {
        assert.equal(e.winner, e.bids[0] < e.bids[1] ? 0 : 1, 'lowest wins');
      }
      if (e.bids[0] !== null && e.bids[0] === e.bids[1]) {
        assert.equal(e.winner, 0, 'tie: fixed seat 1 priority');
      }
      if (e.winner >= 0) {
        assert.equal(e.profit, e.bids[e.winner] - 3 * e.size);
        cap[e.winner] -= e.size;
        score[e.winner] += e.profit;
      } else {
        assert.equal(e.profit, 0);
      }
      assert.deepEqual(e.capacityAfter, cap);
      assert.deepEqual(e.scoreAfter, score);
      assert.ok(cap[0] >= 0 && cap[1] >= 0);
    }
    assert.deepEqual(leg.score, score);
  }
  assert.equal(duel.total[0], duel.legs[0].score[0] + duel.legs[1].score[1]);
  assert.equal(duel.total[1], duel.legs[0].score[1] + duel.legs[1].score[0]);
}

// A bot that always passes / bids invalid never wins and never crashes.
const passer = { id: 'passer', name: 'Passer', bid: () => null };
const cheat = { id: 'cheat', name: 'Cheat', bid: () => 1 }; // at/below cost
const d = playDuel(passer, cheat, 'x');
assert.deepEqual(d.total, [0, 0]);
assert.equal(d.winner, -1);

// League: standings add up.
const { standings, results } = runLeague(BOTS, ['l1', 'l2', 'l3']);
assert.equal(results.length, (BOTS.length * (BOTS.length - 1)) / 2 * 3); // every pair x 3 seeds
for (const r of standings) {
  assert.equal(r.w + r.d + r.l, r.duels);
  assert.equal(r.points, r.w * 3 + r.d);
}
assert.equal(standings.reduce((s, r) => s + r.w, 0), standings.reduce((s, r) => s + r.l, 0));

// Comparison: rows for 3 opponents x 3 seeds, changed orders consistent.
const cmp = compareVersions(botById('taktik'), botById('taktik-v2'),
  [botById('sprint'), botById('marge'), botById('zufall-fix')], ['c1', 'c2', 'c3']);
assert.equal(cmp.rows.length, 9);
assert.equal(cmp.summary.duels, 9);
// A changed order: the compared bot's bid or win differs, or the
// opponent reacted differently to the new history (win flips to/from
// unfilled while the compared bot still loses).
for (const c of cmp.changed) assert.ok(c.index >= 0 && c.index < ORDERS_PER_DUEL);

// A throwing / history-mutating bot cannot crash or rewrite a duel.
const hostile = { id: 'hostile', name: 'Hostile', bid(view) {
  if (view.history.length) { view.history[0].bids[0] = 999; view.history[0].scoreAfter[0] = 999; }
  if (view.orderIndex === 3) throw new Error('boom');
  return view.costPerUnit * view.order.size + 1 <= view.order.ceiling
    ? view.costPerUnit * view.order.size + 1 : null;
} };
const hd = playDuel(hostile, botById('marge'), 'hostile-1');
assert.ok(hd.legs.every((leg) => leg.log.every((e) => e.bids[0] !== 999 && e.scoreAfter[0] !== 999)));

// Import: intact log verifies; tampered profit is caught even with a fixed-up hash.
const good = importDuelLog(exportDuelLog(hd));
assert.ok(good.hashOk && good.consistent);
const tampered = JSON.parse(exportDuelLog(hd));
tampered.legs[0].log[0].profit += 5;
tampered.hash = hashDuelLog(tampered);
const bad = importDuelLog(JSON.stringify(tampered));
assert.ok(bad.hashOk && !bad.consistent && bad.problems.length > 0);


// bidStatus: every no-bid reason is distinct and recorded.
assert.equal(bidStatus(null, { size: 1, ceiling: 20 }, 24), 'pass');
assert.equal(bidStatus(3, { size: 1, ceiling: 20 }, 24), 'invalid-low');
assert.equal(bidStatus(21, { size: 1, ceiling: 20 }, 24), 'invalid-high');
assert.equal(bidStatus(4.5, { size: 1, ceiling: 20 }, 24), 'invalid');
assert.equal(bidStatus(null, { size: 5, ceiling: 20 }, 2), 'no-capacity');
assert.equal(bidStatus(null, { size: 1, ceiling: 20 }, 24, true), 'threw');
assert.equal(bidStatus(10, { size: 1, ceiling: 20 }, 24), 'valid');
for (const leg of hd.legs) for (const e of leg.log) {
  assert.equal(e.status.length, 2); assert.equal(e.rawBids.length, 2);
}
assert.ok(hd.legs.some((leg) => leg.log.some((e) => e.status[0] === 'threw')), 'throw recorded');

// Import strictness: renamed bots / fabricated bids pass consistency
// only until replayMatches re-runs the named bots.
const real = playDuel(botById('sprint'), botById('zufall-fix'), 'forge-1');
const forged = JSON.parse(exportDuelLog(real));
forged.bots = ['marge', 'taktik'];
forged.legs[0].bots = ['marge', 'taktik'];
forged.legs[1].bots = ['taktik', 'marge'];
forged.hash = hashDuelLog(forged);
const forgedCheck = importDuelLog(JSON.stringify(forged));
assert.ok(forgedCheck.consistent, 'forged log is internally consistent');
assert.ok(!replayMatches(forgedCheck.duel, botById('marge'), botById('taktik')).ok,
  'but re-running the named bots exposes it');
assert.ok(replayMatches(real, botById('sprint'), botById('zufall-fix')).ok);
// Key order does not change the hash (canonical JSON).
const reordered = Object.fromEntries(Object.entries(JSON.parse(exportDuelLog(real))).reverse());
assert.equal(hashDuelLog(reordered), real.hash);
assert.ok(importDuelLog(JSON.stringify(reordered)).hashOk);
// Schema: missing seed / null leg / bad version throw with a path.
assert.throws(() => importDuelLog('{"version":2,"legs":[null,null],"seed":"x","bots":["a","b"]}'), /leg 1/);
assert.throws(() => importDuelLog('{"legs":[],"seed":"x","bots":["a","b"]}'), /version/);
const noSeed = JSON.parse(exportDuelLog(real)); delete noSeed.seed;
assert.throws(() => importDuelLog(JSON.stringify(noSeed)), /seed/);
const badVer = JSON.parse(exportDuelLog(real)); badVer.version = 99;
assert.throws(() => importDuelLog(JSON.stringify(badVer)), /version/);
// Tampered reason/status caught even with fixed hash.
const tampered2 = JSON.parse(exportDuelLog(real));
tampered2.legs[0].log[0].reason = 'made up';
tampered2.hash = hashDuelLog(tampered2);
assert.ok(!importDuelLog(JSON.stringify(tampered2)).consistent);
// League rejects duplicate ids; compare classifies changed orders.
assert.throws(() => runLeague([botById('marge'), botById('marge')], ['x']), /unique/);
for (const c of cmp.changed) {
  assert.ok(['flip', 'price-only', 'cascade'].includes(c.kind));
  assert.equal(c.delta, c.yProfit - c.xProfit);
}
assert.ok(cmp.changed.every((c, i, arr) => i === 0 || Math.abs(arr[i - 1].delta) >= Math.abs(c.delta)),
  'changed sorted by |delta|');

// Bayes: deterministic, always valid-or-pass, charges the ceiling
// when the opponent cannot take the order, and its model readout
// agrees with the bid it actually placed.
import { bayesModel } from './game/src/bots.js';
const bayes = botById('bayes');
assert.equal(bayes.bid({ order: { size: 5, ceiling: 28 }, orderIndex: 0, ordersLeft: 30,
  capacity: 24, opponentCapacity: 3, score: 0, opponentScore: 0,
  costPerUnit: 3, random: () => 0.5, history: [], seat: 0 }), 28,
  'uncontested order: full ceiling');
for (const opp of ALL_BOTS) {
  const d1 = playDuel(bayes, opp, 'bayes-det');
  assert.deepEqual(d1, playDuel(bayes, opp, 'bayes-det'));
  for (const leg of d1.legs) for (const e of leg.log) {
    assert.ok(e.status.every((st) => st === 'valid' || st === 'pass' || st === 'no-capacity'),
      'Bayes never bids invalid');
  }
}
{
  const leg = playDuel(bayes, botById('mimic'), 'arena-72').legs[0];
  const e = leg.log[16];
  const prev = leg.log[15];
  const m = bayesModel({ order: { size: e.size, ceiling: e.ceiling }, orderIndex: e.index,
    ordersLeft: ORDERS_PER_DUEL - e.index, capacity: prev.capacityAfter[0],
    opponentCapacity: prev.capacityAfter[1], score: prev.scoreAfter[0],
    opponentScore: prev.scoreAfter[1], costPerUnit: 3,
    history: leg.log.slice(0, 16), seat: 0 });
  // Cover moment arena-72 #17: Mimic's capacity is below the order
  // size, so Bayes charges the full ceiling (uncontested branch);
  // the raw model alone would have bid lower.
  assert.ok(prev.capacityAfter[1] < e.size, 'opponent cannot take the cover order');
  assert.equal(e.bids[0], e.ceiling, 'full ceiling charged');
  assert.ok(m.bestBid < e.ceiling && m.passRate >= 0 && m.passRate <= 1);
}
// Accounting decomposition sums exactly to the total score gain.
{
  const opps = ALL_BOTS.filter((b) => b.id !== 'mimic' && b.id !== 'bayes');
  const c2 = compareVersions(botById('mimic'), bayes, opps,
    Array.from({ length: 10 }, (_, i) => 'cmp-' + (i + 1)));
  assert.equal(c2.changed.reduce((sum, c) => sum + c.delta, 0),
    c2.summary.yScore - c2.summary.xScore, 'flip + price-only deltas = total gain');
  assert.ok(c2.summary.yScore > c2.summary.xScore * 1.5, 'Bayes >> Mimic on identical tasks');
}

// Level-k arms race: Mirage (level-2 poisoner) beats the learner it
// models, Bayes v2 (forgetting) beats Bayes v1, cover moment is a
// contested predicted-minus-1 harvest with a lead flip.
{
  const mirage = botById('mirage');
  let w = 0;
  for (let i = 1; i <= 60; i++)
    if (playDuel(mirage, bayes, 'league-' + i).winner === 0) w++;
  assert.ok(w >= 55, `Mirage beats Bayes ${w}/60`);
  let w2 = 0;
  for (let i = 1; i <= 60; i++)
    if (playDuel(botById('bayes-v2'), bayes, 'league-' + i).winner === 0) w2++;
  assert.ok(w2 > 30, `Bayes v2 beats Bayes ${w2}/60`);
  const leg = playDuel(mirage, bayes, 'arena-122').legs[0];
  const e = leg.log[12];
  assert.equal(e.winner, 0); assert.equal(e.bids[0] + 1, e.bids[1], 'harvest = predicted - 1');
  assert.ok(leg.log[11].scoreAfter[0] < leg.log[11].scoreAfter[1] &&
    e.scoreAfter[0] > e.scoreAfter[1], 'cover lead flip');
  const veritas = botById('veritas');
  let w3 = 0;
  for (let i = 1; i <= 60; i++)
    if (playDuel(veritas, mirage, 'league-' + i).winner === 0) w3++;
  assert.ok(w3 >= 55, `Veritas beats Mirage ${w3}/60`);
  // Cover moment arena-707 #18 is a true harvest: Bayes would bid
  // 23, Mirage harvests at 22, Veritas counter-harvests at 21.
  const cleg = playDuel(veritas, mirage, 'arena-707').legs[0];
  const ce = cleg.log[17];
  assert.equal(ce.winner, 0);
  assert.deepEqual(ce.bids, [21, 22], 'counter-harvest = predicted - 1');
  assert.ok(cleg.log[16].scoreAfter[0] < cleg.log[16].scoreAfter[1] &&
    ce.scoreAfter[0] > ce.scoreAfter[1], 'cover lead flip');
  const opps = ALL_BOTS.filter((b) => b.id !== 'mimic' && b.id !== 'veritas');
  const c3 = compareVersions(botById('mimic'), veritas, opps,
    Array.from({ length: 10 }, (_, i) => 'cmp-' + (i + 1)));
  assert.equal(c3.changed.reduce((sum, c) => sum + c.delta, 0),
    c3.summary.yScore - c3.summary.xScore, 'veritas decomposition sums exactly');
}

// Evidence-chain hardening: tampered log keeping the original hash,
// invalid-type bids round-tripping, strict import schema.
{
  const real2 = playDuel(botById('marge'), botById('taktik'), 'tamper-1');
  const tampered = JSON.parse(exportDuelLog(real2));
  tampered.legs[0].log[0].rawBids = [27, 28];
  tampered.total = [999, 0]; // hash field untouched
  assert.ok(!replayMatches(tampered, botById('marge'), botById('taktik')).ok,
    'tampered log with original hash fails replayMatches');
  const weird = { id: 'weird', name: 'Weird', blurb: '', bid: () => 'ten' };
  const wd = playDuel(weird, botById('sprint'), 'weird-1');
  const wc = importDuelLog(exportDuelLog(wd));
  assert.ok(wc.hashOk && wc.consistent, 'invalid-type bids round-trip');
  assert.ok(wd.legs[0].log.every((e) => e.status[0] === 'invalid' || e.status[0] === 'no-capacity'));
  const extra = JSON.parse(exportDuelLog(real2));
  extra.nonce = 1; extra.hash = hashDuelLog(extra);
  assert.ok(!importDuelLog(JSON.stringify(extra)).consistent, 'extra field rejected');
  const strBid = JSON.parse(exportDuelLog(real2));
  strBid.legs[0].log[0].rawBids[0] = '10'; strBid.hash = hashDuelLog(strBid);
  assert.ok(!importDuelLog(JSON.stringify(strBid)).consistent, 'string rawBid rejected');
  assert.throws(() => playDuel(botById('marge'), botById('taktik'), ''), /seed/);
}


// Golden headline numbers: the exact figures the UI/README/main.ts
// quote, pinned so a bot change cannot silently stale them.
{
  const league = runLeague(ALL_BOTS,
    Array.from({ length: 60 }, (_, i) => 'league-' + (i + 1)));
  assert.equal(league.results.length, 2700);
  assert.deepEqual(league.standings.map((r) => [r.id, r.points, r.w, r.d, r.l]), [
    ['veritas', 1539, 512, 3, 25], ['mirage', 1368, 456, 0, 84],
    ['bayes-v2', 1189, 396, 1, 143], ['bayes', 1113, 371, 0, 169],
    ['mimic', 604, 199, 7, 334], ['taktik-v2', 523, 173, 4, 363],
    ['marge', 492, 163, 3, 374], ['sprint', 437, 143, 8, 389],
    ['zufall-fix', 423, 140, 3, 397], ['taktik', 395, 130, 5, 405],
  ], 'league standings golden');
  const hold = runLeague(ALL_BOTS,
    Array.from({ length: 20 }, (_, i) => 'holdout-' + (i + 1)));
  assert.deepEqual([hold.standings[0].id, hold.standings[0].points,
    hold.standings[0].w, hold.standings[0].d, hold.standings[0].l],
    ['veritas', 495, 165, 0, 15], 'separate-seed golden');
  const opps = ALL_BOTS.filter((b) => b.id !== 'mimic' && b.id !== 'veritas');
  const c = compareVersions(botById('mimic'), botById('veritas'), opps,
    Array.from({ length: 10 }, (_, i) => 'cmp-' + (i + 1)));
  assert.deepEqual([c.summary.xScore, c.summary.yScore, c.summary.xWins,
    c.summary.yWins, c.summary.duels], [7230, 14835, 34, 78, 80],
    'compare golden');
  const oppGain = c.rows.reduce((sum, r) => sum + r.yTotal[1] - r.xTotal[1], 0);
  assert.equal((c.summary.yScore - c.summary.xScore) - oppGain, 7231,
    'margin gain golden');
  // Decomposition gross flows + counts, cover frame, averages.
  const byKind = (k) => c.changed.filter((x) => x.kind === k);
  const sum = (a) => a.reduce((t, x) => t + x.delta, 0);
  assert.deepEqual([byKind('flip').length, sum(byKind('flip')),
    byKind('price-only').length, sum(byKind('price-only')),
    byKind('cascade').length, sum(byKind('cascade'))],
    [1558, 3896, 761, 3709, 714, 0], 'decomposition golden');
  const gross = (k) => byKind(k).reduce((g, x) =>
    (x.delta >= 0 ? g[0] += x.delta : g[1] += x.delta, g), [0, 0]);
  assert.deepEqual([gross('flip'), gross('price-only')],
    [[7063, -3167], [3795, -86]], 'gross flows golden');
  const champ = league.standings[0];
  assert.equal(champ.avgScore.toFixed(1), '181.4', 'champ avg golden');
  const cover = playDuel(botById('veritas'), botById('mirage'), 'arena-707').legs[0];
  assert.deepEqual([cover.log[16].scoreAfter, cover.log[17].scoreAfter,
    cover.log[17].bids, cover.log[17].profit],
    [[29, 33], [41, 33], [21, 22], 12], 'cover frame golden');
}

// Forged rawKinds narratives and v1 logs are rejected; a factory
// bot gets a fresh instance per leg (no leg-1 memory into leg 2).
{
  const real = playDuel(botById('marge'), botById('taktik'), 'forge-1');
  const f1 = JSON.parse(exportDuelLog(real));
  f1.legs[0].log[0].status[0] = 'threw'; // rawKinds says otherwise
  f1.hash = hashDuelLog(f1);
  assert.ok(!importDuelLog(JSON.stringify(f1)).consistent, 'forged threw rejected');
  const f2 = JSON.parse(exportDuelLog(real));
  f2.version = 1;
  assert.throws(() => importDuelLog(JSON.stringify(f2)), /version 1/);
  let legsSeen = 0;
  const factory = () => { legsSeen++; let n = 0;
    return { id: 'mem', name: 'Mem', blurb: '', bid: () => (++n, null) }; };
  playDuel(factory, botById('sprint'), 'mem-1');
  assert.equal(legsSeen, 3, 'factory called per leg (+id probe)');
}

console.log('all BotArena engine tests passed');
console.log('league:', standings.map((r) => `${r.name} ${r.points}pts avg ${r.avgScore.toFixed(1)}`).join(' · '));
console.log('taktik vs v2:', JSON.stringify(cmp.summary), 'changed orders:', cmp.changed.length);
