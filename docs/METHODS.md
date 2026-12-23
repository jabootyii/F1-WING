# Methods and decisions

What the numbers mean, how they are computed, and which choices were made where the brief left room.

## Frames and units

| Item | Convention |
|---|---|
| Design frame | right handed; X aft from the rear axle (XR), Y to the driver's right, Z up |
| Stored lengths, angles | mm, degrees. Degrees become radians once, inside `placeLocal` |
| Graphics adapter | (X, Y, Z) mm → (X, Z, −Y)/1000 m, one proper rotation (`src/core/frames.ts`) |
| SI adapter | mm → m, used for every load (`src/core/units.ts`) |
| Onset flow | along +X, zero yaw |
| Downforce | −Fz, in N per metre of span for a section |

No other code re-maps axes or converts units.

## Seed and installed wing

`Strata-26-Seed.json` is imported as it stands and is the only source of RW-01. Its equation strings are documentation and are never evaluated; the same equations are typed functions in `src/geometry/section.ts`.

- u = (1 − cos(πi/N))/2
- camber(u) = −4 m c u(1−u)
- half thickness(u) = 5tc(0.2969√u − 0.1260u − 0.3516u² + 0.2843u³ − 0.1036u⁴), closed trailing edge
- rise(Y) = tip rise · (Y/575)²

The raw seed stays untrimmed for regression. The installed wing trims the profiles against the endplates and applies the 3 mm motion cut between |Y| 531 and 534 mm.

## Editing model

- Span variation is a cubic Hermite through three stations (left tip, centre, right tip) with stored slopes. Centre dip is one value on a spine that all three profiles share, so their mutual gaps are unaffected by it. Tips have zero dip and zero slope there.
- Documents are immutable. A command returns a new document, or the same object when nothing changed. Undo restores the earlier object itself, so hashes and cached solutions match exactly.
- The design hash covers the authored document. The shape hash covers evaluated coordinates. Solver results are keyed by solver version, panel count and section coordinates.
- "Keep downstream slots" moves later flaps with the trailing edge being edited. With it off, only the edited element moves and the slot is allowed to change.

## Motion

Corner → Straight rotates the inboard flap group by −10° in the XR,Z plane about XR 583, Z 834. In the seed's sign, positive takes +XR toward +Z. The pose is always evaluated from Corner coordinates, so it cannot drift. The animation lasts 350 ms and is display only. Solves use the two static endpoints.

## Section solver (`section-1.0.0`)

Steady, incompressible, inviscid, two-dimensional flow in an unbounded plane.

- Hess–Smith panels: one constant source strength per panel, one constant vortex strength per contour.
- Equations: zero normal velocity at each panel midpoint, and equal tangential speed at the two trailing-edge panels of each contour (Kutta).
- All three contours are in **one** matrix, solved by LU with partial pivoting in a Web Worker. Isolated solutions are never superposed, so a flap edit reaches its neighbours through the solve.
- Cp = 1 − (V/U)². Load per element = ∮ −Cp n ds · ½ρU², with ρ = 1.225 kg/m³ and U = km/h ÷ 3.6.
- Coefficient reference: 451 mm, the summed RW-01 chords. It stays fixed when chords are edited.
- Every solve re-evaluates penetration and Kutta residuals, and compares the pressure integral with Kutta–Joukowski.
- **Numerical spread** = |C(N) − C(N/2)| / |C(N)|. It measures discretisation only. It says nothing about viscosity, 3D effects or accuracy against a real wing.
- Cuts through a pylon, pivot or endplate are refused with a reason and the nearest clean station. The method has no model for those solids.
- The Cp field and streamlines are evaluated from the same solution. Streamlines use an adaptive integrator. Tracer motion is slowed for viewing and the factor is shown.

What it cannot show: drag, boundary layers, separation and stall, slot viscous effects, tip vortices, endplate or car influence, ground effect, and total wing load. Downforce per metre must not be multiplied by the span to estimate a wing.

## Checks against exact solutions

| Case | Result |
|---|---|
| Kármán–Trefftz section, rms Cp error at 64/128/256/512 panels | 2.89e-2, 1.48e-2, 7.28e-3, 3.55e-3 |
| Same, lift error | −1.078, −0.464, −0.189, −0.075 % |
| Two close cylinders against the method of images, side by side, max speed error | 4.54e-2 → 1.16e-2 under refinement |
| Same, in tandem | 7.79e-3 → 1.97e-3 |
| Symmetric section at zero incidence, lift coefficient | 7.3e-15 |
| Thin-section lift slope | 6.496 per radian, 1.034 × 2π |

The panel-count study for RW-01 is in `docs/evidence/convergence.csv`.

## Rules data

Envelope and slot limits are the figures transcribed in the brief and the seed (FIA 2026 Section C Issue 21). The FIA document could not be opened from the build environment, so they were **not checked against the source text**. Guide is a design aid and does not establish legality. Limits apply in Corner pose, to the profiles only.

## Rendering

- Display meshes and analysis cuts come from the same evaluated surface. Measured deviation from the exact section is at most 0.0185 mm.
- Frames are drawn only when something changes. A still view is refined with a fixed number of samples and then drawing stops.
- With software rendering, moving frames use lower resolution and refresh shadows less often while a shape is dragged.
- In low views from behind, reflections are lifted by up to 2.3× so the slots are readable. This is lighting only.

## Extension points for later stages

- `src/parts/registry.ts`: a part supplies `tessellate`, `cut`, `patch`, `signature`, group and span. A new fixed part registers without edits to the wing editor, renderer or solver (covered by a test).
- `src/solver/protocol.ts` separates requests, results and transport. A run manifest records scope (`section-2d`), solver version, hashes, pose, station and reference length, so a later full-car result cannot be mistaken for a section.
- `designToSI` is the single exit for CFD geometry.

## Versions

Node ≥ 20.19 (built and tested on 22.24.0), three 0.188, React 19.3, Vite 8.4, TypeScript 7.1, Vitest 5.1, Playwright 1.63.0 (pinned to match the installed Chromium).
