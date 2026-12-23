// npm run measure: solves every template at its centre, shoulder and tip in both positions, checks the whole travel and the solids,
// and writes docs/evidence/templates.csv, travel.csv and cuts.svg.
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildSurfaces } from '../src/export/surfaces';
import { findDefects, slotGaps } from '../src/geometry/checks';
import { evaluateDocument } from '../src/geometry/evaluate';
import { sweep } from '../src/geometry/sweep';
import { highRotation, largerOpening } from '../src/model/mechanism';
import { TEMPLATES } from '../src/model/templates';
import { sectionLoads, unitLoads } from '../src/solver/loads';
import { solvePanels } from '../src/solver/panel';
import { planSection } from '../src/solver/section';

const flow = { speedKmh: 180, rho: 1.225 };
const cuts = [['centre', 0], ['shoulder', 300], ['tip', 520]] as const;
const poses = ['corner', 'straight'] as const;
const all = TEMPLATES.filter((t) => t.id !== 'blank');
const loads = ['template,cut,y_mm,pose,panels,speed_kmh,density,slots_mm,downforce_n_per_m,elements_n_per_m,cp_min,downforce_512_panels'];
const travel = ['template,mechanism,hinge_xr,hinge_z,straight_angle_deg,clear,tightest_mm,tightest_at_deg,planes,defects,solids_closed'];
const drawings: string[] = [];
const ink = { corner: '#2f9fd0', straight: '#cf6f86' };
let row = 0;

for (const t of all) {
  const base = t.build();
  const ev = evaluateDocument(base);
  const variants = [['as supplied', base], ...(base.assembly.elementOrder.length > 1 ? [['larger opening', largerOpening(base).doc], ['high rotation', highRotation(base)?.doc]] as const : [])] as const;
  for (const [name, doc] of variants) {
    if (!doc) { travel.push([t.id, name, '', '', '', 'no', '', '', '', '', ''].join(',')); continue; }
    const e = evaluateDocument(doc);
    const m = doc.assembly.motion;
    const s = sweep(e);
    const closed = poses.every((p) => buildSurfaces(e, p).entries.every((q) => q.closed));
    travel.push([t.id, name, m.axisX.toFixed(1), m.axisZ.toFixed(1), m.straightAngle.toFixed(1), s.collision ? 'no' : 'yes', s.tightest?.gap.toFixed(2) ?? 'n/a', s.tightest?.angle.toFixed(1) ?? 'n/a', s.planes, findDefects(e).filter((d) => d.severity === 'error').length, closed ? 'yes' : 'no'].join(','));
  }
  cuts.forEach(([label, y], col) => {
    const paths: string[] = [];
    for (const pose of poses) {
      const solveAt = (n: number) => {
        const p = planSection(ev, y, pose, n);
        if (!p.ok) throw new Error(`${t.id} ${label}: ${p.reason}`);
        const sol = solvePanels(p.request.elements.map((e) => ({ id: e.elementId, xz: e.contour, lifting: true })));
        return { p, sol, l: sectionLoads(unitLoads(sol), flow) };
      };
      const a = solveAt(192);
      loads.push([t.id, label, y, pose, 192, 180, 1.225, slotGaps(ev, y, pose).map((g) => g.gap.toFixed(2)).join(' / ') || 'none', a.l.downforce.toFixed(1), a.l.perElement.map((e) => e.downforce.toFixed(1)).join(' / '), Math.min(...a.sol.cp).toFixed(2), solveAt(512).l.downforce.toFixed(1)].join(','));
      for (const e of a.p.request.elements) {
        let d = '';
        for (let i = 0; i < e.contour.length; i += 2) d += `${i ? 'L' : 'M'}${(e.contour[i] - 160).toFixed(1)} ${(900 - e.contour[i + 1]).toFixed(1)}`;
        paths.push(pose === 'corner' ? `<path d="${d}Z" fill="#1b232a" stroke="${ink.corner}" stroke-width="1.6"/>` : `<path d="${d}Z" fill="none" stroke="${ink.straight}" stroke-width="1.6" stroke-dasharray="5 3"/>`);
      }
    }
    drawings.push(`<g transform="translate(${150 + col * 500} ${70 + row * 215})">${paths.join('')}<text x="8" y="196">${label}, Y ${y} mm</text></g>`);
  });
  drawings.push(`<text x="24" y="${70 + row * 215 + 90}" class="name">${t.name}</text>`);
  row++;
  console.log(t.id);
}

const w = 1660;
const h = 70 + row * 215 + 20;
mkdirSync('docs/evidence', { recursive: true });
writeFileSync('docs/evidence/templates.csv', `${loads.join('\n')}\n`);
writeFileSync('docs/evidence/travel.csv', `${travel.join('\n')}\n`);
writeFileSync('docs/evidence/cuts.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><style>text{font:14px system-ui,sans-serif;fill:#aab2ba}.name{font-size:15px;fill:#e9e4da}</style><rect width="${w}" height="${h}" fill="#0b0d10"/><path d="M158 34h26" stroke="${ink.corner}" stroke-width="2"/><text x="192" y="39">Corner</text><path d="M262 34h26" stroke="${ink.straight}" stroke-width="2" stroke-dasharray="5 3"/><text x="296" y="39">Straight</text><text x="380" y="39">Exact section contours at one scale, flow from the left</text>${drawings.join('')}</svg>\n`);
console.log([...loads, '', ...travel].join('\n'));
