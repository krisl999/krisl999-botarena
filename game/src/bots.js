// Built-in reference bots — the bot interface: a bot is
// { id, name, blurb, bid(view) } and bid(view) returns an integer bid
// above cost (3 x size), at or under the ceiling, or null to pass.
// view = { order, orderIndex, ordersLeft, capacity, opponentCapacity,
// score, opponentScore, costPerUnit, random, history, seat }.
// history and the opponent's score/capacity are public revealed
// information; the opponent's sealed bid is never shown. Future
// orders are not in the view, but orders are a public function of
// the seed: with a guessable seed a bot could infer it from history
// and precompute them — use a high-entropy seed for serious duels.
// view.random() is engine-seeded, so bots stay deterministic.
// bid() must be stateless: the same instance in both seats would
// break sealing, so the arena labels self-duels by seat.

function validBidOrPass(view, target) {
  const cost = view.costPerUnit * view.order.size;
  const bid = Math.round(target);
  if (view.capacity < view.order.size) return null;
  if (bid <= cost || bid > view.order.ceiling) return null;
  return bid;
}

// Sprint: only small parcels at a flat markup — wins the most
// orders, earns least per order.
export const volumeSprint = {
  id: 'sprint',
  name: 'Sprint',
  blurb: 'Only size-1/2 parcels at a flat cost+3 — volume over margin, 3.0 profit on every order it takes.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    if (view.order.size > 2) return null;
    return validBidOrPass(view, cost + 3);
  },
};

// Marge: fat orders only, bids halfway to the ceiling, spends
// leftover capacity in the final three orders.
export const marginMarge = {
  id: 'marge',
  name: 'Marge',
  blurb: 'Passes unless headroom ≥ 15 (spends leftovers late), bids halfway to the ceiling. Few orders, each pays.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    const headroom = view.order.ceiling - cost;
    if (headroom < 15 && view.ordersLeft > 3) return null;
    if (headroom < 2) return null;
    return validBidOrPass(view, cost + Math.ceil(headroom * 0.5));
  },
};

// Taktik: adapts to remaining capacity, orders left and the score gap.
export const adaptiveTaktik = {
  id: 'taktik',
  name: 'Taktik',
  blurb: 'Share of headroom adapts to capacity pace and score gap; spends leftover capacity late.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    const headroom = view.order.ceiling - cost;
    if (headroom < 4) return null;
    const pace = view.capacity / Math.max(1, view.ordersLeft); // units per order left
    const behind = view.opponentScore - view.score;
    let share = 0.35;
    if (pace > 1.6) share -= 0.15; // plenty of capacity: win more
    if (pace < 0.7) share += 0.15; // scarce: only fat orders
    if (behind > 10) share -= 0.12; // chase
    if (behind < -10 && view.ordersLeft <= 8) share += 0.15; // protect lead
    if (view.ordersLeft <= 3 && view.capacity >= view.order.size) share = 0.05; // spend it
    return validBidOrPass(view, cost + Math.max(1, Math.ceil(headroom * share)));
  },
};

// Zufall-fix: seeded pseudo-random bids, fully replayable.
export const seededZufall = {
  id: 'zufall-fix',
  name: 'Zufall-fix',
  blurb: 'Seeded pseudo-random bids, skips hopeless orders. Same seed, same chaos.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    const headroom = view.order.ceiling - cost;
    if (headroom < 1) return null;
    const rnd = view.random;
    if (rnd() < 0.1) return null;
    if (view.ordersLeft > 5 && headroom < 2 * view.order.size) return null;
    return validBidOrPass(view, cost + 1 + Math.floor(rnd() * headroom * 0.7));
  },
};

// Taktik v2: the "next version" used by the comparison screen.
// Ablation over 900 paired duels: most of v2's gain is simply
// shading bids up (profit x1.5, share ~0.47 -> ~0.65) — it wins
// fewer orders and sells the same capacity for more. Skipping thin
// orders while orders remain adds a smaller further gain.
export const taktikV2 = {
  id: 'taktik-v2',
  name: 'Taktik v2',
  blurb: 'Taktik with bids shaded up x1.5 and thin orders skipped — fewer wins, each sold dearer.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    const headroom = view.order.ceiling - cost;
    if (headroom < 5 && view.ordersLeft > 6) return null;
    const base = adaptiveTaktik.bid(view);
    if (base === null) return null;
    const raised = Math.round(cost + (base - cost) * 1.5);
    return validBidOrPass(view, Math.min(raised, view.order.ceiling)) ?? base;
  },
};


