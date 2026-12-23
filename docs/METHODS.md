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

- Span variation is a cubic Hermite through any number of stations with stored values and slopes. Inserting a station splits the cubic, so the surface does not move. Centre dip is one value on a spine that all profiles share, so their mutual gaps are unaffected by it.
- An edit at a station moves the surface only between its two neighbours. A region edit adds a smooth bump of chosen centre, width and falloff, and the affected span is drawn on the wing.
- "Smooth here" picks slopes that keep curvature continuous, limited so the curve cannot overshoot its stations. The display marks stations where slope or curvature jumps.
- Linked sides edit together. Breaking the link changes no surface; "Mirror" copies one side over the other.
- Documents are immutable. A command returns a new document, or the same object when nothing changed. Undo restores the earlier object itself, so hashes and cached solutions match exactly.
- The design hash covers the authored document. The shape hash covers evaluated coordinates. Solver results are keyed by solver version, panel count and section coordinates.
- "Keep downstream slots" moves later flaps with the trailing edge being edited. With it off, only the edited element moves and the slot is allowed to change.

- Invalid drafts are kept. Shapes that cross, thin out or collide are kept, marked on the wing and listed with a fix. Only the actions that cannot work with them, such as a solve, are blocked.

## Sections

Two kinds, chosen per element.

- **Seed sections** use the closed RW-01 equations below. RW-01 stays in this form.
- **Drawn sections** are two chains of cubic Bézier curves, upper and lower, two pieces each, joined with a common tangent at one movable point per side. The nose is one curve through both surfaces with an equal radius on each side, and the trailing edge is closed. Fifteen numbers per station describe a section, all as fractions of chord, so chord changes scale the shape.
- Thickness, camber, their positions, nose radius and trailing-edge angle are measured from the drawn curves. Typing one solves for the curve that has it.
- "Edit as curves" fits a seed section. The largest deviation on RW-01 is 0.056 mm. The original stays in the undo history and in the built-in template.

The surface continuity across the span therefore comes from the same Hermite rule for every section number.

## Slots

Gap is the smallest distance between two contours, not a vertical distance. Overlap is how far the upstream trailing edge reaches past the downstream nose along XR. Typing either moves the downstream element, and all elements behind it, until both values hold at every station. If no position gives both, the editor says so and changes nothing.

## Motion

The moving group turns as one rigid body about one transverse axis. It always consists of the last elements in the stack; the mainplane never moves. Hinge ribs and a Gurney on a moving element turn with it. Ends outboard of |Y| 534 mm stay fixed. Both endpoints are stored angles, and a pose is always evaluated from Corner coordinates, so it cannot drift. In the seed's sign, positive takes +XR toward +Z. RW-01 keeps −10° about XR 583, Z 834. That angle is a choice in the seed, not a rule. The animation is display only, and solves use the two static endpoints.

**Swept volume.** With a transverse axis every point stays in its own Y plane, so the check runs plane by plane (centre, stations, supports, pivots and evenly spaced planes, 9 to 11 in the templates). In each plane it advances by the angle that the present clearance makes safe, g/R for clearance g and largest radius R, so no angle is skipped. It is exact for the sampled planes and polylines, not between them. First contact is refined to 0.05 mm.

**Larger opening** turns the group until the first slot is 60 mm, and moves the hinge aft when turning about the old one cannot reach that. **High rotation** is an original Sandbox design: a grid search places the hinge where the group can roll through 178° with the most clearance, and the profiles come to rest inverted above the mainplane. Neither preset scales the model. Neither implies approval, strength or any transient flow.

## Section solver (`section-1.0.0`)

Steady, incompressible, inviscid, two-dimensional flow in an unbounded plane.

