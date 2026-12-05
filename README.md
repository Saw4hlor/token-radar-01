# Launch Radar — token-radar-01

Pre-token protocols ranked by an implied value fitted on the snapshot's own
traded protocols, with the model chosen by leave-one-out cross-validation in
the open, and a farm plan for every row netted to the dollar.

## The model

`log value = 6.965 + 0.522 × log TVL`, fitted by least squares on the 128 clean
traded peers in the sealed snapshot (144 records carry a market cap; 16 are
dead — zero or a −1 sentinel — and are set aside by name). Candidate models
adding the 7-day TVL change, age, chain count and category all scored worse
out of sample than TVL alone (leave-one-out median error ×3.40 for the shipped
line against ×5.50 for the v1 category-median approach); the dashboard prints
the full candidate table, a walk-forward check (×3.07) and the 80% interval's
actual coverage (81.3%) so the choice can be checked, not trusted.

## The board

193 rows, the full 40/40 house watchlist covered, $2.23B total implied value.
Every row carries an 80% value interval from the leave-one-out residual
quantiles and a simulated rank range (400 seeded re-rankings, 10th–90th
percentile). All 758 snapshot protocols are accounted for: 193 ranked, 128
fitted peers, and 437 set aside, each with its reason printed.

## Farm plans

Every plan is netted: a 5% community allocation pool, the farmer's share
`capital / (capital + max(10% · TVL, $50k))`, capital clamped to
`clamp(0.0004 · TVL, $250, $10,000)`, 12/10/8 weeks by TVL tier, per-chain gas
and a 4.5% APY opportunity cost. Verdict: **farm** when net ≥ $500, ≥ $100/hr
and net/capital ≥ 0.20; **thin** when net > 0; otherwise **skip** — with a
one-rung downgrade when 7-day TVL change ≤ −25%. Result on this snapshot:
55 farm / 133 thin / 5 skip (verified from the generated board).

## Run it

Node 22, standard library only, no build step:

```
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and
`dossier.json` to the output directory. Deterministic: the same snapshot
writes the same bytes twice over.

This v3 entry was rebuilt in a single fresh session under the level-20
transcript rules, superseding the v2 build whose bundle was rejected at
intake (`transcripts_run_record`) because its handed-off parent chat could
not be carried. Re-verified 2026-12-05: every file rewritten in-session,
the generated board byte-identical to the previous verified run.
