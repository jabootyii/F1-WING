// npm run convergence: panel-count study of the RW-01 centre section, written to docs/evidence/convergence.csv
import { mkdirSync, writeFileSync } from 'node:fs';
import { installedSeedDocument } from '../src/model/seed';
import { cutStation, evaluateDocument } from '../src/geometry/evaluate';
import { solvePanels } from '../src/solver/panel';
import { sectionLoads, unitLoads } from '../src/solver/loads';

const ev = evaluateDocument(installedSeedDocument());
const head = 'pose,panels_per_contour,coefficient,downforce_n_per_m,main,flap_1,flap_2,streamwise_closure,circulation_mismatch,max_penetration,kutta_residual,condition,solve_ms';
const rows: string[] = [];
for (const pose of ['corner', 'straight'] as const)
  for (const n of [64, 128, 192, 256, 384, 512]) {
    const cut = cutStation(ev, 0, pose, n / 2);
    if (!cut.ok) throw new Error(cut.reason);
    const t = performance.now();
    const s = solvePanels(cut.elements.map((e) => ({ id: e.elementId, xz: e.contour, lifting: true })));
    const ms = performance.now() - t;
    const l = sectionLoads(unitLoads(s), { speedKmh: 180, rho: 1.225 });
    const d = s.diagnostics;
    rows.push([pose, n, l.coefficient?.toFixed(5), l.downforce.toFixed(2), ...l.perElement.map((e) => e.downforce.toFixed(2)), l.streamwiseClosure.toExponential(2), l.circulationMismatch.toExponential(2), d.penetration.toExponential(1), d.kutta.toExponential(1), d.condition.toExponential(1), ms.toFixed(0)].join(','));
  }
mkdirSync('docs/evidence', { recursive: true });
writeFileSync('docs/evidence/convergence.csv', `${[head, ...rows].join('\n')}\n`);
console.log([head, ...rows].join('\n'));