// Mimic: the first bot that reads view.history — it tracks the
// opponent's revealed markup shares and bids at their lower
// quartile plus five points of share. Lowest bid wins, so bidding
// above the opponent's quartile trades win rate for profit per win;
// ablation shows that trade is where its league lead comes from.
export const historyMimic = {
  id: 'mimic',
  name: 'Mimic',
  blurb: "Reads revealed history: bids the opponent's lower-quartile markup share, plus 5 points of share.",
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    const headroom = view.order.ceiling - cost;
    if (headroom < 1) return null;
    if (headroom < 6 && view.ordersLeft > 3) return null;
    const opp = 1 - view.seat;
    const shares = view.history
      .filter((e) => e.bids[opp] !== null)
      .map((e) => (e.bids[opp] - view.costPerUnit * e.size) /
                  (e.ceiling - view.costPerUnit * e.size))
      .sort((a, b) => a - b);
    let share = 0.30;
    if (shares.length)
      share = Math.min(0.55, Math.max(0.05, shares[Math.floor(shares.length * 0.25)] + 0.05));
    const pace = view.capacity / Math.max(1, view.ordersLeft);
    if (pace < 0.7 && view.order.size > 2 && headroom < 12 && view.ordersLeft > 3) return null;
    return validBidOrPass(view, cost + Math.max(1, Math.floor(headroom * share)));
  },
};

// Bayes: a best-response learner. It models the opponent from
// revealed history only — P(pass) conditioned on headroom bucket,
// the empirical distribution of opponent markup shares (smoothed
// with a small prior), and the opponent's average profit — then
// bids the price that maximises expected value:
//   P(win at b) x (profit + denial x opp. profit forgone
//                  - lambda x size)
// where lambda is a capacity shadow price that rises as capacity
// gets scarce relative to orders left. Two exact exploits fall out
// of the model: an opponent who cannot take the order (capacity <
// size) is charged the full ceiling, and an opponent who usually
// passes on this headroom bucket is charged near it. Parameters
// were tuned on league seeds and checked unchanged on separate
// seed set (see Leaderboard). bayesModel is exported so the UI can
// show the model's own numbers next to the bid it chose.
export function bayesModel(view) {
  const cost = view.costPerUnit * view.order.size;
  const headroom = view.order.ceiling - cost;
  const opp = 1 - view.seat;
  const bucket = (h) => (h < 6 ? 0 : h < 12 ? 1 : 2);
  const curB = bucket(headroom);
  const shares = [];
  const oppProfits = [];
  let bElig = 0;
  let bPass = 0;
  for (const e of view.history) {
    const c = view.costPerUnit * e.size;
    const h = e.ceiling - c;
    if (h <= 0) continue;
    if (bucket(h) === curB) { bElig++; if (e.bids[opp] === null) bPass++; }
    if (e.bids[opp] !== null) {
      shares.push((e.bids[opp] - c) / h);
      oppProfits.push(e.bids[opp] - c);
    }
  }
  const PRIOR_N = 3;
  const passRate = (bPass + PRIOR_N * 0.35) / (bElig + PRIOR_N);
  const allShares = [...shares];
  for (let i = 0; i < PRIOR_N; i++) allShares.push(0.05 + 0.6 * (i + 0.5) / PRIOR_N);
  const oppProfitAvg = oppProfits.length
    ? oppProfits.reduce((a, b) => a + b, 0) / oppProfits.length : 5;
  const pace = view.capacity / Math.max(1, view.ordersLeft);
  let lambda = 2 * (0.8 / Math.max(0.2, pace));
  if (view.ordersLeft <= 3) lambda *= 0.2;
  const behind = view.opponentScore - view.score;
  const denial = 0.3 * (1 + 0.3 * Math.max(-1, Math.min(1, behind / 40)));
  const pWinAt = (b) => {
    const share = (b - cost) / headroom;
    let gt = 0;
    let eq = 0;
    for (const s of allShares) {
      if (s > share + 1e-9) gt++;
      else if (Math.abs(s - share) <= 1e-9) eq++;
    }
    return passRate + (1 - passRate) * ((gt + (view.seat === 0 ? eq : 0)) / allShares.length);
  };
  let bestBid = null;
  let bestVal = 0;
  for (let b = cost + 1; b <= view.order.ceiling; b++) {
    const val = pWinAt(b) * ((b - cost) + denial * oppProfitAvg - lambda * view.order.size);
    if (val > bestVal) { bestVal = val; bestBid = b; }
  }
  return { passRate, bucketSeen: bElig, oppBidsSeen: shares.length,
    oppProfitAvg, lambda, denial, pWinAt, bestBid, bestVal };
}

