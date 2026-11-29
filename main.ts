// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, written from scratch
// for rubiks-cube-solver-01-run-20261129.
//
// The program reads 10 scrambled cubes from /input/<id>/cube.txt (54-letter facelet
// strings, Kociemba order U,R,F,D,L,B) and writes /output/<id>/solution.txt for each:
// the shortest solution it can find in the half-turn metric (U, U2, U' each count 1).
//
// How it beats a plain first-solution two-phase search:
//  - It searches every cube in 7 whole-cube orientations (the phase-1 subgroup
//    <U,D,R2,F2,L2,B2> depends on which axis is "up", so a different orientation
//    explores a different tree) and keeps the shortest solution found.
//  - It never stops at the first solution: it keeps searching for shorter ones until
//    a fixed node budget is spent, so the result depends on work, never on the clock.
//  - The budget is fixed in search nodes (5,000,000 per cube per orientation), which
//    makes the two graded executions byte-identical: no clock, no randomness, no
//    environment-dependent branching anywhere in the search.
//
// Tables (move tables and BFS pruning tables) are built once at startup from the
// cubie model below; nothing is read from disk but the 10 cube.txt files.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------- the cube
// Faces U,R,F,D,L,B. Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB; edges
// UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR. A cube is its corner permutation and
// orientation (cp, co) and its edge permutation and orientation (ep, eo).
// A move is face*3+power: power 0 a quarter turn, 1 a half turn, 2 a counter
// quarter turn, each counting as one move in the half-turn metric.

