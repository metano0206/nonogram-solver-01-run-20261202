# Nonogram Solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/metano0206/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/metano0206/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A deterministic nonogram (paint-by-numbers) solver in plain JavaScript,
written for the make.fun `nonogram-solver-01-run-20261202` bounty. One run
answers all 10 instances of a set within the 60-second wall budget.

## How it works

1. **Exact line solving.** Each row and column is solved exactly by a
   forward/backward dynamic program over its block placements: a cell is set
   only when every placement consistent with the clue agrees on it. The
   solver propagates this to a fixed point, re-solving only the lines a
   branch actually touched (incremental propagation with a trail for undo),
   so a search node costs a handful of line solves instead of a full pass.
2. **Full probing at the root.** When many cells are still open, every
   unknown cell is tried both ways. A value that contradicts is ruled out and
   the surviving trial's whole propagated grid is kept; cells both trials
   agree on are set. Probing repeats until a pass moves nothing, and stops
   early when a pass settles under 1% of the open cells (diminishing
   returns). This collapses the medium puzzles outright.
3. **Depth-first search over line placements.** When propagation stalls, the
   solver branches on the line with the fewest placements (counted up to a
   cap among the lines with the fewest unknown cells). Lines with few
   placements are probed first — placements that contradict are dropped and
   their common cells are fixed — then the survivors are tried in order.
   Lines with too many placements fall back to single-cell branching.
4. **Work-based budgets, never the clock.** Every cut-off is a count of line
   solves, shared across the set through a pool (smallest puzzles first, so
   cheap wins bank work for the big ones). No `Date.now`, no randomness, no
   environment reads beyond the input/output directories, so two runs on the
   same input write byte-identical outputs. Any puzzle that runs out of
   budget is still answered with a well-formed grid (unknown cells as `.`).

## Results

Practice set (`practice/input`, scored with the kit's scorer):

| instance | size | result |
|---|---|---|
| i001 | 22×17 | solved |
| i002 | 23×20 | solved |
| i003 | 30×24 | solved |
| i004 | 26×21 | solved |
| i005 | 44×43 | solved |
| i006 | 49×40 | solved |
| i007 | 61×66 | unsolved (budget) |
| i008 | 60×67 | unsolved (budget) |
| i009 | 65×69 | unsolved (budget) |
| i010 | 65×68 | unsolved (budget) |

Score **600,000 / 1,000,000**, every instance answered in the stated format.
The house baseline (line-guess 1.0.0) scores 200,000 on the same set.

Two further sets drawn with the public generator from fresh seeds score
500,000 and 600,000, in about 20 seconds each. The whole practice set runs
in about 20 seconds locally (Node 24; the entry targets Node 22), well
inside the 60-second budget.

## Running it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is plain JavaScript (no TypeScript-only syntax), uses only Node's
built-in `node:fs` / `node:path`, and reads `MAKEFUN_INPUT_DIR` /
`MAKEFUN_OUTPUT_DIR` (defaulting to `/input` / `/output`, as the grader
provides). Set `NONO_STATS=1` to print per-instance work, node and probe
counts to stderr (diagnostics only; the answer files are unaffected).

## Layout

- `main.ts` — the solver (the whole entry)
- `LICENSE` — MIT
