# Roadmap

The master plan is `Strata-26-Master.md`. This file holds work orders that amend it. Stage status is in `STATUS.md`.

| Stage | State |
|---|---|
| 00, 01 | Built. The owner's review led to the Stage 02 revision |
| 02 (revision 02A, 02B, 02C) | Built |
| 03A, velocity cut plane | Built, waiting for review. A first part of Stage 03 only |
| 03, everything below | **Open.** No 3D case has been meshed or run |
| 04 and later | Not started |

## What 03A leaves open

03A delivers a viewer and two kinds of 2D data. It closes none of the requirements in the work order below. The same viewer is meant to carry them:

| Requirement | State |
|---|---|
| Finite-wing 3D mesh and solver with slots, endplates and mounts, both positions | Open |
| Steady mean field and integrated forces verified first | Open |
| Seed rake, 3D streamlines, surface Cp, downstream cross-section | Open |
| Signed vorticity in 1/s, Q surfaces in 1/s² | Open. Tunnel shows speed only |
| Total downforce and drag in N, uncertainty | Open. No wing force is shown anywhere |
| Time-resolved 3D wake in a separate transient job | Open |
| Movable plane | Built for the 2D sources. Needs loaded slices for a volume |
| Manifest that ties a field to its geometry | Built for one plane (`strata-field/1`) |

## Stage 03 work order

Received with the Stage 02 revision, to be stored for the next run. Quoted without changes.

> Make 3D vortex visualization mandatory for the isolated-wing tunnel. Follow the master plan's real viscous 3D mesh, solver and verification requirements. Begin with the complete baseline assembly in both positions at matched speed, domain, turbulence model, mesh policy and convergence criteria. Use the existing case manifest to bind every result to the actual evaluated geometry. Preserve a browser-only design workflow even when the solver runs on a separate machine.
>
> Provide an orbitable field view, a movable upstream seed rake, streamlines integrated through the 3D velocity field, surface Cp, a downstream cross-section slider, signed streamwise vorticity in 1/s and adjustable positive Q-criterion isosurfaces in 1/s². Use shared physical thresholds and scales between modes. Show velocity deficit behind the wing and let the user probe the tip and endplate regions. Verify the volume data against raw solver probes and check mesh sensitivity. Never draw artificial spirals or extrude 2D slices to stand in for 3D flow.
>
> Show total wing downforce and drag in N, optional kgf, aerodynamic efficiency, forces by element, pressure and viscous contributions, and solver quality with uncertainty. Separate these from the section readout. Label steady RANS as modeled mean flow. Time-resolved vortex shedding requires a separately verified transient solve. If the worker is unavailable, the editor and 2D comparison remain usable. Do not claim a 3D run until actual case results exist. Reserve installed-car interaction and axle balance for Stage 04.
