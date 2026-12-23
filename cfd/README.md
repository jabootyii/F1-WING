# Time histories for the Tunnel view

The application plays one stored, time-resolved 2D run. It ships in `public/fields` and needs no solver. This folder holds everything used to compute it, so it can be repeated or replaced.

```bash
npm run cfd:preflight
```

reports what is missing on this machine. OpenFOAM v2412 and gmsh were used. Everything else works without them.

## Repeat the shipped run

Lengths are divided by the 451 mm reference chord and speeds by the inlet speed. One time unit is one chord length of inlet flow.

```bash
npm run cfd:case -- --out runs/re20000 --re 20000 --end 28.03 --record 16 --until 18 --every 0.02
```

```bash
RANKS=3 npm run cfd:run -- runs/re20000
```

`runs/` is ignored by Git. A second directory after the first gives a finished case to start from. The shipped run was started from a developed state at Reynolds number 30,000 instead of from rest, which shortens the start-up. That state came from a chain of runs at 5,000, 10,000 and 30,000. From rest, look at the force history and move `--record` later if the shedding is still growing.

Three sensitivity cases start from the finished run. A fourth puts the state of the larger domain back on the original one, to separate the effect of the boundaries from that of the start:

```bash
npm run cfd:case -- --out runs/fine --re 20000 --end 6.03 --record 99 --until 99 --refine 1.414 --dt 0.0007
npm run cfd:case -- --out runs/step --re 20000 --end 8.03 --record 99 --until 99 --dt 0.0005
npm run cfd:case -- --out runs/domain --re 20000 --end 12.03 --record 99 --until 99 --upstream 12.8 --downstream 22.4 --side 12.8
npm run cfd:case -- --out runs/start --re 20000 --end 8.03 --record 99 --until 99
for c in fine step domain; do RANKS=3 npm run cfd:run -- runs/$c runs/re20000; done
RANKS=3 npm run cfd:run -- runs/start runs/domain
```

Then pack what the browser reads:

```bash
npm run cfd:pack -- --case runs/re20000 --id rw01-corner-re20000 --from 16 --average-from 12 --fine runs/fine --step runs/step --domain runs/domain --start runs/start --others-from 3
```

The shipped run was computed to t* 18, its state copied, and continued to 28 with unchanged settings. The other cases started from the state at 18. On a 2.1 GHz Xeon with other work going on, the main run took 20 minutes on three cores to 18 and 33 minutes on one core to 28. The finer grid took 20 minutes and the half time step 28 minutes on three cores.

Packing rewrites `public/fields/<id>`, `public/fields/index.json` and the raw values in `tests/fixtures`. Run `npm test` afterwards.

## Files

| File | Purpose |
|---|---|
| `case.ts` | Writes mesh input and solver settings from the evaluated section, the same geometry the browser uses |
| `run.sh` | Meshes, checks, optionally starts from another state, solves. Stops at the first failure |
| `pack.ts` | Interpolates inside the solver cells to regular grids, checks them against raw cells, writes the manifest |
| `preflight.sh` | Lists the tools it finds |

Meshes and raw fields stay outside Git. The packed run is a derived slice, a few megabytes.

## Manifest `strata-field/1`

`public/fields/<id>/manifest.json` states what the numbers are and where they belong. The viewer refuses a run when any of these is missing or does not fit.

| Group | Content |
|---|---|
| `geometry` | Frozen design, shape hash, hash of the evaluated cut, position, hinge angle, station, gaps |
| `plane` | Frame, units, span coordinate and the nested regular grids |
| `velocity` | Components, scaling, encoding and the value that marks a node without data |
| `inlet`, `boundaries` | Speed 1, direction, Reynolds number, reference length, domain and conditions |
| `time` | Time and step of every snapshot, time step, excluded start-up |
| `solver`, `mesh` | Name, version, algorithm, schemes, tolerances, cells, cells across the slots, mesh quality |
| `diagnostics` | Net flow and continuity history, Courant number, forces, sensitivity runs, comparison with raw cells |
| `limits` | What the run does not show, in plain words |
| `files` | Frame file, byte ranges and SHA-256 |

Each frame holds both velocity components as integers of 0.002 times the inlet speed, stored as differences along each row and compressed separately. The viewer rebuilds the outline from the frozen design, checks the hash of the cut, and checks that the solids in the file are where the outline has them.
