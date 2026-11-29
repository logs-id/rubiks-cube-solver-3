# Rubik's Cube Solver

A deterministic two-phase (Kociemba) solver for the make.fun
`rubiks-cube-solver-01` competition. It reads ten scrambled cubes from
`/input/i001..i010` (each `cube.txt` a 54-letter facelet string, Kociemba
order U,R,F,D,L,B) and writes one `solution.txt` per cube under `/output`,
moves whitespace-separated in the half-turn metric.

## How it works

- **Cubie model** with the six face turns as permutation/orientation tables,
  verified move-by-move against the kit's cube model.
- **Coordinates**: corner twist (3^7), edge flip (2^11), and the permutation
  coordinates URFtoDLF, URtoUL, UBtoDF, URtoDF (via a 336x336 merge table)
  and FRtoBR (slice position x slice permutation), each with a full move
  table and a BFS pruning table.
- **Two-phase search**: phase 1 reaches the subgroup `<U,D,R2,F2,L2,B2>`
  (all oriented, slice edges in the slice); phase 2 solves inside it.
  Both phases are depth-first with the pruning tables as admissible
  heuristics. The search keeps the shortest solution found within a fixed
  **node budget** and never reads the clock, so the output is a pure
  function of the input and identical on every run.
- **Seven whole-cube orientations** (identity, tip forward x1/x2/x3, tip
  right x1/x2/x3) are searched at 5,000,000 nodes each per cube; the
  shortest solution that replays to a solved cube on the original
  orientation wins. Every solution is verified by replay before it is
  written.

## Results (practice set, local grading)

| | score |
|---|---|
| This solver | **684,838** |
| House two-phase baseline | 564,967 |

Solution lengths on the practice set: 16, 19, 20, 20, 17, 20, 20, 19,
20, 20 moves. Runtime ~17s on this machine for all ten cubes (limit 60s),
fully deterministic — two runs produce byte-identical output.

## Run

```sh
node main.ts
```

`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override `/input` and `/output`
(the same convention as the kit's starter). Node 22+, standard library
only, no dependencies.
