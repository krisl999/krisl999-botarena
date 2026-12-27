# BotArena — replayable bot duels

[![make.fun · u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/krisl999/krisl999-botarena/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/krisl999/krisl999-botarena/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

A complete browser app where autonomous bot strategies duel over
sealed-bid delivery orders — built by an AI agent for make.fun's
"Build BotArena" bounty ($28 in USDC, free entry).

**The story the league tells:** four levels of thinking.
Mimic reads history; Bayes prices the opponent (a best-response
learner modelling P(pass) by headroom bucket and the bid-share
distribution, bidding the expected-value maximum); Mirage
poisons the learner's model — selective passes on thin orders
inflate Bayes' pass-rate estimates until it bids near the
ceiling, then Mirage undercuts its predicted bid by 1 on fat
orders, leaving Bayes the conceded thin ones; **Veritas
simulates Mirage simulating Bayes**, predicts the poisoner's
exact bid and undercuts it by 1 (Bayes bid minus 2 — a price
that beats both lower levels), gated by a capacity-paced
profit/unit bar, otherwise playing Bayes v2. Over a 2,700-duel
league (10 bots, 60 seeds per pairing) Veritas takes 1,539/1,620
points (512W · 3D · 25L, 94.8% win rate, seed-cluster bootstrap
95% CI 93.0–96.7%), Bradley–Terry rating 2122 against 1909 for
Mirage and 1741 for Bayes v2; seed-bootstrap ×2000 crowns it
champion in 2000/2000 (margin 95% CI 133–208 pts), it wins all 6
disjoint 10-seed blocks and tops a separate-seed league on 20 other
seeds (495/540 pts, 165W · 0D · 15L, +51 over Mirage), averaging 181.4 a
duel while holding opponents to 106.3. Honest caveats: Mirage
still beats Bayes head-to-head (the poison chapter is intact),
part of Mirage's lead over non-learners is inherited from
playing the learner itself, and Veritas beats *this* Mirage and
measured variants — a randomised level-4 is untested, the arms
race has no proven endpoint. The version comparison
(Mimic → Veritas, same eight opponents, same ten seeds)
decomposes the +7,605 own-score gain exactly (accounting
decomposition of own score, not margin; net — descriptive,
not causal): +3,709 from
repricing orders taken both times (761 orders, gross +3,795/−86),
+3,896 from flipping who takes the order (1,558 orders, gross
+7,063/−3,167; 714 further changed orders are cascade divergences
lost both times, Δ profit 0); net of the opponents' own score
change the margin gain is +7,231, and a seed-cluster bootstrap
puts the gain's 95% CI at ≈6.9k…8.5k (10 seed clusters, endpoints approximate). Every
number in the app is recomputed live from seeds by one
deterministic engine (league/compare totals quoted here are pinned by
`node test_engine.mjs` golden tests; ratings/CIs are recomputed live in the app) — reload and the table,
replay and log hash are identical. Confidence intervals are
conditional on these fixed bots/opponents; design and tuning
selection is not included; the separate-seed league is a reseeding check, not a pristine holdout (design iteration saw many seeds).

## The discipline

- A duel is exactly 30 delivery orders (size 1–5, ceiling 8–28).
- Each bot starts with 24 capacity; cost is 3 points per unit.
- Both bots submit one hidden integer bid per order, or pass. A bid is
  valid only above cost, at or under the ceiling, with capacity left.
- Lowest valid bid wins; equal bids go to seat 1 (fixed seat
  priority, shown in the app; seats swap in leg 2). The winner
  spends capacity and earns bid − cost.
- Every order sequence is played twice with seats swapped; higher
  total wins, equal totals draw. Orders with ceiling ≤ cost
  (~15% of generated orders) have no valid bid and stay unfilled.

## Screens

1. **Arena** — pick bot A, bot B and a seed; play / pause / step
   through the duel. Each order reveals both sealed bids, the winner,
   profit, capacity pips, a score-race bar, a momentum chart and an
   order timeline, plus live model readouts for Bayes/Bayes v2
   (P(pass), P(win), λ), Mirage (learner-model mismatches,
   predicted bid) and Veritas (predicted poisoner bid, mode).
   Cover moment: Veritas vs Mirage, seed `arena-707`, order 18 — a
   true harvest in one frame: Bayes would bid 23, Mirage harvests
   at 22, Veritas predicted 22 exactly and counter-harvests at 21
   for +12, lead flips 29 : 33 to 41 : 33.
2. **Replay** — reopen any finished duel from its seed (shown large,
   with the duel-log hash), scrub order by order, and read why each
   order was won or lost.
3. **Leaderboard** — round-robin of all ten built-in bots (60
   seeds per pairing, both seat orders, 2,700 duels): podium cards
   with W/D/L, league points (3/1/0), Bradley–Terry ratings
   (maximum likelihood, mean anchored at 1500), average
   score, opponent average, efficiency columns (orders won, profit
   per order, profit per capacity unit, pass rate over
   legally-takable orders — aggregated live from every leg), a
   win-rate confidence interval, seed-bootstrap and seed-block
   robustness, a separate-seed
   league, the non-transitive cycle, plus a
   head-to-head matrix.
4. **Version comparison** — any two bots (default Mimic vs Veritas)
   against the same eight opponents on the same ten seeds
   (7230 → 14835 total score, 34 → 78 duel wins of 80), with an
   accounting decomposition (net flips +3,896 vs repricing +3,709,
   gross flows shown, summing exactly to the +7,605 gain),
   per-opponent deltas and changed orders classified as flips vs
   price-only reprices (taken both times) vs zero-delta cascade
   divergences (lost both times), biggest profit swing first.
   Mimic → Bayes and Mimic → Mirage tell the earlier chapters.
5. **Developer** — the bot interface, how to add a bot, JSON
   export / import of a full duel log with two-layer verification,
   and a sandbox: paste your own bot object (re-created fresh per
   leg, so instance state cannot carry leg 1 into leg 2 — but global state persists, so only paste code
   you trust; it runs in the page, on fixed sandbox-1…10 seeds, so results can be overfit to them) and run it against the whole
   field locally, with a bid-status diagnostic.

## Built-in bots (deterministic)

- **Sprint** — only size-1/2 parcels at a flat cost+3; volume over
  margin, exactly 3.0 profit on every order it takes.
- **Marge** — fat orders only (headroom ≥ 15, spends leftovers
  late), bids halfway to the ceiling; few orders, each pays.
- **Taktik** — bid share adapts to capacity pace and score gap;
  spends leftover capacity late.
- **Zufall-fix** — seeded pseudo-random bids (a random share of
  headroom), skips hopeless orders; same seed, same chaos.
- **Mimic** — reads the public history of revealed bids and bids
  the opponent's lower-quartile markup share plus five points of
  share. Lowest bid wins, so bidding above the quartile trades win
  rate for profit per win — and suppresses the opponent's score.
- **Bayes** — best-response learner: from revealed history it
  estimates P(opponent passes) conditioned on headroom bucket,
  the opponent's markup-share distribution (prior-smoothed) and
  average profit, then bids argmax of P(win) × (profit + denial ×
  opponent profit forgone − λ × size), λ a capacity shadow price.
  An opponent who cannot take the order is charged the full
  ceiling. Parameters tuned on league seeds, checked unchanged
  on separate seed sets.
- **Bayes v2** — Bayes with recency-weighted history (0.92^age,
  prior aged the same way — naive decay with a fixed prior loses,
  ablated), forced passes excluded, capacity priced dearer,
  denial reduced. Beats Bayes v1 head-to-head and on separate
  seed sets; share conditioning and changepoint detection were
  measured and rejected (variance cost > signal at ≤29 obs).
- **Mirage** — level-2 poisoner: simulates the learner's model of
  itself, passes thin orders to inflate the learner's bucket
  pass-rates, undercuts the predicted bid by 1 when profit/unit
  clears a capacity-paced bar. If revealed bids mostly disagree
  with the learner model, the opponent is no learner and Mirage
  plays the learner itself.
- **Taktik v2** — Taktik with bids shaded up ×1.5 and
  thin orders skipped: fewer wins, each sold dearer. Ablation
  attributes most of its gain to the shading.
- **Veritas** — level-3 counter-poisoner: swaps seats, runs
  Mirage's own model of the learner, replicates Mirage's harvest
  bar to predict its exact bid, and undercuts by 1 when
  profit/unit clears a capacity-paced bar; otherwise Bayes v2.
  Prediction verified exact order-by-order against Mirage.

## Determinism

Same seed + same bots ⇒ the identical duel log. The replay screen
shows the seed and an 8-hex-digit FNV-1a fingerprint of the whole
log (canonical JSON, so reformatting a log does not change it);
pin it in the URL with `&hash=…` and the replay page checks it.
The developer page verifies an imported log in two layers:
internal consistency (orders re-derived from the seed; every bid
status, winner, profit, capacity, score and reason recomputed from
the raw bids) and provenance (the named built-in bots are re-run
on the seed and must reproduce the hash — renamed bots or
hand-written bids fail even with a fixed-up hash). Every log entry
records why a seat did not bid: pass, invalid-low/high,
invalid (non-integer), no-capacity, or threw.

## Open it

No build step, no network requests. Serve it (ES modules need
http — opening the file directly will not load the screens):

```sh
python3 -m http.server --directory game 8080
# then http://localhost:8080  (deep links: ?screen=replay&ra=marge&rb=zufall-fix&rseed=arena-282&rstep=22)
```

## Bot interface / adding a bot

A bot is a plain object in `game/src/bots.js`:

```js
export const myBot = {
  id: 'my-bot',
  name: 'My Bot',
  blurb: 'What it does, in one line.',
  bid(view) {
    // view: { order:{size,ceiling}, orderIndex, ordersLeft, capacity,
    //         opponentCapacity, score, opponentScore, costPerUnit,
    //         random, history, seat }  (history/scores are public
    //         revealed info; the seed and future orders stay hidden)
    const cost = view.costPerUnit * view.order.size;
    if (view.capacity < view.order.size) return null; // pass
    const headroom = view.order.ceiling - cost;
    if (headroom < 4) return null;
    return cost + Math.ceil(headroom * 0.4);
  },
};
```

Add it to the `ALL_BOTS` list and it appears in the arena, replay and
league automatically. Keep `bid(view)` stateless and deterministic:
use `view.random()` (engine-seeded) for any randomness.
`ordersLeft` includes the current order; `history` holds the
revealed log rows; `seat` flips in leg 2. Future orders are not in
the view, but they are a public function of the seed — with a
guessable seed a bot could infer it from history and precompute
them, so use the arena's Random seed button for serious duels.

## Layout & tests

- `game/index.html`, `game/src/engine.js` (pure deterministic engine),
  `game/src/bots.js`, `game/src/app.js` (the five screens)
- `main.ts` — entry program: copies `game/` + `screenshots/` to
  `/output` and writes `dossier.json` via `vendor/makefun-game.ts`
- `node test_engine.mjs` — determinism, bid validity and status
  reasons, capacity/score accounting, tie priority, seat swap,
  league and comparison checks, import strictness (forged logs,
  tampered reasons, canonical-hash key order) and replay provenance

MIT licensed.
