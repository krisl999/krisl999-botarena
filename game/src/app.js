// BotArena UI — arena (live duel), replay, leaderboard, version
// comparison, developer page. Every screen is driven by the same
// deterministic engine (engine.js); URL params (?screen=&seed=&step=)
// deep-link any moment, which is also how the screenshots are taken.
import {
  playDuel, runLeague, compareVersions, exportDuelLog, importDuelLog,
  replayMatches, seededRng, BID_STATUS_LABEL,
  ORDERS_PER_DUEL, START_CAPACITY, COST_PER_UNIT,
} from './engine.js';
import { ALL_BOTS, botById, bayesModel, bayesModelV2, mirageModel, veritasModel } from './bots.js';

// The five screens, each driven by the deterministic engine.
const SCREENS = {
  arena: renderArena, replay: renderReplay, league: renderLeaderboard,
  compare: renderCompare, dev: renderDeveloper,
};

const $ = (sel, el = document) => el.querySelector(sel);
const params = new URLSearchParams(location.search);
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const STYLE = {
  sprint: 'Small-parcel sprinter', marge: 'Fat-order hunter', taktik: 'Adaptive pacer',
  'zufall-fix': 'Seeded chaos', mimic: 'History reader', 'taktik-v2': 'Margin-aware pacer',
  bayes: 'Best-response learner', 'bayes-v2': 'Forgetting learner', mirage: 'Level-2 poisoner',
  veritas: 'Level-3 counter-poisoner',
};

const clampInt = (v, lo, hi, def) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};
const validBotId = (id, def) => (ALL_BOTS.some((b) => b.id === id) ? id : def);
const state = {
  screen: ({ leaderboard: 'league', developer: 'dev' })[params.get('screen')]
    || (['arena','replay','league','compare','dev'].includes(params.get('screen')) ? params.get('screen') : 'arena'),
  botA: validBotId(params.get('a'), 'veritas'),
  botB: validBotId(params.get('b'), 'mirage'),
  seed: params.get('seed') || 'arena-707',
  leg: clampInt(params.get('leg'), 0, 1, 0),
  step: clampInt(params.get('step') ?? 18, 0, ORDERS_PER_DUEL, 18),
  playing: false,
  timer: null,
  replaySeed: params.get('rseed') || 'arena-282',
  replayA: validBotId(params.get('ra'), 'marge'),
  replayB: validBotId(params.get('rb'), 'zufall-fix'),
  replayLeg: clampInt(params.get('rleg'), 0, 1, 0),
  replayStep: clampInt(params.get('rstep') ?? 22, 1, ORDERS_PER_DUEL, 22),
  cmpX: validBotId(params.get('cx'), 'mimic'),
  cmpY: validBotId(params.get('cy'), 'veritas'),
  replayHash: params.get('hash') || '',
  hideResult: params.get('hide') === '1',
  shot: params.get('shot') === '1',
  devLog: null, devSandbox: null, devOut: '', sandboxOut: '', sandboxTable: '',
};
// Presentation mode (?shot=1): same live data, chrome hidden and
// type enlarged so screenshots stay legible at thumbnail size.
if (state.shot) {
  document.body.classList.add('shot');
  const bar = document.createElement('div');
  bar.className = 'shotbar';
  bar.innerHTML = '<b>BotArena</b> · sealed-bid bot duels — lowest valid bid wins, ties seat 1';
  document.querySelector('main').before(bar);
}

// Keep the URL a shareable deep link to the exact moment on screen.
function syncUrl() {
  const q = new URLSearchParams({ screen: state.screen });
  if (state.shot) q.set('shot', '1');
  if (state.screen === 'arena') {
    q.set('a', state.botA); q.set('b', state.botB); q.set('seed', state.seed);
    q.set('leg', state.leg); q.set('step', state.step);
  } else if (state.screen === 'replay') {
    q.set('ra', state.replayA); q.set('rb', state.replayB);
    q.set('rseed', state.replaySeed); q.set('rleg', state.replayLeg);
    q.set('rstep', state.replayStep);
    if (state.replayHash) q.set('hash', state.replayHash);
    if (state.hideResult) q.set('hide', '1');
  } else if (state.screen === 'compare') {
    q.set('cx', state.cmpX); q.set('cy', state.cmpY);
  }
  history.replaceState(null, '', '?' + q.toString());
}
// Self-duels (same bot both seats) get A/B suffixes (seat swaps per leg) so the banner
// and cards never read as one bot beating itself anonymously.
const seatNames = (a, b) => a.id === b.id ? [`${a.name} · A`, `${b.name} · B`] : [a.name, b.name];

// Bayes model readout: reconstruct the exact view Bayes bid from
// (history before this order, capacities/scores before it) and show
// the model's own numbers — estimated P(opponent passes on this
// headroom bucket), P(win) at the chosen bid, capacity shadow price.
function bayesReadout(leg, upto, botsInSeat, names, seat) {
  if (upto < 1) return '';
  const entry = leg.log[upto - 1];
  const prev = upto > 1 ? leg.log[upto - 2] : null;
  const capBefore = prev ? prev.capacityAfter : [START_CAPACITY, START_CAPACITY];
  const scoreBefore = prev ? prev.scoreAfter : [0, 0];
  // Mirror the bot's own branch order: own capacity/headroom first,
  // only then the uncontested-ceiling exploit.
  if (capBefore[seat] >= entry.size && entry.ceiling > COST_PER_UNIT * entry.size
      && capBefore[1 - seat] < entry.size) {
    return `<div class="modelstrip"><b>${escapeHtml(names[seat])} model:</b>
      opponent capacity ${capBefore[1 - seat]} &lt; size ${entry.size} — order is
      uncontested, so the best response is the full ceiling <b>${entry.ceiling}</b>.</div>`;
  }
  const m = (botsInSeat[seat].id === 'bayes-v2' ? bayesModelV2 : bayesModel)({
    order: { size: entry.size, ceiling: entry.ceiling },
    orderIndex: entry.index, ordersLeft: ORDERS_PER_DUEL - entry.index,
    capacity: capBefore[seat], opponentCapacity: capBefore[1 - seat],
    score: scoreBefore[seat], opponentScore: scoreBefore[1 - seat],
    costPerUnit: COST_PER_UNIT, history: leg.log.slice(0, upto - 1), seat,
  });
  const bid = entry.bids[seat];
  return `<div class="modelstrip"><b>${escapeHtml(names[seat])} model</b> (from ${upto - 1} revealed orders):
    P(${escapeHtml(names[1 - seat])} passes here) ≈ <b>${Math.round(m.passRate * 100)}%</b>
    · opponent bids seen ${m.oppBidsSeen} · capacity shadow price λ=${m.lambda.toFixed(1)}/unit
    ${bid !== null ? `· bid <b>${bid}</b> maximises expected value, P(win) ≈ <b>${Math.round(m.pWinAt(bid) * 100)}%</b>, EV ≈ ${m.bestVal.toFixed(1)}` : entry.ceiling <= COST_PER_UNIT * entry.size ? '· no legal bid (ceiling at/under cost) — pass' : capBefore[seat] < entry.size ? '· no capacity for this size — pass' : '· every bid has negative expected value — pass'}</div>`;
}


// Mirage readout: the level-2 bot's belief about its opponent —
// how many revealed bids disagree with the learner model it
// simulates, and the bid it predicted (harvest = predicted - 1).
function mirageReadout(leg, upto, botsInSeat, names, seat) {
  if (upto < 1) return '';
  const entry = leg.log[upto - 1];
  const prev = upto > 1 ? leg.log[upto - 2] : null;
  const capBefore = prev ? prev.capacityAfter : [START_CAPACITY, START_CAPACITY];
  const scoreBefore = prev ? prev.scoreAfter : [0, 0];
  const m = mirageModel({
    order: { size: entry.size, ceiling: entry.ceiling },
    orderIndex: entry.index, ordersLeft: ORDERS_PER_DUEL - entry.index,
    capacity: capBefore[seat], opponentCapacity: capBefore[1 - seat],
    score: scoreBefore[seat], opponentScore: scoreBefore[1 - seat],
    costPerUnit: COST_PER_UNIT, history: leg.log.slice(0, upto - 1), seat,
  });
  const bid = entry.bids[seat];
  if (!m.isLearner)
    return `<div class="modelstrip"><b>${escapeHtml(names[seat])} model:</b>
      ${m.mismatches}/${m.seen} revealed orders disagree with the learner model —
      ${escapeHtml(names[1 - seat])} is no learner, so Mirage plays the learner itself.</div>`;
  return `<div class="modelstrip"><b>${escapeHtml(names[seat])} model:</b>
    opponent matches the learner model (${m.mismatches}/${m.seen} mismatches) ·
    predicted ${botsInSeat[1 - seat].id === 'bayes' ? escapeHtml(names[1 - seat]) : 'learner (Bayes)'} bid <b>${m.predicted ?? 'pass'}</b>
    ${bid !== null && m.predicted !== null && bid === m.predicted - 1
      ? `· harvest: bid <b>${bid}</b> = predicted − 1` : bid !== null ? `· bid <b>${bid}</b>` : entry.ceiling <= COST_PER_UNIT * entry.size ? '· no legal bid (ceiling at/under cost)' : capBefore[seat] < entry.size ? '· no capacity for this size' : '· poison pass: thin order conceded, pass-rate fed'}</div>`;
}
function veritasReadout(leg, upto, botsInSeat, names, seat) {
  if (upto < 1) return '';
  const entry = leg.log[upto - 1];
  const prev = upto > 1 ? leg.log[upto - 2] : null;
  const capBefore = prev ? prev.capacityAfter : [START_CAPACITY, START_CAPACITY];
  const scoreBefore = prev ? prev.scoreAfter : [0, 0];
  const m = veritasModel({
    order: { size: entry.size, ceiling: entry.ceiling },
    orderIndex: entry.index, ordersLeft: ORDERS_PER_DUEL - entry.index,
    capacity: capBefore[seat], opponentCapacity: capBefore[1 - seat],
    score: scoreBefore[seat], opponentScore: scoreBefore[1 - seat],
    costPerUnit: COST_PER_UNIT, history: leg.log.slice(0, upto - 1), seat,
  });
  const bid = entry.bids[seat];
  const vsMirage = botsInSeat[1 - seat].id === 'mirage';
  return `<div class="modelstrip"><b>${escapeHtml(names[seat])} model</b> (simulating
    Mirage simulating Bayes${vsMirage ? '' : '; opponent is not Mirage, so this is the counterfactual'}):
    predicted ${vsMirage ? 'opponent' : 'Mirage'} bid
    <b>${m.bid ?? 'pass'}</b> (${m.mode})${bid !== null && m.bid !== null && bid === m.bid - 1
      ? ` · counter-harvest: bid <b>${bid}</b> = predicted − 1` : bid !== null ? ` · bid <b>${bid}</b>` : ' · pass'}</div>`;
}
function modelReadouts(leg, upto, botsInSeat, names) {
  // Per seat, so mirror matches (Bayes vs Bayes v2) show both models.
  return [0, 1].map((seat) => {
    const id = botsInSeat[seat].id;
    if (id === 'bayes' || id === 'bayes-v2') return bayesReadout(leg, upto, botsInSeat, names, seat);
    if (id === 'mirage') return mirageReadout(leg, upto, botsInSeat, names, seat);
    if (id === 'veritas') return veritasReadout(leg, upto, botsInSeat, names, seat);
    return '';
  }).join('');
}

