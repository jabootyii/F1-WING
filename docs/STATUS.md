# Status

**Stage 01, Editable wing: complete and waiting for owner review.** Stage 02 has not been started.

Last full check: 23 December 2026, Linux container, 4 cores, no GPU. Every rendering figure below is **software rasterisation (SwiftShader)**.

## Gates

| Gate | Outcome | Evidence |
|---|---|---|
| 00 · Trailing edges within 0.02 mm | Passed, worst error 5.6e-7 mm | `tests/seed.test.ts` |
| 00 · Both centreline gaps 10 mm within 0.02 mm | Passed, 10.0000 and 10.0000 mm | `tests/seed.test.ts` |
| 00 · Trimmed profiles inside the envelope | Passed, 547,722 samples, least clearance 4.117 mm | `tests/seed.test.ts` |
| 00 · JSON and SI round trips | Passed | `tests/model.test.ts` |
| 01 · Hero, rear and section views, direct handles, numeric input | Passed | `e2e/design.spec.ts`, `01`, `02`, `04` |
| 01 · 5 mm centre edit, tips fixed, shared by three profiles | Passed | `tests/model.test.ts` |
| 01 · Independent flap edit | Passed | `tests/model.test.ts` |
| 01 · Flap edit changes the neighbours' solution | Passed, see below | `tests/coupling.test.ts`, `e2e/section.spec.ts`, `06`, `07` |
| 01 · Undo restores the original result | Passed, identical pressures | `tests/coupling.test.ts`, `e2e/section.spec.ts` |
| 01 · Saved design survives reload | Passed | `e2e/design.spec.ts` |
| 01 · Corner to Straight, slot 1 from 10.00 to 34.15 mm, slot 2 stays 10.00 mm | Passed | `tests/seed.test.ts`, `e2e/design.spec.ts`, `03` |
| 01 · Section solver checks | Passed | `tests/panel.test.ts`, `tests/verification.test.ts`, `convergence.csv` |
| 01 · Frame rate on a real GPU | **Not measured**, no GPU here | |
| Limits checked against the FIA text | **Blocked**, document unreachable from here | |

Numbered images are in `docs/evidence`.

### Neighbour check

Flap 2 incidence 13° → 18°, nothing else edited. Centre section, Corner, 180 km/h, 192 panels per contour.

| | Before, N/m | After, N/m | Largest Cp change |
|---|---|---|---|
| Mainplane (shape unchanged) | 624.2 | 720.2 | 2.187 |
| Flap 1 (shape unchanged) | 175.1 | 204.1 | 0.282 |
| Flap 2 (edited) | 75.6 | 119.4 | |
| Section | 874.9 | 1043.7 | |

The numerical spread is ±0.74 % before and ±0.71 % after.

### Centre dip of 5 mm

| Distance from centre, mm | 0 | 50 | 100 | 200 | 300 | 400 | 500 | 575 |
|---|---|---|---|---|---|---|---|---|
| Drop, mm | 5.000 | 4.893 | 4.599 | 3.606 | 2.337 | 1.108 | 0.233 | 0.000 |

## Test results

| Suite | Command | Result |
|---|---|---|
| Unit, geometry and solver | `npm test` | 59 of 59 passed, 6 s |
| Browser, real pointer and keyboard | `npm run test:e2e` | 26 of 26 passed, 1.3 min |
| Types | `npm run typecheck` | no errors |

Layouts checked at 1440×900, 1280×800 and 1024×700.

## Measurements

`npm run bench`, 1440×900 at 1×, Intel Xeon 2.10 GHz, SwiftShader. Raw data: `docs/evidence/bench.json`. Sample counts are small, so read each p95 as close to the maximum.

| | Median | p95 | Samples |
|---|---|---|---|
| Frame while orbiting | 150 ms | 167 ms | 34 |
| Frame while dragging a handle | 300 ms | 400 ms | 38 |
| Geometry rebuild during a drag | 18.6 ms | 28.0 ms | 14 |
| Full-quality geometry rebuild | 59.3 ms | 65.1 ms | 6 |
| Coupled solve, 576 panels | 144 ms | 197 ms | 6 |
| Streamlines | 167 ms | 204 ms | 6 |
| Cp field | 399 ms | 424 ms | 6 |
| Edit to complete flow picture | 1.75 s | 1.77 s | 6 |

- Triangles at full quality: 213,244.
- Idle for 4 s: 0 frames drawn, 0.03 % main-thread load.
- Memory over 40 further edits: 8.3 → 8.4 MB of script heap, with 23 geometries and 13 textures before and after. An earlier 150-edit run went from 8.8 to 8.9 MB.
- Corner to Straight: 350 ms clock, 519 ms observed here.

About 7 frames per second when orbiting and 3 when dragging is slow. It shows nothing about a GPU. To measure one, run `STRATA_GPU=1 npm run bench` on a desktop; that mode has not been exercised.

## Known limits

- The section preview is inviscid and 2D. It gives no drag, stall, tip vortex, endplate, car or whole-wing load. High suction peaks such as Cp −7.6 at the nose would probably not survive in real flow.
- Stations near pylons, pivots and endplates cannot be solved and are refused with a reason.
- Endplates, pylons and pivots are visible and selectable but not editable.
- Three span stations only. No station insertion, free curves, asymmetric editing tools or blank start.
- Parts overlap as separate closed solids. They are not merged, so there is no export for CFD yet.
- JSON is the only design export; section pressures export as CSV.
- Guide covers the profile envelope and slot size only, using limits transcribed in the brief.
- No car, 3D wind tunnel, wake or driving mode. Their controls are not shown.
- Tested in Chromium only.

## Next task

Stage 02, Complete modeling, after the owner approves the visuals and handling.
