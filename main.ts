// Nonogram solver: exact line solving (DP over block placements) to a fixed
// point, line-placement probing, and depth-first search branching on whole
// line placements (falling back to single-cell branching when a line has too
// many placements). Plain JavaScript in a .ts file (erasable syntax only),
// Node 22 built-ins only, no network, no clock, no randomness: every choice
// is deterministic and every cut-off is a work budget (line solves), so two
// runs on the same input write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;
const SOLVED = 1;
const STUCK = 0;
const FAIL = -1;
const ABORT = 2;

const STATS = process.env.NONO_STATS === '1';

// ---------------------------------------------------------------------------
// Exact line solver: the cells every arrangement of the clue agrees on.
// `line` is the current line (0 unknown, 1 filled, 2 empty), `clue` its block
// lengths, `out` receives the solved line. Returns false on contradiction.
// Scratch arrays are preallocated per line and reused across calls.
function solveLine(line, clue, out, S) {
  const L = line.length;
  const k = clue.length;
  const fwd = S.fwd;
  const bwd = S.bwd;
  const eB = S.eB;
  const fB = S.fB;
  eB[0] = 0;
  fB[0] = 0;
  for (let i = 0; i < L; i++) {
    eB[i + 1] = eB[i] + (line[i] === EMPTY ? 1 : 0);
    fB[i + 1] = fB[i] + (line[i] === FILLED ? 1 : 0);
  }
  const W1 = L + 1;
  for (let i = 0; i <= L; i++) fwd[i] = fB[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && eB[i] - eB[s] === 0) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  const W2 = L + 2;
  const kb = k * W2;
  for (let i = 0; i <= L; i++) bwd[kb + i] = fB[L] - fB[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && eB[e] - eB[i] === 0) {
        if (j === k - 1) ok = bwd[kb + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  const canEmpty = S.canEmpty;
  canEmpty.fill(0);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  const fillMark = S.fillMark;
  fillMark.fill(0);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const fbase = j * W1;
    const bnext = (j + 1) * W2;
    for (let s = 0; s + len <= L; s++) {
      if (eB[s + len] - eB[s] !== 0) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[fbase + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[kb + e] === 1 : e < L && line[e] !== FILLED && bwd[bnext + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

function makeLineScratch(L, k) {
  return {
    fwd: new Uint8Array((k + 1) * (L + 1)),
    bwd: new Uint8Array((k + 1) * (L + 2)),
    eB: new Int32Array(L + 1),
    fB: new Int32Array(L + 1),
    canEmpty: new Uint8Array(L),
    fillMark: new Int32Array(L + 1),
  };
}

// ---------------------------------------------------------------------------
// Puzzle context: grid with a trail for undo, unknown counts, reusable buffers.
function makeContext(puzzle) {
  const { W, H, rows, cols } = puzzle;
  const maxL = Math.max(W, H);
  const ctx = {
    W, H, rows, cols,
    grid: new Int8Array(W * H),
    trail: new Int32Array(W * H),
    trailLen: 0,
    unkRow: new Int32Array(H),
    unkCol: new Int32Array(W),
    rowDirty: new Uint8Array(H),
    colDirty: new Uint8Array(W),
    rowBuf: new Int8Array(W),
    rowOut: new Int8Array(W),
    colBuf: new Int8Array(H),
    colOut: new Int8Array(H),
    rowScr: new Array(H),
    colScr: new Array(W),
    work: 0, // line solves spent
    nodes: 0, // search nodes visited
    probes: 0, // placements probed
    budget: 0, // work budget (line solves) for this puzzle
    enumEB: new Int32Array(maxL + 1),
    enumFB: new Int32Array(maxL + 1),
    enumStarts: new Int32Array(64),
    gA: new Int8Array(W * H),
    gB: new Int8Array(W * H),
  };
  for (let y = 0; y < H; y++) {
    ctx.unkRow[y] = W;
    ctx.rowScr[y] = makeLineScratch(W, rows[y].length);
  }
  for (let x = 0; x < W; x++) {
    ctx.unkCol[x] = H;
    ctx.colScr[x] = makeLineScratch(H, cols[x].length);
  }
  return ctx;
}

function setCell(P, i, v) {
  P.grid[i] = v;
  P.trail[P.trailLen++] = i;
  P.unkRow[(i / P.W) | 0]--;
  P.unkCol[i % P.W]--;
}

function undoTo(P, mark) {
  while (P.trailLen > mark) {
    const i = P.trail[--P.trailLen];
    P.grid[i] = UNKNOWN;
    P.unkRow[(i / P.W) | 0]++;
    P.unkCol[i % P.W]++;
  }
}

function verifyGrid(P) {
  const { W, H, grid, rows, cols } = P;
  for (let y = 0; y < H; y++) {
    if (!lineMatches(grid, y * W, 1, W, rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    if (!lineMatches(grid, x, W, H, cols[x])) return false;
  }
  return true;
}

function lineMatches(grid, start, step, L, clue) {
  let bi = 0;
  let run = 0;
  for (let i = 0; i < L; i++) {
    if (grid[start + i * step] === FILLED) run++;
    else if (run > 0) {
      if (bi >= clue.length || clue[bi] !== run) return false;
      bi++;
      run = 0;
    }
  }
  if (run > 0) {
    if (bi >= clue.length || clue[bi] !== run) return false;
    bi++;
  }
  return bi === clue.length;
}

// Line solving to a fixed point, seeded only by the lines whose cells changed
// since `mark` in the trail (mark < 0 seeds every line, for the first call).
// Lines untouched since the parent's fixed point need no re-solving: a line
// solver only reads its own line's known cells. Returns SOLVED / STUCK / FAIL.
function propagate(P, mark) {
  const { W, H } = P;
  P.rowDirty.fill(0);
  P.colDirty.fill(0);
  if (mark < 0) {
    P.rowDirty.fill(1);
    P.colDirty.fill(1);
  } else {
    for (let t = mark; t < P.trailLen; t++) {
      const i = P.trail[t];
      P.rowDirty[(i / W) | 0] = 1;
      P.colDirty[i % W] = 1;
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < H; y++) {
      if (!P.rowDirty[y] || P.unkRow[y] === 0) {
        P.rowDirty[y] = 0;
        continue;
      }
      P.rowDirty[y] = 0;
      const base = y * W;
      for (let x = 0; x < W; x++) P.rowBuf[x] = P.grid[base + x];
      P.work++;
      if (P.work > P.budget) return STUCK;
      if (!solveLine(P.rowBuf, P.rows[y], P.rowOut, P.rowScr[y])) return FAIL;
      for (let x = 0; x < W; x++) {
        if (P.rowOut[x] !== P.rowBuf[x]) {
          setCell(P, base + x, P.rowOut[x]);
          P.colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!P.colDirty[x] || P.unkCol[x] === 0) {
        P.colDirty[x] = 0;
        continue;
      }
      P.colDirty[x] = 0;
      for (let y = 0; y < H; y++) P.colBuf[y] = P.grid[y * W + x];
      P.work++;
      if (P.work > P.budget) return STUCK;
      if (!solveLine(P.colBuf, P.cols[x], P.colOut, P.colScr[x])) return FAIL;
      for (let y = 0; y < H; y++) {
        if (P.colOut[y] !== P.colBuf[y]) {
          setCell(P, y * W + x, P.colOut[y]);
          P.rowDirty[y] = 1;
          changed = true;
        }
      }
    }
  }
  for (let y = 0; y < H; y++) if (P.unkRow[y] > 0) return STUCK;
  return verifyGrid(P) ? SOLVED : FAIL;
}

// ---------------------------------------------------------------------------
// Placement enumeration for one line. `line` is the current line state,
// `clue` its blocks. Returns {list, exact}: list holds up to `cap` full
// placements (Int8Array of FILLED/EMPTY), exact is false when the count was
// cut off at cap (or the step cap ran out). Deterministic order.
function enumPlacements(P, line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  const eB = P.enumEB;
  const fB = P.enumFB;
  eB[0] = 0;
  fB[0] = 0;
  for (let i = 0; i < L; i++) {
    eB[i + 1] = eB[i] + (line[i] === EMPTY ? 1 : 0);
    fB[i + 1] = fB[i] + (line[i] === FILLED ? 1 : 0);
  }
  const suf = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) suf[j] = suf[j + 1] + clue[j] + (j + 1 < k ? 1 : 0);
  const starts = P.enumStarts;
  const list = [];
  let steps = 0;
  let exact = true;
  const rec = (j, pos, prevEnd) => {
    if (!exact) return;
    if (++steps > 20000) {
      exact = false;
      return;
    }
    if (list.length >= cap) {
      exact = false;
      return;
    }
    if (j === k) {
      if (fB[L] - fB[prevEnd] > 0) return;
      const pl = new Int8Array(L);
      pl.fill(EMPTY);
      for (let t = 0; t < k; t++) {
        const s = starts[t];
        for (let c = s; c < s + clue[t]; c++) pl[c] = FILLED;
      }
      list.push(pl);
      return;
    }
    const len = clue[j];
    const maxStart = L - suf[j];
    for (let s = pos; s <= maxStart; s++) {
      if (!exact || list.length >= cap) {
        if (list.length >= cap) exact = false;
        return;
      }
      if (eB[s + len] - eB[s] > 0) continue;
      if (fB[s] - fB[prevEnd] > 0) break;
      starts[j] = s;
      rec(j + 1, s + len + 1, s + len);
    }
  };
  rec(0, 0, 0);
  if (list.length >= cap) exact = false;
  return { list, exact };
}

// Copy a line's current state out of the grid.
function lineState(P, isRow, idx, out) {
  if (isRow) {
    const base = idx * P.W;
    for (let x = 0; x < P.W; x++) out[x] = P.grid[base + x];
  } else {
    for (let y = 0; y < P.H; y++) out[y] = P.grid[y * P.W + idx];
  }
}

// Apply a placement to the line's unknown cells only.
function applyPlacement(P, isRow, idx, pl) {
  if (isRow) {
    const base = idx * P.W;
    for (let x = 0; x < P.W; x++) {
      const cell = base + x;
      if (P.grid[cell] === UNKNOWN) setCell(P, cell, pl[x]);
    }
  } else {
    for (let y = 0; y < P.H; y++) {
      const cell = y * P.W + idx;
      if (P.grid[cell] === UNKNOWN) setCell(P, cell, pl[y]);
    }
  }
}

// Choose the line to branch on: among the lines with the fewest unknown
// cells (up to 8 candidates), the one with the fewest placements (counted
// up to 17). Returns {isRow, idx, clue, line, count, exact, list}.
function chooseLine(P) {
  const cands = [];
  for (let y = 0; y < P.H; y++) {
    if (P.unkRow[y] > 0) cands.push({ isRow: true, idx: y, unk: P.unkRow[y] });
  }
  for (let x = 0; x < P.W; x++) {
    if (P.unkCol[x] > 0) cands.push({ isRow: false, idx: x, unk: P.unkCol[x] });
  }
  cands.sort((a, b) => a.unk - b.unk || (a.isRow === b.isRow ? a.idx - b.idx : a.isRow ? -1 : 1));
  const buf = new Int8Array(Math.max(P.W, P.H));
  let best = null;
  const tried = Math.min(8, cands.length);
  for (let t = 0; t < tried; t++) {
    const c = cands[t];
    const clue = c.isRow ? P.rows[c.idx] : P.cols[c.idx];
    lineState(P, c.isRow, c.idx, buf);
    const r = enumPlacements(P, buf.subarray(0, c.isRow ? P.W : P.H), clue, 17);
    const count = r.list.length;
    if (best === null || count < best.count || (count === best.count && c.unk < best.unk)) {
      best = { isRow: c.isRow, idx: c.idx, unk: c.unk, clue, count, exact: r.exact, list: r.list };
    }
    if (best.count === 2 && best.exact) break;
  }
  if (best === null) return null;
  if (best.count > 16 || !best.exact) {
    // Re-enumerate the fewest-unknown line with a larger cap for branching.
    const c = cands[0];
    const clue = c.isRow ? P.rows[c.idx] : P.cols[c.idx];
    lineState(P, c.isRow, c.idx, buf);
    const r = enumPlacements(P, buf.subarray(0, c.isRow ? P.W : P.H), clue, 65);
    return { isRow: c.isRow, idx: c.idx, unk: c.unk, clue, count: r.list.length, exact: r.exact, list: r.list };
  }
  return best;
}

function firstUnknownInLine(P, isRow, idx) {
  if (isRow) {
    const base = idx * P.W;
    for (let x = 0; x < P.W; x++) if (P.grid[base + x] === UNKNOWN) return base + x;
  } else {
    for (let y = 0; y < P.H; y++) {
      const cell = y * P.W + idx;
      if (P.grid[cell] === UNKNOWN) return cell;
    }
  }
  return -1;
}

// Full cell probing (kit's probe, same strength): try every unknown cell both
// ways. A value that contradicts is ruled out and the surviving trial's whole
// propagated grid is kept; cells both trials agree on are set. Repeats until
// a full pass moves nothing. Work-capped (deterministic): stops STUCK when the
// probe allowance is spent. Returns SOLVED / STUCK / FAIL.
function probeCells(P, workCap) {
  const { W, H } = P;
  const N = W * H;
  for (let round = 0; round < 50; round++) {
    let moved = false;
    let unkStart = 0;
    for (let y = 0; y < H; y++) unkStart += P.unkRow[y];
    for (let cell = 0; cell < N; cell++) {
      if (P.grid[cell] !== UNKNOWN) continue;
      if (P.work > workCap || P.work > P.budget) return STUCK;
      const mA = P.trailLen;
      setCell(P, cell, FILLED);
      const rA = propagate(P, mA);
      if (rA === SOLVED) return SOLVED;
      if (rA === STUCK) P.gA.set(P.grid);
      undoTo(P, mA);
      const mB = P.trailLen;
      setCell(P, cell, EMPTY);
      const rB = propagate(P, mB);
      if (rB === SOLVED) return SOLVED;
      if (rA === FAIL && rB === FAIL) return FAIL;
      if (rA === FAIL) {
        moved = true; // keep B applied: EMPTY is forced, with its deductions
        continue;
      }
      if (rB === FAIL) {
        undoTo(P, mB);
        const mA2 = P.trailLen;
        setCell(P, cell, FILLED);
        const rA2 = propagate(P, mA2);
        if (rA2 === SOLVED) return SOLVED;
        if (rA2 === FAIL) return FAIL;
        moved = true;
        continue;
      }
      P.gB.set(P.grid);
      undoTo(P, mB);
      const mC = P.trailLen;
      let agreed = false;
      for (let i = 0; i < N; i++) {
        if (P.grid[i] === UNKNOWN && P.gA[i] !== UNKNOWN && P.gA[i] === P.gB[i]) {
          setCell(P, i, P.gA[i]);
          agreed = true;
        }
      }
      if (agreed) {
        moved = true;
        const rC = propagate(P, mC);
        if (rC === SOLVED) return SOLVED;
        if (rC === FAIL) return FAIL;
      }
    }
    let unkEnd = 0;
    for (let y = 0; y < H; y++) unkEnd += P.unkRow[y];
    // Diminishing returns: a round that settles under 1% of the open cells
    // (and under 5) is not worth another expensive pass; the search below
    // spends the work better.
    if (unkStart - unkEnd < Math.max(5, (unkStart / 100) | 0)) break;
    if (!moved) break;
  }
  return STUCK;
}

// Depth-first search. `mark` is the trail position before the branch that led
// here, so propagate only re-solves the lines that branch touched. The grid
// holds a solution on SOLVED.
function dfs(P, depth, mark) {
  P.nodes++;
  if (P.work > P.budget) return ABORT;
  const r = propagate(P, mark);
  if (r === SOLVED) return SOLVED;
  if (r === FAIL) return FAIL;
  if (P.work > P.budget) return ABORT;
  const ch = chooseLine(P);
  if (ch === null) return FAIL;
  if (ch.exact && ch.count >= 2 && ch.count <= 64) {
    if (ch.count <= 16) {
      // Probe every placement: keep the survivors, fix their common cells.
      const surv = [];
      for (const pl of ch.list) {
        const m = P.trailLen;
        applyPlacement(P, ch.isRow, ch.idx, pl);
        P.probes++;
        const pr = propagate(P, m);
        if (pr === SOLVED) return SOLVED;
        if (pr === STUCK) surv.push(pl);
        undoTo(P, m);
        if (P.work > P.budget) return ABORT;
      }
      if (surv.length === 0) return FAIL;
      if (surv.length === 1) {
        const m = P.trailLen;
        applyPlacement(P, ch.isRow, ch.idx, surv[0]);
        return dfs(P, depth + 1, m);
      }
      const L = ch.isRow ? P.W : P.H;
      let fixed = false;
      const fm = P.trailLen;
      for (let c = 0; c < L; c++) {
        const cell = ch.isRow ? ch.idx * P.W + c : c * P.W + ch.idx;
        if (P.grid[cell] !== UNKNOWN) continue;
        const v = surv[0][c];
        let same = true;
        for (let s = 1; s < surv.length; s++) {
          if (surv[s][c] !== v) {
            same = false;
            break;
          }
        }
        if (same) {
          setCell(P, cell, v);
          fixed = true;
        }
      }
      if (fixed) {
        const pr = propagate(P, fm);
        if (pr === SOLVED) return SOLVED;
        if (pr === FAIL) return FAIL;
        if (P.work > P.budget) return ABORT;
      }
      for (const pl of surv) {
        const m = P.trailLen;
        applyPlacement(P, ch.isRow, ch.idx, pl);
        const res = dfs(P, depth + 1, m);
        if (res === SOLVED) return SOLVED;
        if (res === ABORT) {
          undoTo(P, m);
          return ABORT;
        }
        undoTo(P, m);
      }
      return FAIL;
    }
    // 17..64 placements: branch without probing.
    for (const pl of ch.list) {
      const m = P.trailLen;
      applyPlacement(P, ch.isRow, ch.idx, pl);
      const res = dfs(P, depth + 1, m);
      if (res === SOLVED) return SOLVED;
      if (res === ABORT) {
        undoTo(P, m);
        return ABORT;
      }
      undoTo(P, m);
    }
    return FAIL;
  }
  // Too many placements: branch on a single cell of the chosen line.
  const cell = firstUnknownInLine(P, ch.isRow, ch.idx);
  if (cell < 0) return FAIL;
  for (const v of [FILLED, EMPTY]) {
    const m = P.trailLen;
    setCell(P, cell, v);
    const res = dfs(P, depth + 1, m);
    if (res === SOLVED) return SOLVED;
    if (res === ABORT) {
      undoTo(P, m);
      return ABORT;
    }
    undoTo(P, m);
  }
  return FAIL;
}

function solvePuzzle(puzzle, budget) {
  const P = makeContext(puzzle);
  P.budget = budget;
  const r = propagate(P, -1);
  if (r === SOLVED) return { solved: true, grid: P.grid.slice(), P };
  const best = P.grid.slice();
  if (r === FAIL) return { solved: false, grid: best, P };
  // Full probing at the root when many cells are still open: it collapses the
  // medium puzzles outright and costs little when it finds nothing.
  let unk = 0;
  for (let y = 0; y < P.H; y++) unk += P.unkRow[y];
  if (unk > 200) {
    const pr = probeCells(P, Math.min(P.budget, P.work + 150000));
    if (pr === SOLVED) return { solved: true, grid: P.grid.slice(), P };
    if (pr === FAIL) return { solved: false, grid: best, P };
    best.set(P.grid);
  }
  const res = dfs(P, 0, P.trailLen);
  if (res === SOLVED) return { solved: true, grid: P.grid.slice(), P };
  return { solved: false, grid: best, P };
}

// ---------------------------------------------------------------------------
// Input / output.
function parsePuzzle(text) {
  const lines = text.split('\n');
  const [W, H] = lines[0].trim().split(/\s+/).map(Number);
  const parse = (s) => {
    const t = (s ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < H; y++) rows.push(parse(lines[1 + y]));
  for (let x = 0; x < W; x++) cols.push(parse(lines[1 + H + x]));
  return { W, H, rows, cols };
}

function gridText(grid, W, H) {
  const out = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[y * W + x] === FILLED ? '#' : '.';
    out.push(s);
  }
  return out.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(I)
  .sort()
  .filter((id) => {
    try {
      return readFileSync(join(I, id, 'puzzle.txt'), 'utf8') !== null;
    } catch {
      return false;
    }
  });
const puzzles = ids.map((id) => ({ id, puzzle: parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8')) }));
// Smallest first: cheap wins bank work for the big ones.
puzzles.sort((a, b) => a.puzzle.W * a.puzzle.H - b.puzzle.W * b.puzzle.H || (a.id < b.id ? -1 : 1));

// Work budget in line solves. Total pool shared across the set; each puzzle
// draws an allowance scaled by its size, and unspent work stays in the pool.
// The pool is sized so the whole run stays near a third of the 60 s wall
// even if every puzzle burns its full allowance (a line solve costs ~30 us
// on this class of machine, counting propagation and enumeration overhead).
// Smallest puzzles are solved first: cheap wins bank work for the big ones.
let pool = 700000;
const results = [];
for (const { id, puzzle } of puzzles) {
  const cells = puzzle.W * puzzle.H;
  const tierCap = cells <= 800 ? 40000 : cells <= 2500 ? 150000 : 150000;
  let budget = Math.min(pool, tierCap);
  if (budget < 5000) budget = Math.min(pool, 5000);
  const before = pool;
  const { solved, grid, P } = solvePuzzle(puzzle, budget);
  const spent = P.work;
  pool = Math.max(0, before - spent);
  results.push({ id, solved, work: spent, nodes: P.nodes, probes: P.probes });
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(grid, puzzle.W, puzzle.H));
  if (STATS) {
    process.stderr.write(`${id} solved=${solved} work=${spent} nodes=${P.nodes} probes=${P.probes} poolLeft=${pool}\n`);
  }
}
if (STATS) {
  process.stderr.write(`solved ${results.filter((r) => r.solved).length}/${results.length}\n`);
}