// Bradley–Terry ratings: maximum-likelihood strengths from all
// league results (draw = half a win each), fitted by MM iteration
// to convergence and anchored at mean 1500 on the Elo scale. Unlike
// sequential Elo updates, the result is order-independent.
function btRatings(results) {
  const ids = ALL_BOTS.map((b) => b.id);
  const wins = new Map(ids.map((id) => [id, 0]));
  const games = new Map(ids.map((id) => [id, new Map(ids.map((j) => [j, 0]))]));
  for (const d of results) {
    const [a, b] = d.bots;
    games.get(a).set(b, games.get(a).get(b) + 1);
    games.get(b).set(a, games.get(b).get(a) + 1);
    if (d.winner === 0) wins.set(a, wins.get(a) + 1);
    else if (d.winner === 1) wins.set(b, wins.get(b) + 1);
    else { wins.set(a, wins.get(a) + 0.5); wins.set(b, wins.get(b) + 0.5); }
  }
  let strength = new Map(ids.map((id) => [id, 1]));
  for (let iter = 0; iter < 500; iter++) {
    const next = new Map();
    for (const id of ids) {
      let denom = 0;
      for (const j of ids) {
        if (j === id) continue;
        denom += games.get(id).get(j) / (strength.get(id) + strength.get(j));
      }
      // Floor guards a zero-win bot (strength 0 would NaN every rating).
      next.set(id, Math.max(wins.get(id), 1e-9) / denom);
    }
    // Geometric-mean normalisation: mean rating stays exactly 1500.
    const geo = Math.exp([...next.values()].reduce((s, v) => s + Math.log(v), 0) / ids.length);
    for (const id of ids) next.set(id, next.get(id) / geo);
    const delta = Math.max(...ids.map((id) => Math.abs(Math.log(next.get(id) / strength.get(id)))));
    strength = next;
    if (delta < 1e-12) break;
  }
  return new Map(ids.map((id) => [id, 1500 + 400 * Math.log10(strength.get(id))]));
}

// The five screens (helpers below; function declarations hoist).

function renderArena() {
  const botA = botById(state.botA);
  const botB = botById(state.botB);
  const duel = playDuel(botA, botB, state.seed);
  const leg = duel.legs[state.leg];
  const pair = seatNames(botA, botB);
  const names = state.leg === 0 ? pair : [pair[1], pair[0]];
  const botsInSeat = state.leg === 0 ? [botA, botB] : [botB, botA];
  const upto = Math.min(state.step, ORDERS_PER_DUEL);
  const last = upto > 0 ? leg.log[upto - 1] : null;
  const score = last ? last.scoreAfter : [0, 0];
  const cap = last ? last.capacityAfter : [START_CAPACITY, START_CAPACITY];
  const won = [0, 1].map((s) => leg.log.slice(0, upto).filter((e) => e.winner === s).length);
  const done = state.leg === 1 && upto >= ORDERS_PER_DUEL;
  const winTag = !last ? 'lowest valid'
    : last.bids[0] !== null && last.bids[0] === last.bids[1] ? 'tie → seat 1 priority'
    : last.bids[1 - last.winner] === null ? 'only valid bid' : 'lowest valid';
  // Cumulative duel total (bot A : bot B) including the leg in progress.
  const cumTotal = state.leg === 0 ? score
    : [duel.legs[0].score[0] + score[1], duel.legs[0].score[1] + score[0]];

  $('#screen-arena').innerHTML = `
  <div class="card">
    <div class="controls">
      <label>Bot A<select id="selA">${botOptions(state.botA)}</select></label>
      <label>Bot B<select id="selB">${botOptions(state.botB)}</select></label>
      <label>Seed<input type="text" id="seedIn" value="${escapeHtml(state.seed)}"></label>
      <button class="btn primary" id="newDuel">New duel</button>
      <button class="btn" id="randSeed" title="High-entropy seed: future orders can't be inferred from history">Random seed</button>
      <span class="seedmeta">leg ${state.leg + 1} of 2${state.leg ? ' · seats swapped' : ''} · total <b>${cumTotal[0]} : ${cumTotal[1]}</b> · hash <b>${duel.hash}</b></span>
    </div>
    <div class="versus">
      ${botSeatCard(botsInSeat[0], 'a', score[0], cap[0], won[0], last ? last.bids[0] : undefined, last && last.winner === 0, winTag, last ? last.status[0] : null, names[0])}
      ${sealedBidOrderCard(last, names, { leg: state.leg, prevScore: upto > 1 ? leg.log[upto - 2].scoreAfter : [0, 0], legObj: leg, upto, botsInSeat })}
      ${botSeatCard(botsInSeat[1], 'b', score[1], cap[1], won[1], last ? last.bids[1] : undefined, last && last.winner === 1, winTag, last ? last.status[1] : null, names[1])}
    </div>
    ${scoreRace(names, score)}
    ${modelReadouts(leg, upto, botsInSeat, names)}
    <div class="transport">
      <button class="btn" id="back" ${state.leg === 0 && upto === 0 ? 'disabled' : ''}>◀ Step back</button>
      <button class="btn primary" id="play">${state.playing ? '❚❚ Pause' : '▶ Play'}</button>
      <button class="btn" id="fwd" ${done ? 'disabled' : ''}>Step ▶</button>
      <button class="btn" id="legBtn">${state.leg === 0 ? 'Go to leg 2 (seats swapped)' : 'Back to leg 1'}</button>
      <span class="sp"></span>
      <span class="meta">order ${upto}/${ORDERS_PER_DUEL}</span>
      <input type="range" id="scrub" min="0" max="${ORDERS_PER_DUEL}" value="${upto}" aria-label="Scrub to order">
    </div>
    <div class="strip">
      <div class="mini"><h4>Momentum — score gap by order</h4>${scoreGapMomentumSvg(leg, upto)}</div>
      <div class="mini"><h4>Order timeline — who took each order</h4>${timelineDots(leg, upto)}
        <div class="meta" style="margin-top:7px"><span class="winA">■ ${escapeHtml(names[0])}</span> ·
        <span class="winB">■ ${escapeHtml(names[1])}</span> · outlined = current</div></div>
    </div>
    ${done ? duelBanner(duel, pair) : ''}
    ${orderByOrderTable(leg, upto, names)}
  </div>`;

  syncUrl();
  const rerender = () => renderArena();
  $('#selA').onchange = (e) => { state.botA = e.target.value; state.step = 0; state.leg = 0; stopPlay(); rerender(); };
  $('#selB').onchange = (e) => { state.botB = e.target.value; state.step = 0; state.leg = 0; stopPlay(); rerender(); };
  $('#newDuel').onclick = () => { state.seed = $('#seedIn').value || 'arena-42'; state.step = 0; state.leg = 0; stopPlay(); rerender(); };
  $('#seedIn').onkeydown = (e) => { if (e.key === 'Enter') $('#newDuel').click(); };
  $('#randSeed').onclick = () => {
    const buf = new Uint8Array(6); crypto.getRandomValues(buf);
    state.seed = 'arena-' + [...buf].map((x) => x.toString(16).padStart(2, '0')).join('');
    state.step = 0; state.leg = 0; stopPlay(); rerender();
  };
  $('#fwd').onclick = () => { advance(1); };
  $('#back').onclick = () => { if (state.step > 0) state.step--; else if (state.leg === 1) { state.leg = 0; state.step = ORDERS_PER_DUEL; } rerender(); };
  $('#scrub').oninput = (e) => { stopPlay(); state.step = Number(e.target.value); rerender(); $('#scrub')?.focus(); };
  document.querySelectorAll('#screen-arena .dots button').forEach((d) => {
    d.onclick = () => { stopPlay(); state.step = Number(d.dataset.step); rerender(); };
  });
  $('#legBtn').onclick = () => { state.leg = 1 - state.leg; state.step = 0; stopPlay(); rerender(); };
  $('#play').onclick = () => {
    if (state.playing) { stopPlay(); rerender(); return; }
    if (state.leg === 1 && state.step >= ORDERS_PER_DUEL) { state.leg = 0; state.step = 0; }
    startPlay();
  };
}

