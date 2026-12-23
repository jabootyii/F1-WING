# Strata

A local editor for a three-element 2026-style rear wing, with a coupled two-dimensional section preview. Stages 00 and 01 of `Strata-26-Master.md` are built.

The section preview is inviscid 2D flow through one cut. It is not a wing, car or CFD result.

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

| Action | How |
|---|---|
| Orbit, pan, zoom | drag, Shift-drag or right-drag, wheel |
| Select a part, isolate it | click, double-click |
| Shape | drag a handle; hold Shift for fine movement; Escape cancels |
| Undo, redo, save a version | Ctrl/⌘ Z, Shift Ctrl/⌘ Z, Ctrl/⌘ S |
| Views | 1 Top, 2 Side, 3 Rear, 4 Hero, F Fit |
| Pause tracers | Space, in Section |

Designs autosave in the browser. Named versions, JSON import and export are in the project menu.

## Check

```bash
npm test
```

```bash
npm run test:e2e
```

`npm run bench`, `npm run evidence` and `npm run convergence` rewrite the files in `docs/evidence`. Build first for the first two.

## Documents

- `docs/STATUS.md`: what is verified, measured and missing
- `docs/METHODS.md`: units, equations, decisions
- `Strata-26-Master.md`, `Strata-26-Seed.json`: the brief and seed, unmodified
