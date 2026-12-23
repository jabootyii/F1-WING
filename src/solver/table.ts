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