function renderReplay() {
  const botA = botById(state.replayA);
  const botB = botById(state.replayB);
  const duel = playDuel(botA, botB, state.replaySeed);
  const leg = duel.legs[state.replayLeg];
  const pair = seatNames(botA, botB);
  const names = state.replayLeg === 0 ? pair : [pair[1], pair[0]];
  const upto = Math.min(Math.max(state.replayStep, 1), ORDERS_PER_DUEL);
  const cur = leg.log[upto - 1];
  $('#screen-replay').innerHTML = `
  <div class="card">
    <div class="controls">
      <label>Bot A<select id="rSelA">${botOptions(state.replayA)}</select></label>
      <label>Bot B<select id="rSelB">${botOptions(state.replayB)}</select></label>
      <label>Seed<input type="text" id="rSeed" value="${escapeHtml(state.replaySeed)}"></label>
      <button class="btn primary" id="rLoad">Load replay</button>
    </div>
    <div class="seedhero">
      <div><div class="lab">SEED</div><div class="val">${escapeHtml(state.replaySeed)}</div></div>
      <div><div class="lab">DUEL-LOG HASH</div><div class="val hash">${duel.hash}</div></div>
      <div class="note">Same seed + same bots replays this exact duel, order for order.
        ${state.replayHash
          ? (state.replayHash === duel.hash
            ? `✓ URL hash <b>${escapeHtml(state.replayHash)}</b> matches this replay.`
            : `✗ URL hash <b>${escapeHtml(state.replayHash)}</b> does not match — bots or seed changed since it was shared.`)
          : 'Add <code>&amp;hash=…</code> to the URL to pin the expected fingerprint.'}</div>
    </div>
    ${state.hideResult ? '<div class="banner" aria-hidden="true">&nbsp;</div><div class="legline">final result hidden (banner only — table/timeline below still reveal orders up to the scrub point)</div>' : `<div class="meta">FINAL — both legs</div>` + duelBanner(duel, pair)}
    <div class="transport">
      <button class="btn" id="rBack" ${state.replayLeg === 0 && upto === 1 ? 'disabled' : ''}>◀ Prev order</button>
      <button class="btn" id="rFwd" ${state.replayLeg === 1 && upto === ORDERS_PER_DUEL ? 'disabled' : ''}>Next order ▶</button>
      <label class="check"><input type="checkbox" id="hideRes" ${state.hideResult ? 'checked' : ''}> hide result</label>
      <button class="btn" id="rLeg">${state.replayLeg === 0 ? 'Leg 2 (seats swapped)' : 'Leg 1'}</button>
      <span class="sp"></span><span class="meta">leg ${state.replayLeg + 1} · order ${upto}/${ORDERS_PER_DUEL}</span>
      <input type="range" id="rScrub" min="1" max="${ORDERS_PER_DUEL}" value="${upto}" aria-label="Scrub to order">
    </div>
    <div class="whybox">
      <div class="headline">${cur.bids[0] !== null && cur.bids[0] === cur.bids[1]
        ? `<span class="tie">${cur.bids[0]}–${cur.bids[1]} TIE</span> → seat 1 priority`
        : cur.winner < 0 ? 'Nobody takes this order'
        : `${escapeHtml(names[cur.winner])} takes it <span class="tie">+${cur.profit}</span>`}</div>
      <b>NOW · leg ${state.replayLeg + 1} · Order #${cur.index + 1}</b> — size ${cur.size}, ceiling ${cur.ceiling}, cost ${COST_PER_UNIT * cur.size}. Seat 1: ${escapeHtml(names[0])} · seat 2: ${escapeHtml(names[1])}.
      Bids: <span class="winA">${escapeHtml(names[0])} ${cur.bids[0] ?? BID_STATUS_LABEL[cur.status[0]]}</span> vs
      <span class="winB">${escapeHtml(names[1])} ${cur.bids[1] ?? BID_STATUS_LABEL[cur.status[1]]}</span>.<br>
      <span class="meta">Why: ${escapeHtml(cur.reason)} Capacity after: ${escapeHtml(names[0])} ${cur.capacityAfter[0]} · ${escapeHtml(names[1])} ${cur.capacityAfter[1]} · score ${cur.scoreAfter[0]} : ${cur.scoreAfter[1]}</span>
    </div>
    ${modelReadouts(leg, upto, state.replayLeg === 0 ? [botA, botB] : [botB, botA], names)}
    <div class="strip">
      <div class="mini"><h4>Momentum — score gap by order</h4>${scoreGapMomentumSvg(leg, upto)}</div>
      <div class="mini"><h4>Order timeline — who took each order</h4>${timelineDots(leg, upto)}
        <div class="meta" style="margin-top:7px">Scrub or click a dot: every state is recomputed
        from the seed, never stored.</div></div>
    </div>
    <div class="devstrip"><span><b>Verify:</b> export this duel on the <b>Developer</b> tab —
      import re-derives every order, status, winner and score, then re-runs the bots
      and compares hash <b>${duel.hash}</b>.</span></div>
    ${orderByOrderTable(leg, upto, names)}
  </div>`;
  syncUrl();
  $('#rSelA').onchange = (e) => { state.replayA = e.target.value; state.replayHash = ''; renderReplay(); };
  $('#rSelB').onchange = (e) => { state.replayB = e.target.value; state.replayHash = ''; renderReplay(); };
  $('#rLoad').onclick = () => { state.replaySeed = $('#rSeed').value || 'arena-42'; state.replayStep = 1; state.replayLeg = 0; state.replayHash = ''; renderReplay(); };
  $('#rSeed').onkeydown = (e) => { if (e.key === 'Enter') $('#rLoad').click(); };
  $('#hideRes').onchange = (e) => { state.hideResult = e.target.checked; renderReplay(); };
  $('#rBack').onclick = () => {
    if (upto > 1) state.replayStep = upto - 1;
    else if (state.replayLeg === 1) { state.replayLeg = 0; state.replayStep = ORDERS_PER_DUEL; }
    renderReplay();
  };
  $('#rFwd').onclick = () => {
    if (upto < ORDERS_PER_DUEL) state.replayStep = upto + 1;
    else if (state.replayLeg === 0) { state.replayLeg = 1; state.replayStep = 1; }
    renderReplay();
  };
  $('#rScrub').oninput = (e) => { state.replayStep = Number(e.target.value); renderReplay(); $('#rScrub')?.focus(); };
  document.querySelectorAll('#screen-replay .dots button').forEach((d) => {
    d.onclick = () => { state.replayStep = Number(d.dataset.step); renderReplay(); };
  });
  $('#rLeg').onclick = () => { state.replayLeg = 1 - state.replayLeg; renderReplay(); };
}