- Hess–Smith panels: one constant source strength per panel, one constant vortex strength per contour.
- Equations: zero normal velocity at each panel midpoint, and equal tangential speed at the two trailing-edge panels of each contour (Kutta).
- All three contours are in **one** matrix, solved by LU with partial pivoting in a Web Worker. Isolated solutions are never superposed, so a flap edit reaches its neighbours through the solve.
- Cp = 1 − (V/U)². Load per element = ∮ −Cp n ds · ½ρU², with ρ = 1.225 kg/m³ and U = km/h ÷ 3.6.
- Coefficient reference: 451 mm, the summed RW-01 chords. It stays fixed when chords are edited.
- Every solve re-evaluates penetration and Kutta residuals, and compares the pressure integral with Kutta–Joukowski.
- **Numerical spread** = |C(N) − C(N/2)| / |C(N)|. It measures discretisation only. It says nothing about viscosity, 3D effects or accuracy against a real wing.
- **Kutta limit.** If any trailing edge points more than 80° away from the outflow, no load is calculated. The 80° is chosen here. It blocks the inverted end of High rotation.
- **Doubtful loads.** If the suction peak is stronger than Cp −7, the load carries a warning that real flow would probably separate. The −7 is a screening value chosen here. It does not predict stall, and its absence does not prove attached flow.
- A section solves on its own shortly after a committed edit or position change. The old value is removed from the screen first. Every answer is matched to the design, station, position and panel count that asked for it.
- Cuts through a pylon, pivot or endplate are refused with a reason and the nearest clean station. The method has no model for those solids.
- The Cp field and streamlines are evaluated from the same solution. Streamlines use an adaptive integrator. Tracer motion is slowed for viewing and the factor is shown.

### Load arrow and comparison

- The arrow starts at the centre of pressure and is 10 mm long in model scale for every 100 N/m, in every view and design. An arrow that would leave the view is shortened and carries a break mark.
- Compare modes freezes the design, station, speed, density and panel count. Both sides use one camera, one set of streamline seeds, and fixed scales: speed 0 to 2.5 times the free stream, Cp −2 to 1. Values beyond them take the end colour, and the legend says so.
- A percentage is given only when the first load exceeds 2 % of ½ρU² times the reference length. Otherwise it reads n/a.
- Pressure curves use each element's own chord coordinate, from its nose to its trailing edge.

### Limits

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

## Analysis export

"Export surfaces" writes one archive: tagged STL files in metres for Corner and Straight, a manifest for each, and the design. Solids are named by part and patch. Each is a closed, consistently oriented mesh, checked by edge count and signed volume at export. Profiles continue 1.2 mm into the endplates, and supports reach into the parts they hold, so solids overlap on purpose instead of sharing faces, and the mesher has to unite them. Display-only fasteners are left out and listed as omitted. The manifest carries the design and shape hashes, hinge, angle and any open defects, so a later flow case can be tied to its geometry. GLB export is for viewing.

## Storage

Designs, versions and recovery points are kept in IndexedDB for this browser and address. Saving waits for the transaction to complete before "Saved" appears. Each project has a revision number: if another tab stored a newer one, this tab's work becomes a separate project. Recovery points are taken automatically and the latest 20 per project are kept. Stage 01 designs are migrated on first start and the old record is left in place.

## Rules data

Envelope and slot limits are the figures transcribed in the brief and the seed (FIA 2026 Section C Issue 21). The FIA document could not be opened from the build environment, so they were **not checked against the source text**. Guide is a design aid and does not establish legality. Limits apply in Corner pose, to the profiles only. Slot limits are checked with the smallest-distance measure at sampled stations, an approximation of a spherical gauge. The brief names the endplate and pylon volumes (31 and 32) without dimensions, so the app shows them as not checked.

## Rendering

- Display meshes, section cuts and exported solids come from the same evaluated surface. Measured deviation from the exact section is at most 0.0185 mm.
- Frames are drawn only when something changes. A still view is refined with a fixed number of samples and then drawing stops.
- With software rendering, moving frames use lower resolution and refresh shadows less often while a shape is dragged.
- In low views from behind, reflections are lifted by up to 2.3× so the slots are readable. This is lighting only.

## Extension points for later stages

- `src/parts/registry.ts`: a part supplies `tessellate`, `cut`, `patch`, `signature`, group and span. A new fixed part registers without edits to the wing editor, renderer or solver (covered by a test).
- `src/solver/protocol.ts` separates requests, results and transport. A run manifest records scope (`section-2d`), solver version, hashes, pose, station and reference length, so a later full-car result cannot be mistaken for a section.
- `designToSI` is the single exit for CFD geometry.

## Versions

Node ≥ 20.19 (built and tested on 22.24.0), three 0.188, React 19.3, Vite 8.4, TypeScript 7.1, Vitest 5.1, Playwright 1.63.0 (pinned to match the installed Chromium).
