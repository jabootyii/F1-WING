#!/usr/bin/env bash
# Meshes and runs one case written by case.ts. Stops at the first failure.
#   cfd/run.sh <case directory> [case directory with a finished state to start from]
#   RANKS=3 runs in parallel. STRATA_MPI replaces the launcher, "mpirun -np" by default.
set -euo pipefail
case_dir="$(cd "$1" && pwd)"
from="${2:+$(cd "$2" && pwd)}"
export WM_PROJECT_DIR="${WM_PROJECT_DIR:-/usr/share/openfoam}"
cd "$case_dir"
if [ ! -f constant/polyMesh/owner ]; then
  [ -f mesh.msh ] || gmsh -3 -format msh2 mesh.geo -o mesh.msh > log.gmsh 2>&1
  gmshToFoam mesh.msh > log.gmshToFoam 2>&1
  python3 -I - constant/polyMesh/boundary <<'PY'
import re, sys
p = sys.argv[1]
t = open(p).read()
def kind(m):
    name = m.group(1)
    k = 'empty' if name == 'frontAndBack' else 'patch' if name in ('inlet', 'outlet', 'top', 'bottom') else 'wall'
    body = re.sub(r'type\s+\w+;', f'type {k};', m.group(2), count=1)
    return f'{name}\n    {{{re.sub(r"physicalType[^;]*;", "", body)}}}'
open(p, 'w').write(re.sub(r'(\w+)\s*\n\s*\{([^}]*)\}', lambda m: m.group(0) if m.group(1) == 'FoamFile' else kind(m), t))
PY
  checkMesh > log.checkMesh 2>&1
  if [ -n "$from" ]; then
    mapFields "$from" -consistent -sourceTime latestTime > log.mapFields 2>&1
    # The field of the step before belongs to the other time step, and is undefined outside the other domain.
    rm -f 0/U_0 0/p_0
  fi
fi
ranks="${RANKS:-1}"
if [ "$ranks" -gt 1 ]; then
  printf 'FoamFile { version 2.0; format ascii; class dictionary; object decomposeParDict; }\nnumberOfSubdomains %s;\nmethod scotch;\n' "$ranks" > system/decomposeParDict
  decomposePar -force > log.decomposePar 2>&1
  ${STRATA_MPI:-mpirun -np} "$ranks" icoFoam -parallel > log.icoFoam 2>&1
  reconstructPar > log.reconstructPar 2>&1
else
  icoFoam > log.icoFoam 2>&1
fi
tail -n 3 log.icoFoam