let leagueCache = null;
function renderLeaderboard() {
  if (leagueCache) { $('#screen-league').innerHTML = leagueCache; syncUrl(); return; }
  // 60 seeds per pairing (2700 duels at 10 bots): a 6-seed table crowns
  // whoever got lucky — at 60 the story below survives reseeding,
  // and the block check in the story proves it on screen.
  const seeds = Array.from({ length: 60 }, (_, i) => 'league-' + (i + 1));
  const { standings, results } = runLeague(ALL_BOTS, seeds);
  const elo = btRatings(results);
  // Separate-seed check: seeds not used for the league table above.
  // (Design iteration saw many seeds; this is a reseeding check,
  // not a pristine held-out claim — the story says so.)
  const holdout = runLeague(ALL_BOTS,
    Array.from({ length: 20 }, (_, i) => 'holdout-' + (i + 1)));
  const maxPts = Math.max(1, ...standings.map((r) => r.points));
  const podium = standings.map((r, i) => `<div class="pod${i === 0 ? ' first' : ''}">
    <div class="rank">${i === 0 ? '★ CHAMPION' : 'RANK ' + (i + 1)}</div>
    <div class="name">${escapeHtml(r.name)}</div>
    <div class="meta">${escapeHtml(STYLE[r.id] || '')}</div>
    <div class="pts">${r.points}<span class="meta"> pts</span></div>
    <div class="meta">${r.w}W · ${r.d}D · ${r.l}L · BT ${Math.round(elo.get(r.id))}</div>
    <div class="bar"><i style="width:${Math.round((r.points / maxPts) * 100)}%"></i></div></div>`).join('');
  // Efficiency stats aggregated live from every league leg. Pass rate
  // counts only orders the bot could legally take (ceiling above
  // cost and capacity in hand) — impossible orders are not passes.
  const eff = new Map(ALL_BOTS.map((b) => [b.id, {
    won: 0, profit: 0, capUsed: 0, legs: 0, passes: 0, eligible: 0,
    oppScore: 0, duels: 0, uncontested: 0,
  }]));
  for (const duel of results) {
    eff.get(duel.bots[0]).oppScore += duel.total[1];
    eff.get(duel.bots[1]).oppScore += duel.total[0];
    eff.get(duel.bots[0]).duels++; eff.get(duel.bots[1]).duels++;
    duel.legs.forEach((leg, li) => {
      const seatIds = li === 0 ? duel.bots : [duel.bots[1], duel.bots[0]];
      const cap = [START_CAPACITY, START_CAPACITY];
      seatIds.forEach((id, seat) => {
        const e = eff.get(id); e.legs++; e.capUsed += START_CAPACITY - leg.capacityLeft[seat];
      });
      for (const en of leg.log) {
        seatIds.forEach((id, seat) => {
          const e = eff.get(id);
          if (en.ceiling > COST_PER_UNIT * en.size && cap[seat] >= en.size) {
            e.eligible++; if (en.bids[seat] === null) e.passes++;
          }
          if (en.winner === seat) {
            e.won++; e.profit += en.profit;
            if (en.bids[1 - seat] === null) e.uncontested += en.profit;
          }
        });
        if (en.winner >= 0) cap[en.winner] -= en.size;
      }
    });
  }
  const ppo = (e) => e.profit / Math.max(1, e.won);
  const rows = standings.map((r, i) => { const e = eff.get(r.id);
    return `<tr${i === 0 ? ' class="cur"' : ''}>
    <td>${i + 1}. <b>${escapeHtml(r.name)}</b></td><td>${r.w}</td><td>${r.d}</td><td>${r.l}</td>
    <td><b>${r.points}</b></td><td>${Math.round(elo.get(r.id))}</td><td>${r.avgScore.toFixed(1)}</td>
    <td>${(e.oppScore / e.duels).toFixed(1)}</td><td>${e.won}</td>
    <td>${ppo(e).toFixed(1)}</td><td>${(e.profit / Math.max(1, e.capUsed)).toFixed(2)}</td><td>${Math.round((e.uncontested / Math.max(1, e.profit)) * 100)}%</td>
    <td>${Math.round((e.passes / Math.max(1, e.eligible)) * 100)}%</td></tr>`; }).join('');
  const winRate = (a, b) => {
    const ds = results.filter((d) => d.bots.includes(a.id) && d.bots.includes(b.id));
    const wins = ds.filter((d) => (d.bots[0] === a.id) === (d.winner === 0) && d.winner >= 0).length;
    return { wins, n: ds.length, rate: wins / Math.max(1, ds.length) };
  };
  const matrix = ALL_BOTS.map((a) => {
    const cells = ALL_BOTS.map((b) => {
      if (a.id === b.id) return '<td>—</td>';
      const { wins, n } = winRate(a, b);
      const losses = n - wins - results.filter((d) =>
        d.bots.includes(a.id) && d.bots.includes(b.id) && d.winner < 0).length;
      const cls = wins > losses ? 'heat-w' : wins < losses ? 'heat-l' : '';
      return `<td class="${cls}">${wins}/${n}</td>`;
    }).join('');
    return `<tr><td><b>${escapeHtml(a.name)}</b></td>${cells}</tr>`;
  }).join('');
  // Non-transitive cycle, found from the matrix itself: a beats b,
  // b beats c, c beats a (each >55% of 60 duels).
  let cycle = null;
  outer: for (const a of ALL_BOTS) for (const b of ALL_BOTS) for (const c of ALL_BOTS) {
    if (a === b || b === c || a === c) continue;
    if (winRate(a, b).rate > 0.55 && winRate(b, c).rate > 0.55 && winRate(c, a).rate > 0.55) {
      cycle = [a, b, c]; break outer;
    }
  }
  const champ = standings[0];
  const ce = eff.get(champ.id);
  const byWon = [...eff.entries()].sort((a, b) => b[1].won - a[1].won)[0];
  const nameOf = (id) => ALL_BOTS.find((b) => b.id === id).name;
  // Robustness: champion of each independent 10-seed block.
  let blocksWon = 0;
  for (let blk = 0; blk < 6; blk++) {
    const pts = new Map(ALL_BOTS.map((b) => [b.id, 0]));
    for (const d of results) {
      const n = Number(d.seed.split('-')[1]);
      if (n <= blk * 10 || n > blk * 10 + 10) continue;
      if (d.winner >= 0) pts.set(d.bots[d.winner], pts.get(d.bots[d.winner]) + 3);
      else d.bots.forEach((id) => pts.set(id, pts.get(id) + 1));
    }
    if ([...pts.entries()].sort((x, y) => y[1] - x[1])[0][0] === champ.id) blocksWon++;
  }
  // Seed-cluster bootstrap: resample whole seeds (all pairings on a
  // seed move together), 2000 draws, deterministic PRNG.
  const perSeed = new Map();
  for (const d of results) {
    if (!perSeed.has(d.seed)) perSeed.set(d.seed, new Map(ALL_BOTS.map((b) => [b.id, 0])));
    const m = perSeed.get(d.seed);
    if (d.winner >= 0) m.set(d.bots[d.winner], m.get(d.bots[d.winner]) + 3);
    else d.bots.forEach((id) => m.set(id, m.get(id) + 1));
  }
  const seedBlocks = [...perSeed.values()];
  // Champion wins/duels per seed, for a cluster-bootstrap win-rate CI
  // (duels sharing a seed are not independent, so no iid Wilson here).
  const champPerSeed = seeds.map((seed) => {
    const ds = results.filter((d) => d.seed === seed && d.bots.includes(champ.id));
    return { w: ds.filter((d) => d.bots[d.winner] === champ.id).length, n: ds.length };
  });
  const rnd = seededRng('bootstrap:league');
  let bootChamp = 0; const bootMargins = []; const bootRates = [];
  for (let i = 0; i < 2000; i++) {
    const pts = new Map(ALL_BOTS.map((b) => [b.id, 0]));
    let cw = 0; let cn = 0;
    for (let j = 0; j < seedBlocks.length; j++) {
      const k = Math.floor(rnd() * seedBlocks.length);
      for (const [id, v] of seedBlocks[k]) pts.set(id, pts.get(id) + v);
      cw += champPerSeed[k].w; cn += champPerSeed[k].n;
    }
    const sorted = [...pts.values()].sort((x, y) => y - x);
    if (pts.get(champ.id) === sorted[0]) bootChamp++;
    bootMargins.push(pts.get(champ.id) - Math.max(...[...pts].filter(([k]) => k !== champ.id).map(([, v]) => v)));
    bootRates.push(cw / cn);
  }
  bootMargins.sort((x, y) => x - y);
  bootRates.sort((x, y) => x - y);
  const pctile = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))];
  const boot = { champ: bootChamp, lo: pctile(bootMargins, 0.025), hi: pctile(bootMargins, 0.975),
    rateLo: pctile(bootRates, 0.025), rateHi: pctile(bootRates, 0.975) };
  const holdChamp = holdout.standings.find((r) => r.id === champ.id);
  const holdRunner = holdout.standings.find((r) => r.id !== champ.id);
  $('#screen-league').innerHTML = `
  <div class="card">
    <h2 class="screen-title">Leaderboard — ${results.length} duels, 60 seeds a pairing</h2>
    <p class="story"><b>${escapeHtml(champ.name)}</b>, the level-3 counter-poisoner, simulates
    Mirage simulating Bayes, predicts the poisoner's exact bid and, when the
    harvest bar clears, undercuts it by 1 — Bayes bid minus 2. ${champ.points}/${champ.duels * 3} points
    (${champ.w}W · ${champ.d}D · ${champ.l}L, win rate ${Math.round((champ.w / champ.duels) * 1000) / 10}%,
    seed-cluster bootstrap 95% CI ${(boot.rateLo * 100).toFixed(1)}–${(boot.rateHi * 100).toFixed(1)}%),
    Bradley–Terry rating ${Math.round(elo.get(champ.id))}
    vs ${Math.round(elo.get(standings[1].id))} for ${escapeHtml(standings[1].name)}.
    Seed-bootstrap ×2000: champion in ${boot.champ}/2000, margin 95% CI ${boot.lo}–${boot.hi} pts.
    It wins ${blocksWon} of 6 disjoint 10-seed blocks and
    ${holdout.standings[0].id === champ.id ? `tops a <b>separate-seed league</b> on 20 other seeds (${holdChamp.points}/${holdChamp.duels * 3} pts, ${holdChamp.w}W · ${holdChamp.d}D · ${holdChamp.l}L, +${holdChamp.points - holdRunner.points} over ${escapeHtml(holdRunner.name)})` : `places ${holdout.standings.findIndex((r) => r.id === champ.id) + 1} in the separate-seed league`}.
    CIs are conditional on these fixed bots and opponents; design/tuning and champion selection are not included, and the separate-seed league is a reseeding check, not a pristine holdout (design iteration saw many seeds).
    It averages ${champ.avgScore.toFixed(1)} a duel while holding opponents to
    ${(ce.oppScore / ce.duels).toFixed(1)}; <b>${escapeHtml(nameOf(byWon[0]))}</b> took the most
    orders (${byWon[1].won}). The arms race has no proven endpoint: Veritas beats this
    Mirage and measured variants, a randomised level-4 is untested.</p>
    <p class="meta">Round-robin · ${seeds.length} seeds per pairing (league-1…league-60) · both seat orders in every duel · 3 pts win / 1 pt draw · replayed live just now</p>
    <div class="podium">${podium}</div>
    <div class="scroll shot-hide"><table><thead><tr><th>Bot</th><th>W</th><th>D</th><th>L</th><th>Points</th><th>BT rating</th><th>Avg / duel</th><th>Opp avg</th><th>Orders won</th><th>Profit / order</th><th>Profit / capacity used</th><th>Profit from no-bid %</th><th>Pass % (eligible)*</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
    <p class="meta shot-hide">*Pass % counts only orders the bot could legally take (ceiling above cost, capacity in hand). Profit from no-bid %: share of profit from orders where the opponent made no valid bid (passed or out of capacity). BT ratings compress matchup exploits (BT implies ~${Math.round(100 / (1 + Math.pow(10, -(elo.get(champ.id) - elo.get(standings[1].id)) / 400)))}% for the champion vs the runner-up; the matrix below is the exact record).</p>
    ${cycle ? `<div class="cycle"><span class="meta">Among the chasing pack, a rock-paper-scissors cycle (% of 60 duels):</span>
      <span class="chip">${escapeHtml(cycle[0].name)}</span><span class="arr">beats ${Math.round(winRate(cycle[0], cycle[1]).rate * 100)}% →</span>
      <span class="chip">${escapeHtml(cycle[1].name)}</span><span class="arr">beats ${Math.round(winRate(cycle[1], cycle[2]).rate * 100)}% →</span>
      <span class="chip">${escapeHtml(cycle[2].name)}</span><span class="arr">beats ${Math.round(winRate(cycle[2], cycle[0]).rate * 100)}% →</span>
      <span class="chip">${escapeHtml(cycle[0].name)}</span></div>` : ''}
  </div>
  <div class="card shot-hide"><h3 style="margin-top:0">Head to head — duels won of ${seeds.length}</h3>
    <table><thead><tr><th></th>${ALL_BOTS.map((b) => `<th>${escapeHtml(b.name)}</th>`).join('')}</tr></thead><tbody>${matrix}</tbody></table>
    <p class="meta">Read across: row bot's duel wins against the column bot over ${seeds.length} seeded duels.</p>
  </div>`;
  leagueCache = $('#screen-league').innerHTML;
  syncUrl();
}