export const bayesBestResponse = {
  id: 'bayes',
  name: 'Bayes',
  blurb: 'Best-response learner: models P(pass) and the opponent bid distribution from revealed history, bids the expected-value maximum.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    if (view.order.ceiling - cost < 1 || view.capacity < view.order.size) return null;
    if (view.opponentCapacity < view.order.size) return view.order.ceiling;
    return bayesModel(view).bestBid;
  },
};

// Bayes v2: self-evolving best response. Same EV skeleton as v1
// (bayesModel), three changes, each ablated over 600 tuning seeds
// and checked on separate seed sets during development:
//  1. Recency: history weighted 0.92^age, and the prior is aged
//     the same way (prior pseudo-observations are the oldest
//     "data", weight 1.5 * 0.92^orderIndex). Naive decay with a
//     fixed prior LOSES margin — the prior silently takes over as
//     effective sample size saturates; aging the prior is what
//     makes forgetting pay, mainly vs non-stationary opponents.
//  2. Forced passes excluded: an opponent pass with capacity <
//     size is not evidence about P(pass) on this headroom bucket.
//  3. Capacity shadow price recalibrated x1.3 and denial 0.3 ->
//     0.2: v1 over-bids for denial and under-prices capacity.
// Deliberately NOT included (measured, rejected): share
// conditioning on headroom bucket / size / opponent pace / phase
// (variance cost > signal at <=29 observations; bucket
// conditioning alone costs ~4.5 margin vs a regime-switching
// opponent) and an explicit changepoint detector (never changed
// a bid that mattered: the pooled share CDF already undercuts a
// low-share regime, and decay handles gradual drift).
// Stateless and deterministic: recomputed from view.history on
// every bid, public information only, no view.random.
export function bayesModelV2(view) {
  const DECAY = 0.92;
  const cost = view.costPerUnit * view.order.size;
  const headroom = view.order.ceiling - cost;
  const opp = 1 - view.seat;
  const bucket = (h) => (h < 6 ? 0 : h < 12 ? 1 : 2);
  const curB = bucket(headroom);
  const shares = []; // {s, w}
  let bEligW = 0;
  let bPassW = 0;
  let profitW = 0;
  let profitWSum = 0;
  let oppCap = 24; // START_CAPACITY, public constant
  let oppBidsSeen = 0;
  for (const e of view.history) {
    const c = view.costPerUnit * e.size;
    const h = e.ceiling - c;
    const oppCapBefore = oppCap;
    oppCap = e.capacityAfter[opp];
    if (h <= 0) continue;
    const w = Math.pow(DECAY, Math.max(0, view.orderIndex - 1 - e.index));
    if (bucket(h) === curB && oppCapBefore >= e.size) {
      bEligW += w;
      if (e.bids[opp] === null) bPassW += w;
    }
    if (e.bids[opp] !== null) {
      oppBidsSeen++;
      shares.push({ s: (e.bids[opp] - c) / h, w });
      profitW += w;
      profitWSum += w * (e.bids[opp] - c);
    }
  }
  const priorW = 1.5 * Math.pow(DECAY, view.orderIndex);
  const passRate = (bPassW + priorW * 0.35) / (bEligW + priorW);
  for (let i = 0; i < 3; i++)
    shares.push({ s: 0.05 + 0.6 * (i + 0.5) / 3, w: priorW / 3 });
  const totW = shares.reduce((a, x) => a + x.w, 0);
  const oppProfitAvg = profitW > 0 ? profitWSum / profitW : 5;
  const pace = view.capacity / Math.max(1, view.ordersLeft);
  let lambda = 2.6 * (0.8 / Math.max(0.2, pace));
  if (view.ordersLeft <= 3) lambda *= 0.2;
  const behind = view.opponentScore - view.score;
  const denial = 0.2 * (1 + 0.3 * Math.max(-1, Math.min(1, behind / 40)));
  const pWinAt = (b) => {
    const share = (b - cost) / headroom;
    let gt = 0;
    let eq = 0;
    for (const x of shares) {
      if (x.s > share + 1e-9) gt += x.w;
      else if (Math.abs(x.s - share) <= 1e-9) eq += x.w;
    }
    return passRate + (1 - passRate) * ((gt + (view.seat === 0 ? eq : 0)) / totW);
  };
  let bestBid = null;
  let bestVal = 0;
  for (let b = cost + 1; b <= view.order.ceiling; b++) {
    const val = pWinAt(b) * ((b - cost) + denial * oppProfitAvg - lambda * view.order.size);
    if (val > bestVal) { bestVal = val; bestBid = b; }
  }
  return { passRate, bucketSeen: bEligW, oppBidsSeen, effN: totW - priorW,
    oppProfitAvg, lambda, denial, pWinAt, bestBid, bestVal };
}

