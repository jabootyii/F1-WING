#!/usr/bin/env bash
# Reports whether this machine can compute a new time history. The application itself needs none of this.
ok=0
for tool in gmsh gmshToFoam checkMesh mapFields icoFoam decomposePar reconstructPar python3; do
  if command -v "$tool" > /dev/null; then echo "found    $tool"; else echo "missing  $tool"; ok=1; fi
done
if command -v mpirun > /dev/null; then echo "found    mpirun (only for RANKS above 1)"; else echo "missing  mpirun (only for RANKS above 1)"; fi
echo "cores    $(nproc 2> /dev/null || echo unknown)"
[ $ok -eq 0 ] && echo "Ready." || echo "Not ready. Install OpenFOAM (openfoam.com, v2412 was used) and gmsh. Playback of the installed run still works."
exit $ok