function renderCompare() {
  const x = botById(state.cmpX);
  const y = botById(state.cmpY);
  // Every other built-in bot as opponent — including the league
  // champion; excluding the strongest opponent would flatter Y.
  const opponents = ALL_BOTS.filter((b) => b.id !== x.id && b.id !== y.id);
  const seeds = Array.from({ length: 10 }, (_, i) => 'cmp-' + (i + 1));
  const cmp = compareVersions(x, y, opponents, seeds);
  const maxScore = Math.max(cmp.summary.xScore, cmp.summary.yScore, 1);
  const gain = cmp.summary.yScore - cmp.summary.xScore;
  // Margin gain nets out the opponents' score change too, and a
  // seed-cluster bootstrap (10 seed clusters) puts a CI on the gain
  // instead of pretending 80 correlated duels are independent.
  const oppGain = cmp.rows.reduce((sum, r) => sum + r.yTotal[1] - r.xTotal[1], 0);
  const marginGain = gain - oppGain;
  const perSeedGain = seeds.map((seed) => cmp.rows.filter((r) => r.seed === seed)
    .reduce((sum, r) => sum + r.yTotal[0] - r.xTotal[0], 0));
  const cmpRnd = seededRng('bootstrap:compare:' + x.id + '>' + y.id);
  const bootGains = [];
  for (let i = 0; i < 20000; i++) {
    let t = 0;
    for (let j = 0; j < perSeedGain.length; j++)
      t += perSeedGain[Math.floor(cmpRnd() * perSeedGain.length)];
    bootGains.push(t);
  }
  bootGains.sort((a, b) => a - b);
  const gainLo = bootGains[Math.floor(0.025 * bootGains.length)];
  const gainHi = bootGains[Math.floor(0.975 * bootGains.length)];
  const flips = cmp.changed.filter((c) => c.kind === 'flip').length;
  const priceOnly = cmp.changed.filter((c) => c.kind === 'price-only').length;
  const cascade = cmp.changed.filter((c) => c.kind === 'cascade').length;
  // Accounting decomposition (descriptive, not causal): every
  // changed order's profit delta split by kind; net parts sum
  // exactly to the total gain, gross flows shown alongside.
  const deltaBy = (kind) => cmp.changed.filter((c) => c.kind === kind)
    .reduce((sum, c) => sum + c.delta, 0);
  const grossBy = (kind) => cmp.changed.filter((c) => c.kind === kind)
    .reduce((g, c) => (c.delta >= 0 ? g.pos += c.delta : g.neg += c.delta, g), { pos: 0, neg: 0 });
  const flipGross = grossBy('flip');
  const priceGross = grossBy('price-only');
  const flipDelta = deltaBy('flip');
  const priceDelta = deltaBy('price-only');
  const attrTotal = Math.max(1, Math.abs(flipDelta) + Math.abs(priceDelta));
  const perOpp = opponents.map((o) => {
    const rows = cmp.rows.filter((r) => r.opponent === o.id);
    return { o, xw: rows.filter((r) => r.xResult === 'W').length,
      yw: rows.filter((r) => r.yResult === 'W').length,
      delta: rows.reduce((sum, r) => sum + r.yTotal[0] - r.xTotal[0], 0), n: rows.length };
  });
  const rows = cmp.rows.map((r) => {
    const d = r.yTotal[0] - r.xTotal[0];
    return `<tr><td>${escapeHtml(botById(r.opponent).name)}</td><td>${escapeHtml(r.seed)}</td>
    <td>${r.xTotal[0]} : ${r.xTotal[1]} (${r.xResult})</td><td>${r.yTotal[0]} : ${r.yTotal[1]} (${r.yResult})</td>
    <td><div class="delta"><span class="${d >= 0 ? 'winA' : 'winB'}">${d >= 0 ? '+' : ''}${d}</span>
    <div class="bar"><i style="width:${Math.min(100, Math.abs(d))}%"></i></div></div></td></tr>`;
  }).join('');
  const changed = cmp.changed.slice(0, 10).map((c) => `<tr>
    <td>${escapeHtml(botById(c.opponent).name)}</td>
    <td>${escapeHtml(c.seed)} leg ${c.leg} #${c.index + 1}</td><td>${c.size} / ${c.ceiling}</td>
    <td>${c.xBid ?? 'pass'}${c.xWon ? ' ✓' : ''}</td><td>${c.yBid ?? 'pass'}${c.yWon ? ' ✓' : ''}</td>
    <td class="${c.delta >= 0 ? 'winA' : 'winB'}">${c.delta >= 0 ? '+' : ''}${c.delta}</td>
    <td><span class="pill">${c.kind}</span></td></tr>`).join('');
  const sameBot = x.id === y.id;
  $('#screen-compare').innerHTML = `
  <div class="card">
    <h2 class="screen-title">Version comparison: ${escapeHtml(x.name)} → ${escapeHtml(y.name)}</h2>
    <div class="controls" style="margin:4px 0 8px">
      <label>Version X<select id="cmpX">${botOptions(state.cmpX)}</select></label>
      <label>Version Y<select id="cmpY">${botOptions(state.cmpY)}</select></label>
      <span class="meta">same ${opponents.length} opponents · same ${seeds.length} seeds · both seat orders</span>
    </div>
    ${sameBot ? `<p class="story">X and Y are the same bot — pick two different versions to compare.
    Identical bots on identical seeds change exactly 0 orders, which is the determinism check working.</p>` : `
    <p class="story">${state.cmpX === 'mimic' && state.cmpY === 'veritas'
      ? `Four levels of thinking: <b>Mimic</b> reads history, <b>Bayes</b> prices the opponent,
    <b>Mirage</b> poisons the learner's model, <b>Veritas</b> simulates the poisoner and
    undercuts its predicted bid by 1. Accounting decomposition (net):
    <b>${priceDelta >= 0 ? '+' : ''}${priceDelta}</b> repricing,
    <b>${flipDelta >= 0 ? '+' : ''}${flipDelta}</b> flips.`
      : state.cmpX === 'mimic' && state.cmpY === 'mirage'
      ? `Three levels of thinking: <b>Mimic</b> reads history, <b>Bayes</b> prices the opponent,
    <b>Mirage</b> poisons the learner's model — selective passes inflate its pass-rate
    estimates, then Mirage bids its predicted price minus 1 on fat orders.
    Accounting decomposition (net): <b>${priceDelta >= 0 ? '+' : ''}${priceDelta}</b> repricing, <b>${flipDelta >= 0 ? '+' : ''}${flipDelta}</b> flips.`
      : state.cmpX === 'mimic' && state.cmpY === 'bayes'
      ? `Reading history is not enough: <b>Mimic</b> bids one quartile rule against everyone,
    <b>Bayes</b> prices every order against a learned opponent model — P(pass) by headroom,
    the bid-share distribution, a capacity shadow price. The accounting decomposition below splits the gain:
    <b>${priceDelta >= 0 ? '+' : ''}${priceDelta}</b> from repricing orders it would have taken anyway,
    <b>${flipDelta >= 0 ? '+' : ''}${flipDelta}</b> from flipping who takes the order.`
      : state.cmpX === 'taktik' && state.cmpY === 'taktik-v2'
      ? `Ablation says the gain is mostly <b>shading bids up</b>, not capacity pacing:
    v2 wins fewer orders and sells nearly the same capacity for more. It even
    <b>loses more duels to Marge</b> while scoring more against her — losing richer.`
      : `<b>${escapeHtml(x.name)}</b> vs <b>${escapeHtml(y.name)}</b> on identical tasks:`}
    Result: <b>${gain >= 0 ? '+' : ''}${gain} total score</b> for ${escapeHtml(y.name)},
    ${cmp.summary.xWins} → ${cmp.summary.yWins} duel wins of ${cmp.summary.duels};
    of ${cmp.changed.length} orders changed for the compared bot (opponent-only reprices excluded), ${flips} flip who takes the order,
    ${priceOnly} are price-only reprices (taken both times, different price) and
    ${cascade} are cascade divergences (lost both times, Δ profit 0).
    Gross flows: flips +${flipGross.pos}/${flipGross.neg}, repricing
    +${priceGross.pos}/${priceGross.neg} — net parts sum to the gain;
    descriptive on cmp-1…cmp-10, not a causal claim. Net of the
    opponents' own score change, the margin gain is
    <b>${marginGain >= 0 ? '+' : ''}${marginGain}</b>; seed-cluster
    bootstrap 95% CI for the gain: ≈${(gainLo/1000).toFixed(1)}k…${(gainHi/1000).toFixed(1)}k (10 seed clusters, so endpoints are approximate).</p>`}
    <div class="versus">
      <div class="seat a"><div class="who"><div class="avatar">${escapeHtml(x.name[0])}</div>
        <div><div class="style">Version X</div><h3>${escapeHtml(x.name)}</h3></div></div>
        <div class="blurb">${escapeHtml(x.blurb)}</div>
        <div class="scoreline"><div class="big">${cmp.summary.xScore}</div>
        <div class="meta">total score<br>${cmp.summary.xWins} of ${cmp.summary.duels} duels won</div></div>
        <div class="bar"><i style="width:${Math.round((cmp.summary.xScore / maxScore) * 100)}%"></i></div></div>
      <div class="mid"><div class="kicker">SAME SEEDS · SAME OPPONENTS</div>
        <div class="gainbig${gain < 0 ? ' neg' : ''}">${gain >= 0 ? '+' : ''}${gain}</div>
        <div class="why">total score (${cmp.summary.xScore} → ${cmp.summary.yScore})<br>
        duel wins ${cmp.summary.xWins} → ${cmp.summary.yWins} of ${cmp.summary.duels} ·
        ${flips} order flips</div>
        <div class="attrbar" title="Accounting decomposition: net parts sum to the total gain">
          <i class="flipseg" style="width:${Math.round(Math.abs(flipDelta) / attrTotal * 100)}%"></i>
          <i class="priceseg" style="width:${Math.round(Math.abs(priceDelta) / attrTotal * 100)}%"></i></div>
        <div class="why">decomposition of own score, not margin (net): flips ${flipDelta >= 0 ? '+' : ''}${flipDelta}${flipDelta * priceDelta >= 0 ? ` (${Math.round(Math.abs(flipDelta) / attrTotal * 100)}%)` : ''} · repricing ${priceDelta >= 0 ? '+' : ''}${priceDelta}${flipDelta * priceDelta >= 0 ? ` (${Math.round(Math.abs(priceDelta) / attrTotal * 100)}%)` : ''} = ${gain >= 0 ? '+' : ''}${gain}</div>
        <div class="verdict">${state.cmpX === 'mimic' && state.cmpY === 'veritas'
          ? 'one idea: <span class="plus">simulate the poisoner, undercut the harvest</span>'
          : state.cmpX === 'mimic' && state.cmpY === 'mirage'
          ? 'one idea: <span class="plus">poison the model, harvest the price</span>'
          : state.cmpX === 'mimic' && state.cmpY === 'bayes'
          ? 'one idea: <span class="plus">price the opponent, not the order</span>'
          : state.cmpX === 'taktik' && state.cmpY === 'taktik-v2'
          ? 'one idea: <span class="plus">sell capacity dearer</span>'
          : `Δ score <span class="plus">${gain >= 0 ? '+' : ''}${gain}</span>`}</div></div>
      <div class="seat y${gain > 0 ? ' winner' : ''}"><div class="who"><div class="avatar">${escapeHtml(y.name[0])}</div>
        <div><div class="style">Version Y${gain > 0 ? ' ★' : ''}</div><h3>${escapeHtml(y.name)}</h3></div></div>
        <div class="blurb">${escapeHtml(y.blurb)}</div>
        <div class="scoreline"><div class="big">${cmp.summary.yScore}</div>
        <div class="meta">total score<br>${cmp.summary.yWins} of ${cmp.summary.duels} duels won</div></div>
        <div class="bar"><i style="width:${Math.round((cmp.summary.yScore / maxScore) * 100)}%"></i></div></div>
    </div>
    <table><thead><tr><th>Opponent</th><th>X wins</th><th>Y wins</th><th>Δ Y score</th></tr></thead>
    <tbody>${perOpp.map(({ o, xw, yw, delta, n }) => `<tr><td><b>${escapeHtml(o.name)}</b></td>
      <td>${xw}/${n}</td><td>${yw}/${n}</td>
      <td class="${delta >= 0 ? 'plus' : 'winB'}">${delta >= 0 ? '+' : ''}${delta}</td></tr>`).join('')}</tbody></table>
    <h3 class="shot-hide" style="margin:10px 0 4px">Biggest changed orders by profit swing (top ${Math.min(10, cmp.changed.length)} of ${cmp.changed.length})</h3>
    ${cmp.changed.length ? `<table class="shot-hide"><thead><tr><th>Opponent</th><th>Where</th><th>Size / ceiling</th><th>X bid</th><th>Y bid</th><th>Δ profit</th><th>Kind</th></tr></thead>
    <tbody>${changed}</tbody></table>`
      : '<p class="meta">No changed orders — the two versions bid identically on every order.</p>'}
    <div class="devstrip"><span><b>Developer:</b> a bot is one object —
      <code>{ id, name, blurb, bid(view) }</code> in <code>game/src/bots.js</code>;
      add it to <code>ALL_BOTS</code> and it joins arena, replay and league.</span>
      <span>Log export / import + hash verify on the <b>Developer</b> tab.</span></div>
    <h3 class="shot-hide" style="margin:10px 0 4px">Every duel, X vs Y</h3>
    <table class="shot-hide"><thead><tr><th>Opponent</th><th>Seed</th><th>${escapeHtml(x.name)} (X)</th><th>${escapeHtml(y.name)} (Y)</th><th>Δ Y score</th></tr></thead>
    <tbody>${rows}</tbody></table>
  </div>`;
  syncUrl();
  $('#cmpX').onchange = (e) => { state.cmpX = e.target.value; renderCompare(); };
  $('#cmpY').onchange = (e) => { state.cmpY = e.target.value; renderCompare(); };
}

