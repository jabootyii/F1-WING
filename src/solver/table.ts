import { dynamicPressure, kmhToMs } from '../core/units';
import type { SectionResult } from './section';

/** Surface pressure as CSV with its run conditions. One row per panel midpoint. */
export function pressureCsv(r: SectionResult, flow: { speedKmh: number; rho: number }): string {
  const m = r.manifest;
  const q = dynamicPressure(flow.rho, kmhToMs(flow.speedKmh));
  const s = r.solution;
  const head = [
    `# ${m.model} ${m.solverVersion}, inviscid 2D section preview, not a full-car or 3D result`,
    `# design ${m.designHash}, shape ${m.shapeHash}`,
    `# pose ${m.pose}, station Y ${m.stationY} mm, speed ${flow.speedKmh} km/h, density ${flow.rho} kg/m3, q ${q.toFixed(3)} Pa`,
    `# ${m.panelsPerContour} panels per contour, numerical spread ${(r.spread * 100).toFixed(3)} percent, frame ${m.frame}`,
    'element,surface,xr_mm,z_mm,cp,gauge_pressure_pa,surface_speed_ratio',
  ];
  const rows: string[] = [];
  r.elements.forEach((e, k) => {
    const a = s.offsets[k];
    const b = s.offsets[k + 1];
    for (let p = a; p < b; p++)
      rows.push([e.elementId, p < (a + b) / 2 ? 'upper' : 'lower', s.xc[p].toFixed(4), s.zc[p].toFixed(4), s.cp[p].toFixed(6), (s.cp[p] * q).toFixed(3), Math.abs(s.vt[p]).toFixed(6)].join(','));
  });
  return `${[...head, ...rows].join('\n')}\n`;
}

/** Position of every panel along its own element's chord line: 0 at the nose, 1 at the trailing edge. */
export function chordFractions(r: SectionResult): Float64Array {
  const s = r.solution;
  const out = new Float64Array(s.n);
  r.elements.forEach((e, k) => {
    const a = s.offsets[k];
    const b = s.offsets[k + 1];
    // Contours run from the trailing edge over the upper surface to the nose and back.
    const mid = (b - a) / 2;
    const [tx, tz, nx, nz] = [e.contour[0], e.contour[1], e.contour[mid * 2], e.contour[mid * 2 + 1]];
    const l2 = (tx - nx) ** 2 + (tz - nz) ** 2;
    for (let p = a; p < b; p++) out[p] = ((s.xc[p] - nx) * (tx - nx) + (s.zc[p] - nz) * (tz - nz)) / l2;
  });
  return out;
}

/** Both sides of a comparison in one table, over each element's own chord. */
export function comparisonCsv(cases: { label: string; result: SectionResult; speedKmh: number; rho: number }[]): string {
  const head = cases.flatMap((c) => {
    const m = c.result.manifest;
    return [`# ${c.label}: pose ${m.pose}, station Y ${m.stationY} mm, ${c.speedKmh} km/h, ${c.rho} kg/m3, ${m.panelsPerContour} panels per contour, design ${m.designHash}`];
  });
  const rows = cases.flatMap((c) => {
    const s = c.result.solution;
    const u = chordFractions(c.result);
    return c.result.elements.flatMap((e, k) => Array.from({ length: s.offsets[k + 1] - s.offsets[k] }, (_, j) => {
      const p = s.offsets[k] + j;
      return [`"${c.label.replace(/"/g, "'")}"`, e.elementId, j < (s.offsets[k + 1] - s.offsets[k]) / 2 ? 'upper' : 'lower', u[p].toFixed(6), s.xc[p].toFixed(4), s.zc[p].toFixed(4), s.cp[p].toFixed(6), Math.abs(s.vt[p]).toFixed(6)].join(',');
    }));
  });
  return `${['# inviscid 2D section comparison, not a full-car or 3D result', ...head, 'case,element,surface,x_over_c,xr_mm,z_mm,cp,surface_speed_ratio', ...rows].join('\n')}\n`;
}
