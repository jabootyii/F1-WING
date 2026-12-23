# Status

**Stage 02 revision (02A, 02B, 02C): built and waiting for owner review.** Stage 03 has not been started. Its work order is stored in `ROADMAP.md`.

Last full check: 23 December 2026, Linux container, 4 cores, no GPU. Every rendering figure below is **software rasterisation (SwiftShader)**.

## What was wrong with the two positions

The Stage 01 build was reproduced first: Y 0, 180 km/h, 1.225 kg/m³, stored angles, 192 panels per contour.

| Step | Finding |
|---|---|
| Coordinates, pose transform, request, cache key | Correct. The flaps turned, the two positions had different keys, and Corner came back bit for bit |
| Pressures and load | Correct. 874.9 N/m in Corner, 350.9 N/m in Straight, 60 % less |
| Masks and field | Correct. No stale result and no invalid value |
| **Display** | **At fault.** Design never solved, so it showed no load. In Section the pressure axis and the element bars were rescaled for each result, so a large and a small load looked alike. There was no speed picture, no outline of the other position and no side-by-side view. The default camera foreshortened the opening |

The app now solves on its own, shows the load in Design and Section, uses fixed scales, and has a linked comparison.

### The two positions, RW-01 at Y 0

| | Corner | Straight | Change |
|---|---|---|---|
| First slot, mm | 10.00 | 34.15 | +24.15 |
| Second slot, mm | 10.00 | 10.00 | 0.00 |
| Mainplane, N/m | 624.2 | 282.0 | −54.8 % |
| Flap 1, N/m | 175.1 | 34.5 | −80.3 % |
| Flap 2, N/m | 75.6 | 34.4 | −54.5 % |
| **Section downforce, N/m** | **874.9** | **350.9** | **−524.0, −59.9 %** |
| Lowest Cp | −5.54 | −1.49 | |

Against the owner's independent calculation at 512 panels per element:

| Position | This app, 512 panels | Independent, 512 panels | Difference |
|---|---|---|---|
| Corner | 878.8 N/m | about 879 N/m | within rounding |
| Straight | 353.2 N/m | about 353 N/m | within rounding |

The interactive 192-panel values are 0.4 % and 0.7 % lower. `evidence/convergence.csv` holds the series from 64 to 512 panels. The independent values are not used anywhere in the program.

## Templates, measured

180 km/h, 1.225 kg/m³, 192 panels per contour, section downforce in N/m. Slots are listed front to back. Values at 512 panels and per element are in `evidence/templates.csv`. The exact cuts are drawn in `evidence/cuts.svg`.

| Template | Cut | Corner | Straight | Slots in Corner, mm | Slots in Straight, mm |
|---|---|---|---|---|---|
| RW-01 | centre, Y 0 | 874.9 | 350.9 | 10.00 / 10.00 | 34.15 / 10.00 |
| Spoon | centre, Y 0 | 1542.8 | 867.9 | 10.40 / 10.00 | 31.22 / 10.00 |
| | shoulder, Y 300 | 1355.0 | 715.0 | 10.03 / 9.86 | 31.30 / 9.86 |
| | tip, Y 520 | 983.3 | 425.6 | 9.52 / 9.57 | 32.83 / 9.57 |
| High downforce | centre, Y 0 | 1656.7 | 843.4 | 10.50 / 10.00 | 39.96 / 10.00 |
| | shoulder, Y 300 | 1651.7 | 842.5 | 10.38 / 9.94 | 39.76 / 9.94 |
| | tip, Y 520 | 1225.7 | 497.2 | 9.75 / 9.64 | 40.06 / 9.64 |
| Low drag | centre, Y 0 | 539.2 | 277.4 | 10.00 | 15.56 |
| | shoulder, Y 300 | 511.7 | 257.3 | 9.84 | 15.90 |
| | tip, Y 520 | 391.0 | 168.6 | 9.47 | 17.22 |
| Single element | any | 277.5 | no moving part | none | none |

These are loads of single cuts in inviscid 2D flow. They do not add up to a wing load. "Low drag" and "High downforce" name intentions: drag has not been measured for any of them.

### Mechanisms

From `evidence/travel.csv`. Every travel is clear, and every design has closed solids and no open defect.

| Template | As supplied | Larger opening | High rotation, 178° |
|---|---|---|---|
| RW-01 | 10.0° | 21.5°, same hinge | hinge XR 517, Z 866, least clearance 9.68 mm |
| Spoon | 12.0° | 30.0°, same hinge | hinge XR 474, Z 909, 9.51 mm |
| High downforce | 14.0° | 24.5°, same hinge | hinge XR 468, Z 921, 9.72 mm |
| Low drag | 8.0° | 45.0°, hinge moved to XR 532, Z 810 | hinge XR 485, Z 862, 9.46 mm |

**A wider slot is not automatically a good Straight position.** With the larger opening the flaps of RW-01 point well below the flow. The solver then gives −180 N/m, which is lift, with a suction peak of Cp −19 on flap 1. Low drag reaches −664 N/m and Cp −63. Attached flow would not survive that, so the app marks both loads as unreliable. After High rotation no 2D load is calculated.

## Gates