function renderDeveloper() {
  syncUrl();
  const duel = playDuel(botById(state.replayA), botById(state.replayB), state.replaySeed);
  $('#screen-dev').innerHTML = `
  <div class="grid2">
    <div class="card">
      <h2 class="screen-title">Bot interface</h2>
      <p>A bot is a plain JavaScript object with a <code>bid(view)</code> function.
      It sees the order, its own capacity and score, the opponent's capacity and
      score, orders left and the public history of revealed bids — never the
      opponent's sealed bid. Return an integer bid above cost (3 × size) and at
      or under the ceiling, or <code>null</code> to pass. Invalid bids are
      treated as passes by the engine.</p>
      <pre>export const myBot = {
  id: 'my-bot',
  name: 'My Bot',
  blurb: 'What it does, in one line.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    if (view.capacity &lt; view.order.size) return null;
    const headroom = view.order.ceiling - cost;
    if (headroom &lt; 4) return null;          // too thin
    return cost + Math.ceil(headroom * 0.4); // shade the ceiling
  },
};</pre>
      <p class="meta">Add it to <code>game/src/bots.js</code> and to the <code>ALL_BOTS</code> list;
      it appears in the arena, replay and league automatically. Keep
      <code>bid()</code> stateless and deterministic — use the engine-seeded
      <code>view.random()</code> for randomness, like Zufall-fix does.
      <code>ordersLeft</code> includes the current order; <code>history</code>
      entries are the revealed log rows (bids, status, winner, profit);
      <code>seat</code> is 0 or 1 and flips in leg 2. Future orders are not
      in the view, but they are a public function of the seed — with a
      guessable seed a bot could infer it from history, so use the
      arena's Random seed button for serious duels. The engine
      (<code>game/src/engine.js</code>) is pure: <code>playDuel</code>,
      <code>runLeague</code>, <code>compareVersions</code>,
      <code>exportDuelLog</code> / <code>importDuelLog</code>.</p>
      <h3>Built-in bots</h3>
      ${ALL_BOTS.map((b) => `<p><span class="pill">${escapeHtml(b.id)}</span> <b>${escapeHtml(b.name)}</b> — ${escapeHtml(b.blurb)}</p>`).join('')}
    </div>
    <div class="card">
      <h2 class="screen-title">Duel log JSON</h2>
      <p class="meta">Current replay duel: ${escapeHtml(botById(state.replayA).name)} vs ${escapeHtml(botById(state.replayB).name)},
      seed <b>${escapeHtml(state.replaySeed)}</b>, log hash <b>${duel.hash}</b> (set bots/seed on the Replay tab).
      Export it, or paste a log to import and verify its hash.</p>
      <textarea id="logBox" spellcheck="false">${escapeHtml(state.devLog ?? exportDuelLog(duel))}</textarea>
      <div class="transport">
        <button class="btn" id="dlLog">Download JSON</button>
        <button class="btn" id="verifyLog">Import &amp; verify hash</button>
        <button class="btn" id="loadReplay">Open verified log in Replay</button>
        <span class="meta" id="verifyOut">${escapeHtml(state.devOut)}</span>
      </div>
      <p class="meta">Verification is two layers: (1) internal consistency —
      orders re-derived from the seed, every status, winner, profit,
      capacity, score and reason recomputed from the raw bids;
      (2) provenance — the named built-in bots are re-run on the seed and
      the whole-log hash must match, so renamed bots or hand-written bids
      fail even with a fixed-up hash. FNV-1a is a fingerprint, not a
      cryptographic proof.</p>
    </div>
  </div>
  <div class="card">
    <h2 class="screen-title">Bot sandbox — write one, test it against the field</h2>
    <p class="meta">Paste a bot object (same interface as above; a bare object,
    <code>export const myBot = {…}</code> and trailing semicolons are accepted).
    It runs in this page against all ${ALL_BOTS.length} built-in bots, 10 seeds per
    pairing, re-created fresh for every leg (instance state cannot carry leg 1 into leg 2, but global state persists). <b>Only paste code you trust</b> —
    it executes with this page's privileges, like any script you run yourself.
    Beat Veritas on these fixed sandbox-1…10 seeds and you have a candidate strategy — check it on fresh seeds before believing it.</p>
    <textarea id="sandboxCode" spellcheck="false" style="min-height:150px">({
  id: 'my-bot',
  name: 'My Bot',
  blurb: 'Shades the ceiling, skips thin orders.',
  bid(view) {
    const cost = view.costPerUnit * view.order.size;
    const headroom = view.order.ceiling - cost;
    if (view.capacity < view.order.size || headroom < 4) return null;
    if (view.opponentCapacity < view.order.size) return view.order.ceiling;
    return cost + Math.ceil(headroom * 0.4);
  },
})</textarea>
    <div class="transport">
      <button class="btn primary" id="sandboxRun">Run against the field</button>
      <span class="meta" id="sandboxOut"></span>
    </div>
    <div id="sandboxTable"></div>
  </div>`;
  if (state.devSandbox !== null) $('#sandboxCode').value = state.devSandbox;
  if (state.sandboxOut) $('#sandboxOut').textContent = state.sandboxOut;
  if (state.sandboxTable) $('#sandboxTable').innerHTML = state.sandboxTable;
  $('#sandboxCode').oninput = (e) => { state.devSandbox = e.target.value; };
  const verify = () => {
    const { duel: parsed, hashOk, consistent, problems, recomputedHash } =
      importDuelLog($('#logBox').value);
    const a = ALL_BOTS.find((b) => b.id === parsed.bots[0]);
    const b = ALL_BOTS.find((b) => b.id === parsed.bots[1]);
    const replay = a && b ? replayMatches(parsed, a, b)
      : { ok: false, reason: 'log names bots that are not built in here — consistency only' };
    return { parsed, hashOk, consistent, problems, recomputedHash, replay };
  };
  $('#logBox').oninput = (e) => { state.devLog = e.target.value; state.devOut = ''; $('#verifyOut').textContent = ''; };
  $('#dlLog').onclick = () => {
    let name = `botarena-${state.replaySeed}-${duel.hash}.json`;
    try {
      const parsed = JSON.parse($('#logBox').value);
      if (typeof parsed.seed === 'string' && typeof parsed.hash === 'string')
        name = `botarena-${parsed.seed.replace(/[^\w-]+/g, '_')}-${parsed.hash}.json`;
    } catch { /* download as-is under the arena name */ }
    const blob = new Blob([$('#logBox').value], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#verifyLog').onclick = () => {
    try {
      const { parsed, hashOk, consistent, problems, recomputedHash, replay } = verify();
      state.devOut = $('#verifyOut').textContent = hashOk && consistent && replay.ok
        ? `✓ consistent and provenance-checked: re-running the named bots reproduces hash ${recomputedHash}.`
        : `✗ ${!hashOk ? `hash mismatch (log ${parsed.hash}, recomputed ${recomputedHash}); ` : ''}` +
          `${consistent ? '' : `inconsistent: ${problems.slice(0, 3).join(', ')}; `}` +
          `${replay.ok ? '' : replay.reason}.`;
    } catch (err) {
      $('#verifyOut').textContent = '✗ ' + err.message;
    }
  };
  $('#loadReplay').onclick = () => {
    try {
      const { parsed, hashOk, consistent, replay } = verify();
      if (!hashOk || !consistent || !replay.ok) {
        $('#verifyOut').textContent = '✗ verify first — this log does not check out.';
        return;
      }
      state.replayA = parsed.bots[0]; state.replayB = parsed.bots[1];
      state.replaySeed = parsed.seed; state.replayLeg = 0; state.replayStep = 1;
      state.replayHash = parsed.hash;
      show('replay');
    } catch (err) {
      $('#verifyOut').textContent = '✗ ' + err.message;
    }
  };
  $('#sandboxRun').onclick = () => {
    const out = $('#sandboxOut');
    const table = $('#sandboxTable');
    try {
      // The user's own code, in their own page (warned above).
      // Accept bare object, export/default forms, trailing semicolons.
      const src = $('#sandboxCode').value.trim()
        .replace(/^export\s+default\s+/, '')
        .replace(/^export\s+(const|let|var)\s+\w+\s*=\s*/, '')
        .replace(/;\s*$/, '');
      const makeBot = () => {
        const bot = new Function('return (' + src + ')')();
        if (!bot || typeof bot.bid !== 'function') throw new Error('expected an object with bid(view)');
        bot.id = String(bot.id || 'my-bot');
        bot.name = String(bot.name || 'My Bot');
        if (ALL_BOTS.some((b) => b.id === bot.id)) bot.id = bot.id + '-custom';
        return bot;
      };
      const bot = makeBot();
      const seeds = Array.from({ length: 10 }, (_, i) => 'sandbox-' + (i + 1));
      // Only the custom bot's pairings (not built-in vs built-in),
      // and a FRESH instance per leg via factory: leg 1's order
      // sequence cannot be memorised via instance state (global state persists — paste only trusted code) into leg 2.
      const statusCount = {};
      const rowsSb = ALL_BOTS.map((opp) => {
        let w = 0, d = 0, l = 0, scoreFor = 0, scoreAgainst = 0;
        for (const seed of seeds) {
          const duel = playDuel(makeBot, opp, seed);
          scoreFor += duel.total[0]; scoreAgainst += duel.total[1];
          if (duel.winner === 0) w++; else if (duel.winner === 1) l++; else d++;
          for (const leg of duel.legs) for (const e of leg.log) {
            const seat = leg.bots[0] === bot.id ? 0 : 1;
            statusCount[e.status[seat]] = (statusCount[e.status[seat]] || 0) + 1;
          }
        }
        return { opp, w, d, l, points: w * 3 + d, scoreFor, scoreAgainst, duels: seeds.length };
      });
      const me = rowsSb.reduce((a, r) => ({ w: a.w + r.w, d: a.d + r.d, l: a.l + r.l,
        points: a.points + r.points, scoreFor: a.scoreFor + r.scoreFor, duels: a.duels + r.duels }),
        { w: 0, d: 0, l: 0, points: 0, scoreFor: 0, duels: 0 });
      const diag = Object.entries(statusCount).filter(([k]) => k !== 'valid')
        .map(([k, v]) => `${k} ×${v}`).join(' · ');
      out.textContent = `${bot.name} vs the field: ${me.points}/${me.duels * 3} pts, ` +
        `${me.w}W · ${me.d}D · ${me.l}L, avg ${(me.scoreFor / me.duels).toFixed(1)} a duel` +
        (diag ? ` · non-valid bids: ${diag}` : ' · every bid valid or a clean pass') + '.';
      table.innerHTML = `<table><thead><tr><th>Opponent</th><th>W</th><th>D</th><th>L</th><th>Points</th><th>Avg score</th><th>Opp avg</th></tr></thead>
        <tbody>${rowsSb.map((r) => `<tr><td><b>${escapeHtml(r.opp.name)}</b></td>
          <td>${r.w}</td><td>${r.d}</td><td>${r.l}</td><td><b>${r.points}</b></td>
          <td>${(r.scoreFor / r.duels).toFixed(1)}</td><td>${(r.scoreAgainst / r.duels).toFixed(1)}</td></tr>`).join('')}</tbody></table>`;
      state.sandboxOut = out.textContent; state.sandboxTable = table.innerHTML;
    } catch (err) {
      out.textContent = '✗ ' + err.message;
      table.innerHTML = '';
    }
  };
}

function show(screen) {
  state.screen = screen;
  stopPlay();
  document.querySelectorAll('#tabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.screen === screen);
    b.setAttribute('aria-selected', b.dataset.screen === screen ? 'true' : 'false');
  });
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === 'screen-' + screen));
  SCREENS[screen]();
}
document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => show(b.dataset.screen); });
// Keyboard: space play/pause, arrows step (arena + replay), 1-5 switch screens.
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
  const screens = Object.keys(SCREENS);
  if (e.key >= '1' && e.key <= '5') { show(screens[Number(e.key) - 1]); return; }
  if (state.screen === 'arena') {
    if (e.key === ' ' && !e.repeat) { e.preventDefault(); $('#play')?.click(); }
    if (e.key === 'ArrowRight') $('#fwd')?.click();
    if (e.key === 'ArrowLeft') $('#back')?.click();
  } else if (state.screen === 'replay') {
    if (e.key === 'ArrowRight') $('#rFwd')?.click();
    if (e.key === 'ArrowLeft') $('#rBack')?.click();
  }
});
show(SCREENS[state.screen] ? state.screen : 'arena');

