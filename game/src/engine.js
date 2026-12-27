// BotArena engine — deterministic sealed-bid delivery duels.
// Pure functions, no DOM, no network. Same seed + same bots => same log.
// API: playDuel(botA, botB, seed), runLeague(bots, seeds),
// compareVersions(x, y, opponents, seeds), exportDuelLog(duel),
// importDuelLog(json) -> { duel, hashOk, consistent, problems },
// replayMatches(duel, botA, botB) -> re-run the bots, compare hash.
// Every log entry records rawBids + bidStatus per seat
// (valid/pass/invalid-low/invalid-high/invalid/no-capacity/threw),
// so "why no bid" is never guessed after the fact.

export const ORDERS_PER_DUEL = 30;
export const START_CAPACITY = 24;
export const COST_PER_UNIT = 3;

// mulberry32: small deterministic PRNG, seeded from any string/number.
export function seedToInt(seed) {
  const s = String(seed);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function seededRng(seed) {
  let a = seedToInt(seed) || 1;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The 30 orders of a duel: size 1..5, ceiling 8..28 (always above cost
// for at least the smallest profitable bid on most orders).
export function ordersFromSeed(seed) {
  const rnd = seededRng('orders:' + seed);
  const orders = [];
  for (let i = 0; i < ORDERS_PER_DUEL; i++) {
    const size = 1 + Math.floor(rnd() * 5);
    const ceiling = 8 + Math.floor(rnd() * 21);
    orders.push({ index: i, size, ceiling });
  }
  return orders;
}

// Classify one seat's raw return value. Priority: a throw is a throw;
// an invalid bid is reported as invalid even without capacity (the
// bot did bid, badly); a pass with no capacity reports the binding
// reason, no-capacity.
export function bidStatus(raw, order, capacity, threw = false) {
  if (threw) return 'threw';
  if (raw === null || raw === undefined)
    return capacity < order.size ? 'no-capacity' : 'pass';
  if (!Number.isInteger(raw)) return 'invalid';
  if (raw <= COST_PER_UNIT * order.size) return 'invalid-low';
  if (raw > order.ceiling) return 'invalid-high';
  if (capacity < order.size) return 'no-capacity';
  return 'valid';
}

export const BID_STATUS_LABEL = {
  valid: 'valid bid', pass: 'pass', 'invalid-low': 'invalid · at/under cost',
  'invalid-high': 'invalid · over ceiling', invalid: 'invalid · not an integer',
  'no-capacity': 'no capacity', threw: 'pass · bot threw',
};

// One leg: botA in seat 1, botB in seat 2. Fixed seat priority: seat 1
// wins every tie (seats swap in leg 2, so it evens out). Bots receive
// only what they may see: the order, capacity/score, orders left, and
// the public history of revealed bids.
export function playLeg(botAIn, botBIn, seed) {
  // A bot may be a factory () => bot: called fresh for THIS leg, so a
  // stateful sandbox bot cannot carry leg 1's order sequence into leg 2.
  const botA = typeof botAIn === 'function' ? botAIn() : botAIn;
  const botB = typeof botBIn === 'function' ? botBIn() : botBIn;
  const orders = ordersFromSeed(seed);
  const seats = [
    { bot: botA, capacity: START_CAPACITY, score: 0, won: 0 },
    { bot: botB, capacity: START_CAPACITY, score: 0, won: 0 },
  ];
  const log = [];
  for (const order of orders) {
    const capBefore = seats.map((s) => s.capacity);
    const rawBids = [];
    const rawKinds = [];
    const status = [];
    const bids = seats.map((seat, i) => {
      const view = {
        order: { size: order.size, ceiling: order.ceiling },
        orderIndex: order.index,
        ordersLeft: ORDERS_PER_DUEL - order.index,
        capacity: seat.capacity,
        opponentCapacity: seats[1 - i].capacity,
        score: seat.score,
        opponentScore: seats[1 - i].score,
        costPerUnit: COST_PER_UNIT,
        // Engine-seeded randomness: deterministic, but the seed itself
        // (and with it future orders) is never shown to a bot. The
        // stream name is historical (Zufall-fix's original stream).
        random: seededRng(`zufall:${seed}:${i}:${order.index}`),
        // Deep copy: a bot must not rewrite revealed history.
        history: log.map((e) => ({ ...e, bids: [...e.bids], rawBids: [...e.rawBids],
          rawKinds: [...e.rawKinds],
          status: [...e.status],
          capacityAfter: [...e.capacityAfter], scoreAfter: [...e.scoreAfter] })),
        seat: i,
      };
      let bid = null;
      let threw = false;
      try { bid = seat.bot.bid(view); } catch { bid = null; threw = true; }
      rawBids[i] = typeof bid === 'number' && Number.isFinite(bid) ? bid : null;
      // rawKinds preserves what rawBids cannot: a bot returning a
      // string/NaN/Promise is 'invalid-type', not a pass, so an
      // exported log re-imports with the same status it was born with.
      rawKinds[i] = threw ? 'threw'
        : bid === null || bid === undefined ? 'pass'
        : typeof bid === 'number' && Number.isFinite(bid) ? 'number' : 'invalid-type';
      status[i] = bidStatus(bid, order, seat.capacity, threw);
      return status[i] === 'valid' ? bid : null;
    });
    let winner = -1;
    if (bids[0] !== null && bids[1] !== null) {
      if (bids[0] < bids[1]) winner = 0;
      else if (bids[1] < bids[0]) winner = 1;
      else winner = 0; // fixed seat priority: seat 1 wins every tie
    } else if (bids[0] !== null) winner = 0;
    else if (bids[1] !== null) winner = 1;

    let profit = 0;
    if (winner >= 0) {
      profit = bids[winner] - COST_PER_UNIT * order.size;
      seats[winner].capacity -= order.size;
      seats[winner].score += profit;
      seats[winner].won += 1;
    }
    log.push({
      index: order.index,
      size: order.size,
      ceiling: order.ceiling,
      bids,
      rawBids,
      rawKinds,
      status,
      winner,
      profit,
      capacityAfter: [seats[0].capacity, seats[1].capacity],
      scoreAfter: [seats[0].score, seats[1].score],
      reason: explainWinner(order, bids, status, winner, capBefore),
    });
  }
  return {
    seed: String(seed),
    bots: [botA.id, botB.id],
    log,
    score: [seats[0].score, seats[1].score],
    won: [seats[0].won, seats[1].won],
    capacityLeft: [seats[0].capacity, seats[1].capacity],
  };
}

const STATUS_WHY = {
  pass: 'passed', 'no-capacity': 'had no capacity left',
  'invalid-low': 'bid at/under cost (invalid)', 'invalid-high': 'bid over the ceiling (invalid)',
  invalid: 'returned a non-integer (invalid)', threw: 'threw an error (counts as pass)',
};

function explainWinner(order, bids, status, winner, capBefore) {
  const cost = COST_PER_UNIT * order.size;
  if (winner < 0) {
    if (order.ceiling <= cost)
      return `Ceiling ${order.ceiling} never beats cost ${cost} — no valid bid exists, order unfilled.`;
    return `Seat 1 ${STATUS_WHY[status[0]]}, seat 2 ${STATUS_WHY[status[1]]} — order unfilled.`;
  }
  const loser = 1 - winner;
  if (bids[loser] === null) {
    return status[loser] === 'no-capacity'
      ? `Seat ${loser + 1} had only ${capBefore[loser]} capacity left for a size-${order.size} order — seat ${winner + 1} took it unopposed.`
      : `Seat ${winner + 1} was the only valid bid (above cost ${cost}, at or under ceiling ${order.ceiling}); seat ${loser + 1} ${STATUS_WHY[status[loser]]}.`;
  }
  if (bids[0] === bids[1])
    return `Equal bids ${bids[0]} — fixed seat priority gave it to seat ${winner + 1}.`;
  return `Seat ${winner + 1} bid ${bids[winner]} vs ${bids[loser]} — lowest valid bid wins, profit ${bids[winner] - cost}.`;
}

// A duel: the same order sequence twice, seats swapped. Totals decide.
export function playDuel(botA, botB, seed) {
  if (seed === null || seed === undefined || String(seed) === '')
    throw new Error('playDuel: seed must be non-empty');
  const idOf = (b) => (typeof b === 'function' ? b().id : b?.id);
  if (!idOf(botA) || !idOf(botB)) throw new Error('playDuel: bots need an id');
  const leg1 = playLeg(botA, botB, seed);
  const leg2 = playLeg(botB, botA, seed);
  const total = [leg1.score[0] + leg2.score[1], leg1.score[1] + leg2.score[0]];
  const winner = total[0] > total[1] ? 0 : total[1] > total[0] ? 1 : -1;
  const duel = { version: 2, seed: String(seed), bots: [leg1.bots[0], leg1.bots[1]], legs: [leg1, leg2], total, winner };
  duel.hash = hashDuelLog(duel);
  return duel;
}

// Key-sorted canonical JSON, so reformatting a log (jq --sort-keys,
// different key order) does not change its fingerprint.
function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(v).sort()
    .map((k) => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
}

// Short stable fingerprint of the whole duel (FNV-1a over canonical
// JSON, hash field excluded). A fingerprint, not a cryptographic proof.
export function hashDuelLog(duel) {
  const { hash, ...rest } = duel;
  const canonical = canonicalJson(rest);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// Round-robin league: every pair, both seat orders already inside a
// duel, over a fixed seed set. 3 points a win, 1 a draw.
export function runLeague(bots, seeds) {
  if (new Set(bots.map((b) => b.id)).size !== bots.length)
    throw new Error('runLeague: bot ids must be unique');
  const table = new Map(
    bots.map((b) => [b.id, { id: b.id, name: b.name, w: 0, d: 0, l: 0, points: 0, scoreFor: 0, duels: 0 }]),
  );
  const results = [];
  for (let i = 0; i < bots.length; i++) {
    for (let j = i + 1; j < bots.length; j++) {
      for (const seed of seeds) {
        const duel = playDuel(bots[i], bots[j], seed);
        results.push(duel);
        const a = table.get(bots[i].id);
        const b = table.get(bots[j].id);
        a.duels++; b.duels++;
        a.scoreFor += duel.total[0];
        b.scoreFor += duel.total[1];
        if (duel.winner === 0) { a.w++; b.l++; a.points += 3; }
        else if (duel.winner === 1) { b.w++; a.l++; b.points += 3; }
        else { a.d++; b.d++; a.points += 1; b.points += 1; }
      }
    }
  }
  const standings = [...table.values()]
    .map((r) => ({ ...r, avgScore: r.duels ? r.scoreFor / r.duels : 0 }))
    .sort((x, y) => y.points - x.points || y.avgScore - x.avgScore || x.name.localeCompare(y.name));
  return { standings, results };
}

// Version comparison: X and Y against the same opponents on the same
// seeds; list every order whose outcome changed between the two runs.
export function compareVersions(botX, botY, opponents, seeds) {
  const rows = [];
  const changed = [];
  for (const opponent of opponents) {
    for (const seed of seeds) {
      const dx = playDuel(botX, opponent, seed);
      const dy = playDuel(botY, opponent, seed);
      rows.push({
        opponent: opponent.id,
        seed: String(seed),
        xTotal: dx.total,
        yTotal: dy.total,
        xResult: dx.winner === 0 ? 'W' : dx.winner === 1 ? 'L' : 'D',
        yResult: dy.winner === 0 ? 'W' : dy.winner === 1 ? 'L' : 'D',
      });
      for (let leg = 0; leg < 2; leg++) {
        for (let k = 0; k < ORDERS_PER_DUEL; k++) {
          const ex = dx.legs[leg].log[k];
          const ey = dy.legs[leg].log[k];
          // In leg 2 the compared bot sits in seat 1.
          const seat = leg === 0 ? 0 : 1;
          if (ex.bids[seat] !== ey.bids[seat] || ex.winner !== ey.winner) {
            const xWon = ex.winner === seat;
            const yWon = ey.winner === seat;
            const xProfit = xWon ? ex.profit : 0;
            const yProfit = yWon ? ey.profit : 0;
            changed.push({
              opponent: opponent.id,
              seed: String(seed),
              leg: leg + 1,
              index: k,
              size: ex.size,
              ceiling: ex.ceiling,
              xBid: ex.bids[seat],
              yBid: ey.bids[seat],
              xWon, yWon, xProfit, yProfit,
              delta: yProfit - xProfit,
              // flip: who takes the order changed; price-only: the
              // compared bot takes it both times at a different
              // price; cascade: it loses both times (delta 0 by
              // construction — the trajectories diverged upstream).
              kind: xWon !== yWon ? 'flip' : xWon ? 'price-only' : 'cascade',
              oppBidX: ex.bids[1 - seat],
              oppBidY: ey.bids[1 - seat],
            });
          }
        }
      }
    }
  }
  const tally = (key) => rows.filter((r) => r[key] === 'W').length;
  // Biggest profit swings first, so the changed-orders table leads
  // with orders that actually moved the score, not mechanical reprices.
  changed.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.index - b.index);
  return {
    rows,
    changed,
    summary: {
      xWins: tally('xResult'),
      yWins: tally('yResult'),
      duels: rows.length,
      xScore: rows.reduce((s, r) => s + r.xTotal[0], 0),
      yScore: rows.reduce((s, r) => s + r.yTotal[0], 0),
    },
  };
}

// Export a duel log as portable JSON (seed, bots, both legs, totals,
// hash). Anyone can re-import it and verify it replays identically.
export function exportDuelLog(duel) {
  return JSON.stringify(duel, null, 1);
}

// Import a duel log JSON and verify it strictly: schema (version,
// non-empty seed, two bot ids, 30 indexed orders per leg), hash, and
// full internal consistency — orders re-derived from the seed, every
// status/winner/profit/capacity/score/reason recomputed from rawBids.
// Note what this proves: the log is internally consistent. It does
// NOT prove the named bots produced those bids — use replayMatches
// (re-run the bots) for that. Throws with a path on malformed input.
export function importDuelLog(json) {
  let duel;
  try { duel = JSON.parse(json); } catch { throw new Error('not JSON'); }
  if (!duel || typeof duel !== 'object' || Array.isArray(duel))
    throw new Error('log: expected an object');
  if (duel.version === 1)
    throw new Error('log: version 1 logs predate rawKinds and cannot be provenance-checked; re-export with the current engine');
  if (duel.version !== 2)
    throw new Error(`log: unsupported version ${duel.version}`);
  const duelKeys = ['version', 'seed', 'bots', 'legs', 'total', 'winner', 'hash'];
  const problems = [];
  for (const k of Object.keys(duel))
    if (!duelKeys.includes(k)) problems.push(`log: unexpected field ${k}`);
  if (typeof duel.seed !== 'string' || duel.seed === '')
    throw new Error('log.seed: expected a non-empty string');
  if (!Array.isArray(duel.bots) || duel.bots.length !== 2 ||
      duel.bots.some((b) => typeof b !== 'string' || b === ''))
    throw new Error('log.bots: expected two bot id strings');
  if (!Array.isArray(duel.legs) || duel.legs.length !== 2)
    throw new Error('log.legs: expected two legs');
  const expectedOrders = ordersFromSeed(duel.seed);
  const legTotals = duel.legs.map((leg, li) => {
    if (!leg || typeof leg !== 'object') throw new Error(`leg ${li + 1}: not an object`);
    for (const k of Object.keys(leg))
      if (!['seed', 'bots', 'log', 'score', 'won', 'capacityLeft'].includes(k))
        problems.push(`leg ${li + 1}: unexpected field ${k}`);
    const seatBots = li === 0 ? duel.bots : [duel.bots[1], duel.bots[0]];
    if (JSON.stringify(leg.bots) !== JSON.stringify(seatBots)) problems.push(`leg ${li + 1}: bots`);
    if (leg.seed !== duel.seed) problems.push(`leg ${li + 1}: seed`);
    if (!Array.isArray(leg.log) || leg.log.length !== ORDERS_PER_DUEL)
      throw new Error(`leg ${li + 1}.log: expected ${ORDERS_PER_DUEL} orders`);
    const cap = [START_CAPACITY, START_CAPACITY];
    const score = [0, 0];
    const won = [0, 0];
    leg.log.forEach((e, k) => {
      const at = `leg ${li + 1} order ${k + 1}`;
      if (!e || typeof e !== 'object') { problems.push(`${at}: malformed`); return; }
      if (e.index !== k) problems.push(`${at}: index`);
      if (e.size !== expectedOrders[k].size || e.ceiling !== expectedOrders[k].ceiling)
        problems.push(`${at}: not the seeded order`);
      const entryKeys = ['index', 'size', 'ceiling', 'bids', 'rawBids', 'rawKinds',
        'status', 'winner', 'profit', 'capacityAfter', 'scoreAfter', 'reason'];
      for (const k of Object.keys(e))
        if (!entryKeys.includes(k)) problems.push(`${at}: unexpected field ${k}`);
      if (!Array.isArray(e.bids) || e.bids.length !== 2 ||
          !Array.isArray(e.rawBids) || e.rawBids.length !== 2 ||
          !Array.isArray(e.status) || e.status.length !== 2) {
        problems.push(`${at}: bids/rawBids/status must be pairs`); return;
      }
      // Strict types: rawBids are finite numbers or null; a string
      // "10" or a JSON 1e999 (Infinity) is not a bid the engine made.
      for (const s of [0, 1]) {
        const raw = e.rawBids[s];
        if (raw !== null && !(typeof raw === 'number' && Number.isFinite(raw)))
          problems.push(`${at}: rawBids seat ${s + 1} not a finite number or null`);
        if (!['valid', 'pass', 'invalid-low', 'invalid-high', 'invalid',
              'no-capacity', 'threw'].includes(e.status[s]))
          problems.push(`${at}: unknown status seat ${s + 1}`);
        if ((!Array.isArray(e.rawKinds) || e.rawKinds.length !== 2 ||
             !['number', 'pass', 'threw', 'invalid-type'].includes(e.rawKinds[s])))
          problems.push(`${at}: rawKinds seat ${s + 1}`);
      }
      const capBefore = [...cap];
      const valid = [0, 1].map((s) => {
        // 'threw' cannot be re-derived from rawBids (null); accept it
        // only where a pass would also be consistent. 'invalid-type'
        // (v2 rawKinds) re-derives to invalid / no-capacity by shape.
        const kind = Array.isArray(e.rawKinds) ? e.rawKinds[s] : null;
        // Strict triple: rawKind, rawBid and status must agree —
        // 'threw'/'pass' with a numeric rawBid (or vice versa) is a
        // forged narrative, not a log this engine could have made.
        if ((kind === 'number') !== (typeof e.rawBids[s] === 'number'))
          problems.push(`${at}: rawKinds/rawBids mismatch seat ${s + 1}`);
        if (kind === 'pass' && !['pass', 'no-capacity'].includes(e.status[s]))
          problems.push(`${at}: rawKinds pass but status ${e.status[s]} seat ${s + 1}`);
        if (kind === 'threw' && e.status[s] !== 'threw')
          problems.push(`${at}: rawKinds threw but status ${e.status[s]} seat ${s + 1}`);
        if (kind === 'invalid-type' && e.status[s] !== 'invalid')
          problems.push(`${at}: rawKinds invalid-type but status ${e.status[s]} seat ${s + 1}`);
        const want = kind === 'threw' && e.rawBids[s] === null
          ? 'threw'
          : kind === 'invalid-type' ? 'invalid'
          : bidStatus(e.rawBids[s], e, capBefore[s]);
        if (want !== e.status[s]) problems.push(`${at}: status seat ${s + 1}`);
        return e.status[s] === 'valid' ? e.rawBids[s] : null;
      });
      if (JSON.stringify(valid) !== JSON.stringify(e.bids)) problems.push(`${at}: bids`);
      let winner = -1;
      if (valid[0] !== null && valid[1] !== null) winner = valid[0] <= valid[1] ? 0 : 1;
      else if (valid[0] !== null) winner = 0;
      else if (valid[1] !== null) winner = 1;
      const profit = winner >= 0 ? valid[winner] - COST_PER_UNIT * e.size : 0;
      if (winner !== e.winner) problems.push(`${at}: winner`);
      if (profit !== e.profit) problems.push(`${at}: profit`);
      if (e.reason !== explainWinner(e, valid, e.status, winner, capBefore))
        problems.push(`${at}: reason`);
      if (winner >= 0) { cap[winner] -= e.size; score[winner] += profit; won[winner]++; }
      if (JSON.stringify(cap) !== JSON.stringify(e.capacityAfter)) problems.push(`${at}: capacity`);
      if (JSON.stringify(score) !== JSON.stringify(e.scoreAfter)) problems.push(`${at}: score`);
    });
    if (JSON.stringify(score) !== JSON.stringify(leg.score)) problems.push(`leg ${li + 1}: score`);
    if (JSON.stringify(won) !== JSON.stringify(leg.won)) problems.push(`leg ${li + 1}: won`);
    if (JSON.stringify(cap) !== JSON.stringify(leg.capacityLeft)) problems.push(`leg ${li + 1}: capacity left`);
    return score;
  });
  const total = [legTotals[0][0] + legTotals[1][1], legTotals[0][1] + legTotals[1][0]];
  if (JSON.stringify(total) !== JSON.stringify(duel.total)) problems.push('duel total');
  const winner = total[0] > total[1] ? 0 : total[1] > total[0] ? 1 : -1;
  if (winner !== duel.winner) problems.push('duel winner');
  const recomputedHash = hashDuelLog(duel);
  return { duel, recomputedHash, hashOk: recomputedHash === duel.hash,
    consistent: problems.length === 0, problems };
}

// Stronger check: re-run the named bots on the seed and compare the
// whole log hash. Catches logs whose bids no current bot would make
// (renamed bots, hand-written bids, bot code changed since export).
export function replayMatches(duel, botA, botB) {
  if (!botA || !botB || botA.id !== duel.bots?.[0] || botB.id !== duel.bots?.[1])
    return { ok: false, reason: 'bots are not the built-in bots named in the log' };
  // The log must first match its own fingerprint — a tampered log
  // carrying the original hash must not pass on the hash alone.
  if (hashDuelLog(duel) !== duel.hash)
    return { ok: false, reason: 'log contents do not match its own hash' };
  const rerun = playDuel(botA, botB, duel.seed);
  // Full canonical deep comparison, not just the 32-bit fingerprint.
  return canonicalJson(rerun) === canonicalJson(duel)
    ? { ok: true, hash: rerun.hash }
    : { ok: false, hash: rerun.hash,
        reason: `re-running ${botA.name} vs ${botB.name} on seed ${duel.seed} gives hash ${rerun.hash}, not ${duel.hash}` };
}
