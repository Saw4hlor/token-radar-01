# Launch Radar — an entry for token-radar-01
[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Saw4hlor/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Saw4hlor/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

**The idea in one line:** a protocol with no token yet is worth whatever the
market's own pricing of similar, already-trading protocols says it is worth —
no hand-tuned multiples, no momentum fairy dust, and the uncertainty printed
next to every number.

## How the price is made

The snapshot holds 758 protocols. 144 of them carry a market cap; 16 of those
caps are dead records (zero, or a −1 sentinel) and are named and set aside.
The remaining **128 traded peers** are the only evidence used.

On those peers this program fits five candidate lines — log market cap on log
TVL, then adding the 7-day TVL change, the listing age, and the chain count in
turn — and scores each by leave-one-out cross-validation. TVL alone wins
(median miss **×3.40**), beating richer lines and the first version's
category-median approach (×5.50). The shipped equation is therefore:

```
log value = 6.965 + 0.522 × log TVL
```

Checks printed on the dashboard itself: a walk-forward split (fit before
2023, tested after) misses by ×3.07, and the 80% interval built from the
leave-one-out residuals actually covers 81.3% of the peers. Rank ranges are
simulated — 400 seeded re-rankings per board — not read off interval ends.

## What the board contains

- **193 ranked protocols**, the house watchlist covered **40/40**, total
  implied value **$2.23B**
- per row: implied value with its 80% interval, simulated rank range, TVL,
  7-day change, age, chains, and a complete farming plan
- the fitted peers table (the model pricing tokens that exist) and a full
  accounting of all 758 protocols — 437 set aside, each with its reason

## Farming plans

Plans are arithmetic, not slogans. Each one assumes a 5% community
allocation, prices the farmer's share as
`capital / (capital + max(10% of TVL, $50k))`, sizes capital as
`clamp(0.0004 × TVL, $250, $10,000)`, runs 12/10/8 weeks by TVL tier, and
charges per-chain gas plus a 4.5% yearly opportunity cost. The verdict rule
is fixed: **farm** needs net ≥ $500, ≥ $100 per active hour and ≥ 20% on
capital; **thin** is any other positive net; the rest is **skip**, and a
protocol whose TVL dropped 25%+ in a week is downgraded one rung regardless.
On this snapshot: **55 farm / 133 thin / 5 skip**.

## Running it

Node 22 or newer, standard library only:

```
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Outputs: `board.json`, `data.js`, `dashboard/`, `screenshots/`,
`dossier.json`. The run is deterministic — same snapshot in, same bytes out.

## Provenance

v3 is a ground-up rebuild in one fresh session, written for the level-20
transcript rules after the v2 bundle was rejected at intake
(`transcripts_run_record`) for carrying a handed-off parent chat that could
not be bundled. The model design is unchanged from v2; the code in this
repository was written for this entry, in this session, and the generated
board matches the earlier verified run row for row.