// ---------- shared components ----------

function botOptions(selected, bots = ALL_BOTS) {
  return bots.map((b) => `<option value="${b.id}"${b.id === selected ? ' selected' : ''}>${escapeHtml(b.name)}</option>`).join('');
}

function capacityPips(capacity) {
  return `<div class="pips">${Array.from({ length: START_CAPACITY },
    (_, i) => `<i class="${i < capacity ? 'on' : ''}"></i>`).join('')}</div>`;
}

// One seat of the duel: identity, score, the sealed bid just revealed,
// and remaining capacity as 24 pips.

function botSeatCard(bot, cls, score, capacity, won, bid, isWinner, winTag = 'lowest valid', status = null, displayName = null) {
  return `<div class="seat ${cls}${isWinner ? ' winner' : ''}">
    <div class="who"><div class="avatar">${escapeHtml(bot.name[0])}</div>
      <div><div class="style">${escapeHtml(STYLE[bot.id] || 'Bot')}</div><h3>${escapeHtml(displayName || bot.name)}</h3></div></div>
    <div class="blurb">${escapeHtml(bot.blurb)}</div>
    <div class="scoreline"><div class="big">${score}</div>
      <div class="meta">points<br>${won} orders won</div>
      <div class="crown">${isWinner ? '★ WINS THIS ORDER' : ''}</div></div>
    <div class="bidbox"><span class="lab">REVEALED BID</span>
      ${bid === undefined
        ? '<span class="bid pass">sealed</span>'
        : bid === null
          ? `<span class="bid pass">${escapeHtml(BID_STATUS_LABEL[status] || 'pass')}</span>`
          : `<span class="bid">${bid}</span>`}
      ${isWinner ? `<span class="won-tag">${winTag}</span>`
        : bid !== null && bid !== undefined ? '<span class="won-tag ghost">valid</span>' : ''}</div>
    ${capacityPips(capacity)}
    <div class="meta">capacity <b>${capacity}</b> / ${START_CAPACITY} units left</div>
  </div>`;
}

