# Strata

A local editor for original rear wings, with a coupled two-dimensional section solver. Stages 00 to 02 of `Strata-26-Master.md` are built. A wing can be drawn from nothing, given a moving flap group, compared in Corner and Straight, and exported, all in the browser.

The section result is inviscid 2D flow through one cut. It is not a wing, car or CFD result.

## Run

```bash
npm install
npm run dev
```

Open the address Vite prints, normally http://localhost:5173. For the production build:

```bash
npm run build && npm run preview
```

That serves http://localhost:4173.

## Use

1. **New wing** starts from Blank, Single element, RW-01, Spoon, Low drag or High downforce. The design you had open stays in **My designs**.
2. In Blank, draw the first chord on the sheet or type its size. Then use **Add a part** (+) for flaps, endplates, mounts, a hinge and a Gurney.
3. The load of the selected cut is always shown at the top left. **Compare modes** puts Corner and Straight side by side.

| Action | How |
|---|---|
| Orbit, pan, zoom | drag, Shift-drag or right-drag, wheel |
| Select a part, isolate it | click, double-click |
| Shape a part, its section, its span | Select and shape, Section curves, Span stations in the left bar |
| Hinge, endpoints, clearance, presets | Mechanism in the left bar |
| Fine movement, cancel a drag | hold Shift, press Escape |
| Undo, redo, save a version | Ctrl/⌘ Z, Shift Ctrl/⌘ Z, Ctrl/⌘ S |
| Views | 1 Top, 2 Side, 3 Rear, 4 Hero, F Fit |
| Export | click the design's name: JSON, GLB for viewing, tagged surfaces for meshing |

Designs save themselves in this browser, at this address. Another browser, or another port, has its own list. Clearing site data deletes them, so export a copy of anything that matters.

## Check

```bash
npm test
```

```bash
npm run test:e2e
```

`npm run bench`, `npm run evidence`, `npm run convergence` and `npm run measure` rewrite the files in `docs/evidence`. Build first for the first two.

## Documents

- `docs/STATUS.md`: what is verified, measured and missing
- `docs/METHODS.md`: units, equations, decisions
- `docs/ROADMAP.md`: stages, and the stored Stage 03 work order
- `Strata-26-Master.md`, `Strata-26-Seed.json`: the brief and seed, unmodified