export const bayesV2 = {
  id: 'bayes-v2',
  name: 'Bayes v2',
  blurb: 'Bayes with recency-weighted history (prior aged too), forced passes excluded, capacity priced dearer — adapts when the opponent drifts.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    if (view.order.ceiling - cost < 1 || view.capacity < view.order.size) return null;
    if (view.opponentCapacity < view.order.size) return view.order.ceiling;
    return bayesModelV2(view).bestBid;
  },
};

// Mirage: a level-2 counter to a history-learning opponent (Bayes).
// It simulates the learner's own model of *Mirage* — P(pass) by
// headroom bucket plus the pooled markup-share distribution, equal
// weight on all revealed history — and predicts the learner's bid.
// On fat orders (undercut profit/unit above a capacity-paced bar) it
// bids predicted-1 and harvests; on the rest it passes, which is the
// poison: selective passes inflate the learner's bucket pass-rates
// (and Mirage's revealed harvest bids are high-share samples), so the
// learner keeps bidding near the ceiling and Mirage keeps undercutting
// it, while the learner is left winning only thin conceded orders.
// No dedicated poison phase: experiments show front-loading poison
// lets the learner win fat and strands Mirage's capacity — poison
// only rides on orders not worth taking anyway.
// If the opponent's revealed bids mostly disagree with the learner
// model (>=5 orders seen, >=3 mismatches, >=50% mismatch rate), it is
// not a learner: Mirage just plays the learner itself.
function learnerBid(view, who) {
  const cpu = view.costPerUnit;
  const cost = cpu * view.order.size;
  const head = view.order.ceiling - cost;
  const capWho = who === view.seat ? view.capacity : view.opponentCapacity;
  const capOther = who === view.seat ? view.opponentCapacity : view.capacity;
  if (head < 1 || capWho < view.order.size) return null;
  if (capOther < view.order.size) return view.order.ceiling;
  const other = 1 - who;
  const bucket = (h) => (h < 6 ? 0 : h < 12 ? 1 : 2);
  const curB = bucket(head);
  const shares = [], otherProfits = [];
  let bElig = 0, bPass = 0;
  for (const e of view.history) {
    const c = cpu * e.size, h = e.ceiling - c;
    if (h <= 0) continue;
    if (bucket(h) === curB) { bElig++; if (e.bids[other] === null) bPass++; }
    if (e.bids[other] !== null) {
      shares.push((e.bids[other] - c) / h);
      otherProfits.push(e.bids[other] - c);
    }
  }
  const PRIOR_N = 3;
  const passRate = (bPass + PRIOR_N * 0.35) / (bElig + PRIOR_N);
  const allShares = [...shares];
  for (let i = 0; i < PRIOR_N; i++) allShares.push(0.05 + 0.6 * (i + 0.5) / PRIOR_N);
  const otherAvg = otherProfits.length
    ? otherProfits.reduce((a, b) => a + b, 0) / otherProfits.length : 5;
  const pace = capWho / Math.max(1, view.ordersLeft);
  let lambda = 2 * (0.8 / Math.max(0.2, pace));
  if (view.ordersLeft <= 3) lambda *= 0.2;
  const scoreWho = who === view.seat ? view.score : view.opponentScore;
  const scoreOther = who === view.seat ? view.opponentScore : view.score;
  const denial = 0.3 * (1 + 0.3 * Math.max(-1, Math.min(1, (scoreOther - scoreWho) / 40)));
  let bestBid = null, bestVal = 0;
  for (let b = cost + 1; b <= view.order.ceiling; b++) {
    const share = (b - cost) / head;
    let gt = 0, eq = 0;
    for (const s of allShares) {
      if (s > share + 1e-9) gt++;
      else if (Math.abs(s - share) <= 1e-9) eq++;
    }
    const pWin = passRate + (1 - passRate) * ((gt + (who === 0 ? eq : 0)) / allShares.length);
    const val = pWin * ((b - cost) + denial * otherAvg - lambda * view.order.size);
    if (val > bestVal) { bestVal = val; bestBid = b; }
  }
  return bestBid;
}