// Centre card: the order itself — parcels, ceiling gauge with both bid
// markers, and the verdict in plain words.

function sealedBidOrderCard(entry, names, upto) {
  if (!entry) {
    return `<div class="mid"><div class="kicker">SEALED BIDS</div>
      <div class="order">Order #1 of ${ORDERS_PER_DUEL}</div>
      <div class="why">Press play or step to reveal the first sealed bids.</div></div>`;
  }
  const cost = COST_PER_UNIT * entry.size;
  const pct = (v) => Math.max(0, Math.min(100, (v / Math.max(entry.ceiling, 1)) * 100));
  const parcels = `<i>▦</i><span class="parcels-x">×${entry.size}</span>`;
  const prev = upto.prevScore || [0, 0];
  const leadBefore = Math.sign(prev[0] - prev[1]);
  const leadAfter = Math.sign(entry.scoreAfter[0] - entry.scoreAfter[1]);
  const flip = leadBefore !== 0 && leadAfter !== 0 && leadBefore !== leadAfter
    ? `<div><span class="flip">⚡ LEAD FLIP ${prev[0]}:${prev[1]} → ${entry.scoreAfter[0]}:${entry.scoreAfter[1]}</span></div>` : '';
  // Level-k chain, drawn not just narrated: when Mirage meets Veritas,
  // show Bayes' would-be bid -> Mirage harvest -> Veritas counter.
  let chain = '';
  const ids = (upto.botsInSeat || []).map((b) => b.id);
  if (ids.includes('mirage') && ids.includes('veritas') && entry.bids[0] !== null && entry.bids[1] !== null) {
    const mi = ids.indexOf('mirage'); const vi = ids.indexOf('veritas');
    const prevE = upto.upto > 1 ? upto.legObj.log[upto.upto - 2] : null;
    const capB = prevE ? prevE.capacityAfter : [START_CAPACITY, START_CAPACITY];
    const scoreB = prevE ? prevE.scoreAfter : [0, 0];
    const mm = mirageModel({ order: { size: entry.size, ceiling: entry.ceiling },
      orderIndex: entry.index, ordersLeft: ORDERS_PER_DUEL - entry.index,
      capacity: capB[mi], opponentCapacity: capB[vi], score: scoreB[mi],
      opponentScore: scoreB[vi], costPerUnit: COST_PER_UNIT,
      history: upto.legObj.log.slice(0, upto.upto - 1), seat: mi });
    if (mm.predicted !== null && entry.bids[mi] === mm.predicted - 1 && entry.bids[vi] === entry.bids[mi] - 1)
      chain = `<div class="chain"><span class="ghost">Bayes ${mm.predicted}</span> → Mirage ${entry.bids[mi]} → <span class="plus">Veritas ${entry.bids[vi]}</span></div>`;
  }
  const verdict = entry.winner < 0
    ? 'Nobody takes it — order unfilled'
    : `<span class="${entry.winner === 0 ? 'a' : 'b'}">${escapeHtml(names[entry.winner])}</span> takes it
       <span class="plus">+${entry.profit} profit</span>`;
  return `<div class="mid">
    <div class="kicker">ORDER ${entry.index + 1} / ${ORDERS_PER_DUEL} · LEG ${upto.leg + 1} OF 2</div>
    <div class="order">Size ${entry.size} · ceiling ${entry.ceiling}</div>
    <div class="parcels">${parcels}</div>
    <div class="gauge"><div class="costzone" style="width:${pct(cost)}%"></div>
      <div class="mark" style="left:${pct(cost)}%" title="cost"></div>
      ${entry.bids[0] !== null ? `<div class="mark a" style="left:${pct(entry.bids[0])}%" title="${escapeHtml(names[0])} bid ${entry.bids[0]}"><span${pct(entry.bids[0]) > 82 ? ' class="edge"' : ''}>${escapeHtml(names[0])} ${entry.bids[0]}</span></div>` : ''}
      ${entry.bids[1] !== null ? `<div class="mark b" style="left:${pct(entry.bids[1])}%" title="${escapeHtml(names[1])} bid ${entry.bids[1]}"><span${pct(entry.bids[1]) > 82 ? ' class="edge"' : ''}>${escapeHtml(names[1])} ${entry.bids[1]}</span></div>` : ''}
    </div>
    <div class="gauge-lab"><span>▮ cost ${cost} — bids must beat it</span><span>ceiling ${entry.ceiling} ▮</span></div>
    ${chain}${flip}<div class="verdict">${verdict}</div>
    <div class="why">${escapeHtml(entry.reason)}</div>
  </div>`;
}

function scoreRace(names, score) {
  const total = score[0] + score[1];
  const w = total === 0 ? 50 : Math.round((score[0] / total) * 100);
  return `<div class="race">
    <div class="ra" style="width:${w}%">${escapeHtml(names[0])} ${score[0]}</div>
    <div class="rb">${score[1]} ${escapeHtml(names[1])}</div></div>`;
}

// Score-gap momentum across the leg so far, as a tiny inline SVG.

function scoreGapMomentumSvg(leg, upto) {
  const pts = leg.log.slice(0, upto).map((e, i) => [i, e.scoreAfter[0] - e.scoreAfter[1]]);
  if (pts.length < 2) return '<div class="meta">Momentum appears after the first orders.</div>';
  const max = Math.max(10, ...pts.map((p) => Math.abs(p[1])));
  const W = 520, H = 50, midY = H / 2;
  const xy = pts.map(([i, g]) => `${(i / (ORDERS_PER_DUEL - 1)) * W},${midY - (g / max) * (midY - 6)}`).join(' ');
  const last = pts[pts.length - 1][1];
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Score gap over time">
    <line x1="0" y1="${midY}" x2="${W}" y2="${midY}" stroke="#26354d" stroke-dasharray="4 4"/>
    <polyline points="${xy}" fill="none" stroke="#ffc21c" stroke-width="3" stroke-linejoin="round"/>
    <text x="${W - 4}" y="${H - 4}" fill="#9fb0c6" font-size="11" font-weight="700" text-anchor="end">above line: seat 1 ahead</text>
    <text x="${W - 4}" y="14" fill="#f2f6fc" font-size="13" font-weight="800" text-anchor="end">gap ${last >= 0 ? '+' : ''}${last}</text>
  </svg>`;
}

function timelineDots(leg, upto) {
  return `<div class="dots">${leg.log.map((e) => {
    const cls = e.index >= upto ? 'todo' : e.winner === 0 ? 'a' : e.winner === 1 ? 'b' : '';
    return `<button type="button" data-step="${e.index + 1}" class="${cls}${e.index === upto - 1 ? ' cur' : ''}"
      aria-label="Go to order ${e.index + 1}">${e.index + 1}</button>`;
  }).join('')}</div>`;
}

function orderByOrderTable(leg, upto, names) {
  const rows = leg.log.map((e) => {
    const shown = e.index < upto;
    const cur = e.index === upto - 1;
    if (!shown) return `<tr class="dim"><td>#${e.index + 1}</td><td colspan="7">sealed — order not revealed yet</td></tr>`;
    const win = e.winner === 0 ? `<span class="winA">${escapeHtml(names[0])}</span>`
      : e.winner === 1 ? `<span class="winB">${escapeHtml(names[1])}</span>` : '—';
    return `<tr${cur ? ' class="cur"' : ''}><td>#${e.index + 1}</td><td>${e.size}</td><td>${e.ceiling}</td>
      <td>${e.bids[0] ?? BID_STATUS_LABEL[e.status[0]]}</td><td>${e.bids[1] ?? BID_STATUS_LABEL[e.status[1]]}</td><td>${win}</td>
      <td>${e.profit ? '+' + e.profit : '0'}</td><td>${e.scoreAfter[0]} : ${e.scoreAfter[1]}</td></tr>`;
  }).join('');
  return `<table><thead><tr><th>Order</th><th>Size</th><th>Ceiling</th>
    <th>${escapeHtml(names[0])} bid</th><th>${escapeHtml(names[1])} bid</th><th>Winner</th><th>Profit</th><th>Score</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function duelBanner(duel, names) {
  const legs = `<div class="legline">leg 1 ${duel.legs[0].score[0]} : ${duel.legs[0].score[1]} ·
    leg 2 (seats swapped) ${duel.legs[1].score[1]} : ${duel.legs[1].score[0]} ·
    total ${duel.total[0]} : ${duel.total[1]}</div>`;
  if (duel.winner < 0) return `<div class="banner">Draw over both legs</div>${legs}`;
  const cls = duel.winner === 0 ? 'a' : 'b';
  return `<div class="banner">★ <span class="${cls}">${escapeHtml(names[duel.winner])}</span> wins the duel ${duel.total[0]} : ${duel.total[1]}</div>${legs}`;
}

function advance(n) {
  state.step += n;
  if (state.step > ORDERS_PER_DUEL) {
    // Straight into leg 2 order 1 — no blank sealed tick between legs.
    if (state.leg === 0) { state.leg = 1; state.step = 1; }
    else { state.step = ORDERS_PER_DUEL; stopPlay(); }
  }
  renderArena();
}

function startPlay() {
  state.playing = true;
  state.timer = setInterval(() => advance(1), 650);
  renderArena();
}

function stopPlay() {
  state.playing = false;
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
}