| Gate | Outcome | Evidence |
|---|---|---|
| 02A · Coordinates to number on screen, Corner to Straight and back | Passed | `tests/modes.test.ts`, `e2e/modes.spec.ts` |
| 02A · Persistent readout, arrow, automatic solve, unsupported cuts | Passed | `e2e/modes.spec.ts`, `02`, `03` |
| 02A · Compare modes on shared scales | Passed | `e2e/modes.spec.ts`, `04`, `05` |
| 02B · Blank browser to exported wing without a file | Passed | `e2e/build.spec.ts`, `06-build-1` to `6` |
| 02B · Straight, spoon and asymmetric designs made in the interface, stored and reopened | Passed | `e2e/build.spec.ts` |
| 02B · Section and span editors, one undo step per gesture | Passed | `tests/shape.test.ts`, `e2e/build.spec.ts`, `07`, `08` |
| 02B · Station edit leaves other cuts alone | Passed, same result key | `e2e/build.spec.ts` |
| 02B · Refused save, second tab, deleted design, Stage 01 saves | Passed | `tests/projects.test.ts`, `e2e/build.spec.ts` |
| 02C · Two original multi-element templates (three supplied) | Passed | `templates.csv`, `cuts.svg`, `09` to `12` |
| 02C · Clearance through the whole travel, first contact, repair | Passed | `tests/modes.test.ts`, `e2e/modes.spec.ts`, `13` |
| 02C · High rotation blocks the 2D load | Passed | `e2e/modes.spec.ts`, `14` |
| 02 · Export agrees with the editor, closed solids | Passed | `tests/build.test.ts`, `e2e/build.spec.ts` |
| 02 · Guide diagnostics | Partly. Endplate and pylon volumes have no dimensions in the brief and read "not checked" | `tests/seed.test.ts` |
| 01 · Frame rate on a real GPU | **Not measured**, no GPU here | |
| Limits checked against the FIA text | **Blocked**, document unreachable from here | |

Numbered images are in `docs/evidence`. `01` sets the original build beside this one at the same operating point.

## Defects found and fixed in this revision

From Stage 01:

- Design showed no load, and Section rescaled its pressure axis and load bars per result, which hid the difference between the positions.
- Refusals from the solver named parts by internal id. They now use the names on screen and say what to do.

Introduced while building Stage 02 and caught before this handoff:

- The load arrow's overlay covered the model and swallowed clicks and orbit drags. The browser suite found it.
- The first drawn mainplane was not selected, so its editor opened on nothing.
- Fast strokes lost points while sketching a curve or drawing the first chord.
- Smoothing a station could leave a curvature jump at its neighbours.
- With High rotation the flaps swung behind the readout. The side view now frames the whole travel, and stays fixed between the positions.
- Results that attached flow could not produce were shown without a caution. They now carry one, with the direction of incidence that helps.

## Test results

| Suite | Command | Result |
|---|---|---|
| Unit, geometry, solver, storage | `npm test` | 122 of 122 passed, 33 s |
| Browser, real pointer and keyboard | `npm run test:e2e` | 50 of 50 passed, run file by file, about 3.5 min |
| Types and build | `npm run build` | no errors |

The 59 Stage 01 unit tests are unchanged and pass. The 26 Stage 01 browser tests pass after their labels were updated for the new interface. One of them had timed the animation by wall clock, which depended on software frame rate, and now checks the clock itself. Layouts were checked at 1440×900, 1280×800 and 1024×700. The meshes were also looked at as wireframes: regular grids, no folds or gaps. The flat endplate faces use long thin triangles, which a mesher has to rebuild.

## Measurements

`npm run bench`, 1440×900 at 1×, Intel Xeon 2.10 GHz, SwiftShader. Raw data: `docs/evidence/bench.json`. The Stage 01 build was measured again straight afterwards on the same machine, because the machine was slower than on the day of the first report. Sample counts are small, so read the differences as noise unless they are large.

| | Median now | p95 now | Stage 01 median, same day | Samples |
|---|---|---|---|---|
| Frame while orbiting | 167 ms | 233 ms | 200 ms | 30 |
| Frame while dragging a handle | 367 ms | 500 ms | 467 ms | 37 |
| Geometry rebuild during a drag | 22.8 ms | 31.7 ms | 31.0 ms | 14 |
| Full-quality geometry rebuild | 71.0 ms | 82.5 ms | 77.4 ms | 6 |
| Coupled solve, 576 panels | 180 ms | 269 ms | 245 ms | 6 |
| Streamlines | 260 ms | 289 ms | 293 ms | 6 |
| Cp field | 546 ms | 669 ms | 665 ms | 6 |
| Edit to complete flow picture | 2.42 s | 2.71 s | 2.81 s | 6 |

- Position switch in Design, from the click to the new load on screen: 639 ms for the first Straight solve, about 377 ms when the result is already known.
- Idle for 4 s: 0 frames drawn, 0.03 % main-thread load.
- Memory over 40 edits: 9.2 → 9.3 MB of script heap, 23 geometries before and after.
- The movement between the positions follows a 350 ms clock. No position short of the end is drawn after 400 ms, but slow software frames can show the end later.

These frame rates are low because there is no GPU here. They say nothing about one. To measure one, run `STRATA_GPU=1 npm run bench` on a desktop; that mode has not been exercised.

## Known limits

- The section result is inviscid and 2D. It gives no drag, stall, tip vortex, endplate effect, car or whole-wing load. The warning for strong suction peaks is a screening value, not a stall prediction.
- Cuts near pylons, pivots, endplates and a Gurney cannot be solved and are refused with a reason.
- The travel check is exact in its sampled planes. A thin feature between two planes could be missed.
- Exported solids overlap by design and must be united in the mesher. No mesh has been built from them yet.
- At most eight elements. Guide accepts three.
- Designs live in one browser at one address. Clearing site data deletes them, so export a copy of anything that matters.
- Tested in Chromium only, with a mouse and keyboard. Touch has not been tested.
- No car, 3D wind tunnel, wake or driving mode. Their controls are not shown.

## Next task

Owner review of this revision. After that, the Stage 03 work order in `ROADMAP.md`.