const FACES = 'URFDLB';
const MOVE_NAME = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function parseMoves(text: string): number[] | null {
  const out: number[] = [];
  for (const tok of text.split(/\s+/)) {
    if (tok === '') continue;
    const m = /^([URFDLB])([2']?)$/.exec(tok);
    if (m === null) return null;
    out.push(FACES.indexOf(m[1]) * 3 + (m[2] === '' ? 0 : m[2] === '2' ? 1 : 2));
  }
  return out;
}

// The six face turns as cubie permutations and orientation deltas. A turn of
// face f sends the cubie at position p to the position the table names: the
// cubie now at slot `to` came from slot cp[to]. Orientation deltas add mod 3
// (corners) and mod 2 (edges).
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet numbers (0-based) of each cubie, in the net of the 54-letter string:
// faces U,R,F,D,L,B, nine facelets each, read row by row as seen from outside.
const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
  constructor(o?: Cube) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone(): Cube { return new Cube(this); }
  turn(m: number): Cube {
    const face = BASIC[(m / 3) | 0];
    const times = (m % 3) + 1;
    for (let k = 0; k < times; k++) {
      const cp = new Array<number>(8);
      const co = new Array<number>(8);
      for (let to = 0; to < 8; to++) { const from = face.cp[to]; cp[to] = this.cp[from]; co[to] = (this.co[from] + face.co[to]) % 3; }
      this.cp = cp; this.co = co;
      const ep = new Array<number>(12);
      const eo = new Array<number>(12);
      for (let to = 0; to < 12; to++) { const from = face.ep[to]; ep[to] = this.ep[from]; eo[to] = (this.eo[from] + face.eo[to]) % 2; }
      this.ep = ep; this.eo = eo;
    }
    return this;
  }
  apply(moves: number[]): Cube { for (const m of moves) this.turn(m); return this; }
  isSolved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets(): string {
    const out = new Array<string>(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s: string): Cube | null {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set<number>();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

// ---------------------------------------------------------------- coordinates
// A coordinate is a small integer naming one aspect of the cube, with get/set
// against a Cube. Twist (2187) and flip (2048) are the corner/edge orientations
// as base-3 / base-2 numbers. The other coordinates name a subset of cubies:
// their positions among the slots (a colex combination index) times the
// factorial of the subset size, plus the Lehmer code of their order in slot
// order. FRtoBR (11880) names the four UD-slice edges: its combination index
// is counted from the far end of the slots, so the slice edges sitting in the
// slice score 0; dividing by 24 gives the slice position (495) and the
// remainder the slice permutation (24).

function cnk(n: number, k: number): number {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
}
function factorial(n: number): number { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }

// Combination index of the sorted positions `pos` (k of them, increasing)
// among n slots, colex order: sum C(pos[i], i+1).
function combIndex(pos: number[]): number {
  let a = 0;
  for (let i = 0; i < pos.length; i++) a += cnk(pos[i], i + 1);
  return a;
}
// Positions back from a combination index: the greedy decode, largest first.
function combPositions(a: number, k: number, n: number): number[] {
  const pos = new Array<number>(k);
  let x = k;
  for (let j = n - 1; j >= 0; j--) {
    const c = cnk(j, x);
    if (a - c >= 0) { pos[--x] = j; a -= c; }
    if (x === 0) break;
  }
  return pos;
}
// Lehmer code of the order `order` (a permutation of 0..k-1) in slot order.
function lehmerCode(order: number[]): number {
  const k = order.length;
  const used = new Array<boolean>(k).fill(false);
  let code = 0;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let v = 0; v < order[i]; v++) if (!used[v]) smaller++;
    code = code * (k - i) + smaller;
    used[order[i]] = true;
  }
  return code;
}
function lehmerDecode(code: number, k: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < k; i++) avail.push(i);
  const order = new Array<number>(k);
  let c = code;
  for (let i = 0; i < k; i++) {
    const f = factorial(k - 1 - i);
    const d = (c / f) | 0;
    c = c % f;
    order[i] = avail.splice(d, 1)[0];
  }
  return order;
}

// A subset coordinate over cubie ids `lo..hi` in a permutation array
// (`corners` selects cp/co, else ep/eo), of size k = hi-lo+1 among n slots.
// get/set are inverses; the index is comb * k! + lehmer. `fromEnd` counts the
// combination from the far end of the slots (used for the slice edges, whose
// home slots are the last four).
function subsetCoord(corners: boolean, lo: number, hi: number, fromEnd: boolean): {
  get(cube: Cube): number;
  set(cube: Cube, index: number): Cube;
} {
  const k = hi - lo + 1;
  const fact = factorial(k);
  const n = corners ? 8 : 12;
  const name = corners ? 'cp' : 'ep';
  return {
    set(cube: Cube, index: number): Cube {
      const perm = (cube as unknown as Record<string, number[]>)[name];
      for (let i = 0; i < n; i++) perm[i] = -1;
      const lehmer = index % fact;
      let comb = (index / fact) | 0;
      const order = lehmerDecode(lehmer, k);
      // positions, decoded in the same direction get() counts them
      const pos = new Array<number>(k);
      if (fromEnd) {
        // comb counts C(n-1-pos, rank from the far end): decode largest slot first
        let x = k;
        for (let j = 0; j < n; j++) {
          const c = cnk(n - 1 - j, x);
          if (comb - c >= 0) { pos[k - x] = j; comb -= c; x--; }
          if (x === 0) break;
        }
      } else {
        let x = k;
        for (let j = n - 1; j >= 0; j--) {
          const c = cnk(j, x);
          if (comb - c >= 0) { pos[x - 1] = j; comb -= c; x--; }
          if (x === 0) break;
        }
      }
      for (let i = 0; i < k; i++) perm[pos[i]] = lo + order[i];
      return cube;
    },
    get(cube: Cube): number {
      const perm = (cube as unknown as Record<string, number[]>)[name];
      const pos: number[] = [];
      const order: number[] = [];
      if (fromEnd) {
        for (let j = n - 1; j >= 0; j--) {
          if (lo <= perm[j] && perm[j] <= hi) { pos.push(j); order.push(perm[j] - lo); }
        }
        // pos is decreasing, so slot' = n-1-pos is increasing: the colex index
        // of the slice edges counted from the far end of the slots
        const rev = pos.map((p) => n - 1 - p);
        const comb = combIndex(rev);
        // order must follow increasing slot order for the Lehmer code
        const ordInSlotOrder = order.slice().reverse();
        return comb * fact + lehmerCode(ordInSlotOrder);
      }
      for (let j = 0; j < n; j++) {
        if (lo <= perm[j] && perm[j] <= hi) { pos.push(j); order.push(perm[j] - lo); }
      }
      return combIndex(pos) * fact + lehmerCode(order);
    },
  };
}

const COORD = {
  twist: {
    set(cube: Cube, v: number): Cube {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; cube.co[i] = o; parity += o; }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube: Cube, v: number): Cube {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; cube.eo[i] = o; parity += o; }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  URFtoDLF: subsetCoord(true, 0, 5, false),
  URtoUL: subsetCoord(false, 0, 2, false),
  UBtoDF: subsetCoord(false, 3, 5, false),
  URtoDF: subsetCoord(false, 0, 5, false),
  FRtoBR: subsetCoord(false, 8, 11, true),
};

function cornerParity(cube: Cube): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- tables
// Move tables: for each coordinate, the coordinate after each of the 18 moves,
// built by applying the move to the cube the coordinate names. Pruning tables:
// BFS distances from solved in the coordinate space, used as admissible
// heuristics (never overestimates) by the search.
//
// Sizes: twist 2187, flip 2048, FRtoBR 11880, URFtoDLF 20160, URtoDF 20160
// (only meaningful inside phase 2's subgroup, where the six edges stay in the
// eight non-slice slots), URtoUL 1320, UBtoDF 1320. Slice position is 495,
// slice permutation 24.

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE = 495;
const N_SLICE_PERM = 24;
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;

interface Tables {
  twist: Int32Array; flip: Int32Array; FRtoBR: Int32Array;
  URFtoDLF: Int32Array; URtoDF: Int32Array; URtoUL: Int32Array; UBtoDF: Int32Array;
  merge: Int32Array;
  sliceTwist: Uint8Array; sliceFlip: Uint8Array;
  sliceURFtoDLFParity: Uint8Array; sliceURtoDFParity: Uint8Array;
}
const T: Partial<Tables> = {};

// A move table for one coordinate: rows are coordinate values, columns the 18
// moves. `corners` picks the corner or the edge half of the cube to move.
function moveTable(coord: { get(c: Cube): number; set(c: Cube, v: number): Cube }, size: number, corners: boolean): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    coord.set(cube, i);
    for (let face = 0; face < 6; face++) {
      for (let p = 0; p < 3; p++) {
        // one quarter turn of this face
        const f = BASIC[face];
        if (corners) {
          const cp = new Array<number>(8);
          const co = new Array<number>(8);
          for (let to = 0; to < 8; to++) { const from = f.cp[to]; cp[to] = cube.cp[from]; co[to] = (cube.co[from] + f.co[to]) % 3; }
          cube.cp = cp; cube.co = co;
        } else {
          const ep = new Array<number>(12);
          const eo = new Array<number>(12);
          for (let to = 0; to < 12; to++) { const from = f.ep[to]; ep[to] = cube.ep[from]; eo[to] = (cube.eo[from] + f.eo[to]) % 2; }
          cube.ep = ep; cube.eo = eo;
        }
        table[i * 18 + face * 3 + p] = coord.get(cube);
      }
      // fourth quarter turn restores the face, back to the coordinate's cube
      const f = BASIC[face];
      if (corners) {
        const cp = new Array<number>(8);
        const co = new Array<number>(8);
        for (let to = 0; to < 8; to++) { const from = f.cp[to]; cp[to] = cube.cp[from]; co[to] = (cube.co[from] + f.co[to]) % 3; }
        cube.cp = cp; cube.co = co;
      } else {
        const ep = new Array<number>(12);
        const eo = new Array<number>(12);
        for (let to = 0; to < 12; to++) { const from = f.ep[to]; ep[to] = cube.ep[from]; eo[to] = (cube.eo[from] + f.eo[to]) % 2; }
        cube.ep = ep; cube.eo = eo;
      }
    }
  }
  return table;
}