function learnerMismatches(view) {
  const opp = 1 - view.seat;
  const totalOrders = view.orderIndex + view.ordersLeft;
  let mismatches = 0;
  for (let k = 0; k < view.history.length; k++) {
    const e = view.history[k];
    let capBefore, scoreBefore;
    if (k === 0) {
      capBefore = [...e.capacityAfter];
      scoreBefore = [...e.scoreAfter];
      if (e.winner >= 0) { capBefore[e.winner] += e.size; scoreBefore[e.winner] -= e.profit; }
    } else {
      capBefore = view.history[k - 1].capacityAfter;
      scoreBefore = view.history[k - 1].scoreAfter;
    }
    const pastView = {
      order: { size: e.size, ceiling: e.ceiling }, orderIndex: k,
      ordersLeft: totalOrders - k,
      capacity: capBefore[view.seat], opponentCapacity: capBefore[opp],
      score: scoreBefore[view.seat], opponentScore: scoreBefore[opp],
      costPerUnit: view.costPerUnit, history: view.history.slice(0, k), seat: view.seat,
    };
    if (learnerBid(pastView, opp) !== e.bids[opp]) mismatches++;
  }
  return mismatches;
}


// UI readout: what Mirage believes about the opponent right now —
// learner-model mismatches so far, the predicted learner bid, and
// whether it is harvesting, poisoning, or playing the learner.
export function mirageModel(view) {
  const seen = view.history.length;
  const mismatches = learnerMismatches(view);
  const isLearner = !(seen >= 5 && mismatches >= 3 && mismatches / seen >= 0.5);
  return { seen, mismatches, isLearner,
    predicted: isLearner ? learnerBid(view, 1 - view.seat) : null };
}

export const miragePoisoner = {
  id: 'mirage',
  name: 'Mirage',
  blurb: 'Level-2 poisoner: selective passes inflate the learner\u2019s pass-rate model, then undercuts its predicted bid by 1.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    const head = view.order.ceiling - cost;
    if (head < 1 || view.capacity < view.order.size) return null;
    if (view.opponentCapacity < view.order.size) return view.order.ceiling;
    const seen = view.history.length;
    const mismatches = learnerMismatches(view);
    if (seen >= 5 && mismatches >= 3 && mismatches / seen >= 0.5)
      return learnerBid(view, view.seat); // not a learner: be the learner
    const pace = view.capacity / Math.max(1, view.ordersLeft);
    let bar = 3.5 * Math.min(1.6, Math.max(0.25, 0.8 / Math.max(0.2, pace)));
    if (view.ordersLeft <= 3) bar *= 0.2;
    const predicted = learnerBid(view, 1 - view.seat);
    if (predicted === null)
      return head / view.order.size >= bar ? view.order.ceiling : null;
    const under = predicted - 1;
    if (under > cost && (under - cost) / view.order.size >= bar) return under;
    return null; // poison pass: feed the bucket pass-rate, concede the thin order
  },
};