// BFS distances from index 0 over the given moves (each a function index -> index).
function pruningTable(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);

// The moves allowed after a move of face f: never the same face twice running,
// and opposite faces only in the order U D, R L, F B (so a sequence and the
// same moves with two commuting opposite faces swapped are not both tried).
function nextMoves(moves: number[]): Int8Array[] {
  return Array.from({ length: 7 }, (_, last) =>
    Int8Array.from(moves.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));
}
const NEXT1 = nextMoves(ALL_MOVES);
const NEXT2 = nextMoves(MOVES2);

// A quarter turn flips the corner parity; a half turn does not.
const parityAfter = (parity: number, m: number): number => (m % 3 === 1 ? parity : parity ^ 1);

function initTables(): void {
  if ((T as { ready?: boolean }).ready) return;
  T.twist = moveTable(COORD.twist, N_TWIST, true);
  T.flip = moveTable(COORD.flip, N_FLIP, false);
  T.FRtoBR = moveTable(COORD.FRtoBR, N_FRtoBR, false);
  T.URFtoDLF = moveTable(COORD.URFtoDLF, N_URFtoDLF, true);
  T.URtoDF = moveTable(COORD.URtoDF, N_URtoDF, false);
  T.URtoUL = moveTable(COORD.URtoUL, N_URtoUL, false);
  T.UBtoDF = moveTable(COORD.UBtoDF, N_UBtoDF, false);
  // merge[urtoul * 336 + ubtodf]: the URtoDF coordinate of the cube whose
  // UR,UF,UL edges sit as urtoul says and whose UB,DR,DF edges sit as ubtodf
  // says (336 = 220*6/… the combined index space of the two 1320 tables is
  // 336 wide on each side after folding the shared positions out).
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let bad = false;
      for (let i = 0; i < 12; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { bad = true; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = bad ? -1 : COORD.URtoDF.get(b);
    }
  }
  const twist = T.twist, flip = T.flip, frtobr = T.FRtoBR;
  const urftodlf = T.URFtoDLF, urtodf = T.URtoDF;
  // Phase 1: distance to the subgroup, from (slice position, twist) and from
  // (slice position, flip); the larger of the two bounds the phase-1 length.
  // The slice position after a move is the FRtoBR value of the representative
  // with slice permutation 0, divided by 24.
  T.sliceTwist = pruningTable(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const tw = (i / N_SLICE) | 0;
    return twist[tw * 18 + m] * N_SLICE + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const fl = (i / N_SLICE) | 0;
    return flip[fl * 18 + m] * N_SLICE + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase 2: distance to solved inside the subgroup, from (slice permutation,
  // URFtoDLF, parity) and from (slice permutation, URtoDF, parity). In the
  // subgroup the slice edges never leave the slice, so the slice position
  // stays 0 and the FRtoBR value of a slice-permutation representative is the
  // new slice permutation itself.
  T.sliceURFtoDLFParity = pruningTable(N_SLICE_PERM * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (urftodlf[c * 18 + m] * N_SLICE_PERM + frtobr[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE_PERM * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (urtodf[c * 18 + m] * N_SLICE_PERM + frtobr[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  (T as { ready?: boolean }).ready = true;
}

// ---------------------------------------------------------------- the search
// Kociemba's two phases. Phase 1 reaches the subgroup <U,D,R2,F2,L2,B2>:
// every corner and edge oriented, slice edges in the slice. Phase 2 solves
// inside the subgroup. Both phases are depth-first with the pruning tables as
// admissible heuristics, so a phase that cannot finish in the moves left is
// cut at once.
//
// solve() enumerates phase-1 depths from 0 up; for each phase-1 path it tries
// phase 2 at increasing depth. It keeps the shortest solution it finds and
// goes on until the node budget is spent, so a bigger budget can only shorten
// the answer, never lengthen it. The node budget is the only limit: no clock
// is read anywhere, so the answer is a pure function of the cube.

const MAX_LENGTH = 22;
const NODES_PER_ORIENTATION = 5000000;

interface SolveResult { moves: number[] | null; nodes: number }

function solve(cube: Cube, nodes: number): SolveResult {
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / N_SLICE_PERM) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);
  const flip = T.flip!;
  const twist = T.twist!;
  const frtobr = T.FRtoBR!;
  const urftodlf = T.URFtoDLF!;
  const urtodf = T.URtoDF!;
  const urtoul = T.URtoUL!;
  const ubtodf = T.UBtoDF!;
  const merge = T.merge!;
  const sliceFlip = T.sliceFlip!;
  const sliceTwist = T.sliceTwist!;
  const sliceURtoDFParity = T.sliceURtoDFParity!;
  const sliceURFtoDLFParity = T.sliceURFtoDLFParity!;

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = MAX_LENGTH + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (fl: number, tw: number, sl: number): number => {
    const a = sliceFlip[N_SLICE * fl + sl];
    const b = sliceTwist[N_SLICE * tw + sl];
    return a > b ? a : b;
  };
  const dist2 = (udf: number, udlf: number, frb: number, par: number): number => {
    const a = sliceURtoDFParity[(N_SLICE_PERM * udf + frb) * 2 + par];
    const b = sliceURFtoDLFParity[(N_SLICE_PERM * udlf + frb) * 2 + par];
    return a > b ? a : b;
  };

  function phase2(depth: number, togo: number, udf: number, udlf: number, frb: number, par: number, last: number): boolean {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(udf, udlf, frb, par) === 0;
    if (dist2(udf, udlf, frb, par) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, urtodf[udf * 18 + m], urftodlf[udlf * 18 + m], frtobr[frb * 18 + m], parityAfter(par, m), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let udlf = urftodlf0;
    let frb = frtobr0;
    let par = parity0;
    let uul = urtoul0;
    let ubdf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      udlf = urftodlf[udlf * 18 + m];
      frb = frtobr[frb * 18 + m];
      par = parityAfter(par, m);
      uul = urtoul[uul * 18 + m];
      ubdf = ubtodf[ubdf * 18 + m];
    }
    const udf = merge[uul * 336 + ubdf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(udf, udlf, frb, par);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, udf, udlf, frb, par, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, fl: number, tw: number, sl: number, last: number): void {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      // A phase-1 path ending in a phase-2 move is the same solution with
      // that move counted in phase 2 instead; skip the duplicate.
      if (dist1(fl, tw, sl) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, flip[fl * 18 + m], twist[tw * 18 + m], (frtobr[sl * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ---------------------------------------------------------------- orientations
// The phase-1 subgroup is tied to the U/D axis, so the same cube searched with
// a different face up explores a different tree and often finds a shorter
// solution. Seven orientations are tried: the identity and the six quarter and
// half turns that put another face up (tip forward, tip right, and their
// powers). A rotation is a 3x3 integer matrix on the facelet geometry below;
// the facelet permutation, the colour rename and the move map follow from it.
//
// Facelet geometry: each facelet has a 3D position and an outward normal.
// U is y=+1, D y=-1, F z=+1, B z=-1, R x=+1, L x=-1. Within a face the rows
// run as in the 54-letter string's net (U's bottom row touches F, D's top row
// touches F, R's left column touches F, L's right column touches F, B's left
// column touches R).

interface Vec { x: number; y: number; z: number }
function faceletGeom(): { pos: Vec; n: Vec }[] {
  const g: { pos: Vec; n: Vec }[] = [];
  for (let face = 0; face < 6; face++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        let pos: Vec;
        let n: Vec;
        if (face === 0) { n = { x: 0, y: 1, z: 0 }; pos = { x: c - 1, y: 1, z: r - 1 }; }
        else if (face === 1) { n = { x: 1, y: 0, z: 0 }; pos = { x: 1, y: 1 - r, z: 1 - c }; }
        else if (face === 2) { n = { x: 0, y: 0, z: 1 }; pos = { x: c - 1, y: 1 - r, z: 1 }; }
        else if (face === 3) { n = { x: 0, y: -1, z: 0 }; pos = { x: c - 1, y: -1, z: 1 - r }; }
        else if (face === 4) { n = { x: -1, y: 0, z: 0 }; pos = { x: -1, y: 1 - r, z: c - 1 }; }
        else { n = { x: 0, y: 0, z: -1 }; pos = { x: 1 - c, y: 1 - r, z: -1 }; }
        g.push({ pos, n });
      }
    }
  }
  return g;
}

type Mat = number[][]; // 3x3, rows
const matMul = (a: Mat, b: Mat): Mat =>
  a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
const matVec = (m: Mat, v: Vec): Vec => ({
  x: m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z,
  y: m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z,
  z: m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z,
});
const vkey = (v: Vec): string => `${v.x},${v.y},${v.z}`;

interface Orientation {
  // perm[i]: the facelet at old index i moves to new index perm[i]
  perm: number[];
  // rename[old colour]: the colour's new name, so centres read U,R,F,D,L,B again
  rename: Record<string, string>;
  // moveMap[face in the rotated frame]: the face to turn in the original frame
  moveMap: Record<string, string>;
}

function buildOrientations(): Orientation[] {
  const geom = faceletGeom();
  const byGeom = new Map<string, number>();
  geom.forEach((g, i) => byGeom.set(`${vkey(g.pos)}|${vkey(g.n)}`, i));
  const normals: Vec[] = [
    { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
    { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 },
  ];
  const normalIndex = new Map(normals.map((n, i) => [vkey(n), i]));
  // tip forward (top goes to the front) and tip right (top goes to the right)
  const rx: Mat = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
  const rz: Mat = [[0, -1, 0], [1, 0, 0], [0, 0, 1]];
  const id: Mat = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const mats: Mat[] = [id, rx, matMul(rx, rx), matMul(rx, matMul(rx, rx)), rz, matMul(rz, rz), matMul(rz, matMul(rz, rz))];
  return mats.map((m) => {
    const perm = new Array<number>(54);
    for (let i = 0; i < 54; i++) {
      const p2 = matVec(m, geom[i].pos);
      const n2 = matVec(m, geom[i].n);
      perm[i] = byGeom.get(`${vkey(p2)}|${vkey(n2)}`)!;
    }
    const rename: Record<string, string> = {};
    const moveMap: Record<string, string> = {};
    for (let f = 0; f < 6; f++) {
      const g = normalIndex.get(vkey(matVec(m, normals[f])))!;
      rename[FACES[f]] = FACES[g];
      moveMap[FACES[g]] = FACES[f];
    }
    return { perm, rename, moveMap };
  });
}

function rotateFacelets(s: string, o: Orientation): string {
  const moved = new Array<string>(54);
  for (let i = 0; i < 54; i++) moved[o.perm[i]] = s[i];
  return moved.map((ch) => o.rename[ch]).join('');
}

function mapMovesBack(moves: number[], o: Orientation): number[] {
  return moves.map((m) => {
    const face = o.moveMap[FACES[(m / 3) | 0]];
    return FACES.indexOf(face) * 3 + (m % 3);
  });
}

// ---------------------------------------------------------------- driver
function solveCube(facelets: string, orientations: Orientation[]): number[] {
  const original = Cube.fromFacelets(facelets);
  if (original === null) return [];
  let best: number[] | null = null;
  for (const o of orientations) {
    const rotated = Cube.fromFacelets(rotateFacelets(facelets, o));
    if (rotated === null) continue;
    const r = solve(rotated, NODES_PER_ORIENTATION);
    if (r.moves === null) continue;
    const back = mapMovesBack(r.moves, o);
    // Verify the mapped-back solution on the original cube before trusting it.
    const check = original.clone().apply(back);
    if (!check.isSolved()) continue;
    if (best === null || back.length < best.length) best = back;
  }
  if (best !== null) return best;
  // No orientation produced a verified solution (should not happen for a
  // 16-18 move scramble): fall back to a longer search on the cube as given,
  // and only return its moves if they verify too.
  const r = solve(original, NODES_PER_ORIENTATION * 4);
  if (r.moves !== null && original.clone().apply(r.moves).isSolved()) return r.moves;
  return [];
}

function main(): void {
  initTables();
  const orientations = buildOrientations();
  for (const id of readdirSync(INPUT_DIR).sort()) {
    const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const moves = solveCube(facelets, orientations);
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(MOVE_NAME).join(' ') + '\n');
  }
}

main();