// Veritas: level-3. It simulates Mirage simulating Bayes: swap
// seats, run Mirage's own model of the learner, replicate Mirage's
// harvest bar, and so predict Mirage's exact bid — then undercut
// THAT by 1 (predictedBayesBid - 2 on harvest orders). The same
// price beats both lower levels: Bayes bids predicted, Mirage
// bids predicted-1, Veritas bids predicted-2. A capacity-paced
// profit/unit bar stops it buying wins with cheap capacity;
// otherwise it simply plays Bayes v2. Stateless, deterministic,
// public history only. It beats THIS Mirage (and measured
// variants); a randomised level-4 is untested — the arms race
// has no proven endpoint, and the UI says so.
function predictMirage(view) {
  const cost = view.costPerUnit * view.order.size;
  const head = view.order.ceiling - cost;
  if (head < 1 || view.opponentCapacity < view.order.size)
    return { bid: null, mode: 'cannot' };
  if (view.capacity < view.order.size)
    return { bid: view.order.ceiling, mode: 'uncontested' };
  const swapped = { order: view.order, orderIndex: view.orderIndex,
    ordersLeft: view.ordersLeft, capacity: view.opponentCapacity,
    opponentCapacity: view.capacity, score: view.opponentScore,
    opponentScore: view.score, costPerUnit: view.costPerUnit,
    history: view.history, seat: 1 - view.seat, random: view.random };
  const mm = mirageModel(swapped);
  if (!mm.isLearner)
    return { bid: bayesModel(swapped).bestBid, mode: 'learner-fallback', ...mm };
  const pace = view.opponentCapacity / Math.max(1, view.ordersLeft);
  let bar = 3.5 * Math.min(1.6, Math.max(0.25, 0.8 / Math.max(0.2, pace)));
  if (view.ordersLeft <= 3) bar *= 0.2;
  if (mm.predicted === null)
    return { bid: head / view.order.size >= bar ? view.order.ceiling : null,
      mode: 'harvest-ceiling', ...mm, bar };
  const under = mm.predicted - 1;
  if (under > cost && (under - cost) / view.order.size >= bar)
    return { bid: under, mode: 'harvest', ...mm, bar };
  return { bid: null, mode: 'poison-pass', ...mm, bar };
}

// UI readout: Veritas's prediction of the opponent's bid and mode.
export function veritasModel(view) { return predictMirage(view); }

export const veritasLevel3 = {
  id: 'veritas',
  name: 'Veritas',
  blurb: 'Level-3 counter-poisoner: simulates Mirage simulating Bayes; undercuts the poisoner\u2019s predicted bid by 1.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    const head = view.order.ceiling - cost;
    if (head < 1 || view.capacity < view.order.size) return null;
    if (view.opponentCapacity < view.order.size) return view.order.ceiling;
    const pred = predictMirage(view);
    if (pred.bid !== null) {
      const under = pred.bid - 1;
      const pace = view.capacity / Math.max(1, view.ordersLeft);
      let bar = 2.75 * Math.min(1.6, Math.max(0.25, 0.8 / Math.max(0.2, pace)));
      if (view.ordersLeft <= 3) bar *= 0.2;
      if (under > cost && (under - cost) / view.order.size >= bar) return under;
    }
    return bayesV2.bid(view);
  },
};

// BOTS: the level-k arc subset used by tests; ALL_BOTS is the full
// league field (adds Taktik v2). Add new bots to ALL_BOTS.
export const BOTS = [volumeSprint, marginMarge, adaptiveTaktik, seededZufall, historyMimic, bayesBestResponse, bayesV2, miragePoisoner, veritasLevel3];
export const ALL_BOTS = [...BOTS, taktikV2];
export function botById(id) {
  const bot = ALL_BOTS.find((b) => b.id === id);
  if (!bot) throw new Error('unknown bot id: ' + id);
  return bot;
}
