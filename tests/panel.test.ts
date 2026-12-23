import { describe, expect, it } from 'vitest';
import { solvePanels, velocityAt, PanelError, type PanelContour } from '../src/solver/panel';
import { sectionLoads, unitLoads } from '../src/solver/loads';
import { sectionContour } from '../src/geometry/section';
import { cutStation, evaluateDocument } from '../src/geometry/evaluate';
import { installedSeedDocument } from '../src/model/seed';

const foil = (alphaDeg: number, t = 0.12, camber = 0, n = 100): PanelContour => ({
  id: 'foil', lifting: true,
  // Positive incidence raises the trailing edge, so a conventional angle of attack is −incidence.
  xz: sectionContour({ x: 0, z: 0, chord: 1000, camber, thickness: t, incidence: -alphaDeg }, n),
});
const cl = (c: PanelContour) => { const u = unitLoads(solvePanels([c]))[0]; return { cl: -u.downforce, cd: u.streamwise, kj: -u.circulation }; };

describe('Section solver verification', () => {
  it('matches the analytic circle, source only', () => {
    let last = 0;
    for (const n of [64, 128, 256]) {
      const xz = new Float64Array((n + 1) * 2);
      for (let i = 0; i <= n; i++) { const a = (2 * Math.PI * (i % n)) / n; xz[2 * i] = 500 * Math.cos(a); xz[2 * i + 1] = 500 * Math.sin(a); }
      const s = solvePanels([{ id: 'circle', xz, lifting: false }]);
      let err = 0;
      for (let p = 0; p < s.n; p++) { const a = Math.atan2(s.zc[p], s.xc[p]); err = Math.max(err, Math.abs(s.cp[p] - (1 - 4 * Math.sin(a) ** 2))); }
      console.log(`circle N=${n} max |Cp error| ${err.toExponential(2)}`);
      last = err;
    }
    expect(last).toBeLessThan(0.01);
  });
  it('symmetric section at zero incidence carries no lift', () => {
    const r = cl(foil(0));
    console.log('symmetric alpha 0: Cl', r.cl.toExponential(2));
    expect(Math.abs(r.cl)).toBeLessThan(1e-3);
  });
  it('lift is antisymmetric at ±3 degrees', () => {
    const a = cl(foil(3)).cl;
    const b = cl(foil(-3)).cl;
    console.log('Cl(+3)', a.toFixed(5), 'Cl(-3)', b.toFixed(5), 'asymmetry', (Math.abs(a + b) / a).toExponential(2));
    expect(a).toBeGreaterThan(0);
    expect(Math.abs(a + b) / a).toBeLessThan(0.01);
  });
  it('inverted camber and raised trailing edge both give downforce', () => {
    expect(cl(foil(0, 0.1, 0.03)).cl).toBeLessThan(0);
    expect(cl(foil(-5)).cl).toBeLessThan(0);
  });
  it('inviscid streamwise force vanishes under refinement', () => {
    const cds = [32, 64, 128, 256].map((n) => cl(foil(4, 0.12, 0.02, n)).cd);
    console.log('Cd residual', cds.map((c) => c.toExponential(2)).join(' '));
    expect(Math.abs(cds[3])).toBeLessThan(Math.abs(cds[0]));
    expect(Math.abs(cds[3])).toBeLessThan(5e-4);
  });
  it('thin-section lift slope is within 10% of 2π per radian', () => {
    const slope = (cl(foil(2, 0.04)).cl - cl(foil(-2, 0.04)).cl) / ((4 * Math.PI) / 180);
    console.log('slope', slope.toFixed(4), 'ratio to 2π', (slope / (2 * Math.PI)).toFixed(4));
    expect(Math.abs(slope / (2 * Math.PI) - 1)).toBeLessThan(0.1);
  });
  it('pressure integral agrees with Kutta–Joukowski', () => {
    const r = cl(foil(4, 0.12, 0.02, 128));
    console.log('Cl pressure', r.cl.toFixed(5), 'circulation', r.kj.toFixed(5));
    expect(Math.abs(r.cl / r.kj - 1)).toBeLessThan(0.01);
  });
  it('field evaluation reproduces the surface speed just outside a panel', () => {
    const s = solvePanels([foil(4)]);
    const v: [number, number] = [0, 0];
    let worst = 0;
    for (let p = 20; p < s.n - 20; p += 7) {
      velocityAt(s, s.xc[p] + s.tz[p] * 1e-6, s.zc[p] - s.tx[p] * 1e-6, v);
      worst = Math.max(worst, Math.abs(v[0] * s.tx[p] + v[1] * s.tz[p] - s.vt[p]), Math.abs(v[0] * s.tz[p] - v[1] * s.tx[p]));
    }
    expect(worst).toBeLessThan(1e-5);
  });
  it('approaches the free stream far away', () => {
    const v: [number, number] = [0, 0];
    velocityAt(solvePanels([foil(4)]), -400_000, 300_000, v);
    expect(Math.hypot(v[0] - 1, v[1])).toBeLessThan(1e-3);
  });
  it('rejects unusable sections with a reason', () => {
    const open = foil(0).xz.slice(0, -2);
    expect(() => solvePanels([{ id: 'a', xz: open, lifting: true }])).toThrow(PanelError);
    expect(() => solvePanels([foil(0), { ...foil(3), id: 'b' }])).toThrow(/intersect/);
  });
});

describe('Three-element seed section', () => {
  const ev = evaluateDocument(installedSeedDocument());
  const run = (perSide: number, pose: 'corner' | 'straight' = 'corner') => {
    const cut = cutStation(ev, 0, pose, perSide);
    if (!cut.ok) throw new Error(cut.reason);
    return solvePanels(cut.elements.map((e) => ({ id: e.elementId, xz: e.contour, lifting: true })));
  };
  for (const pose of ['corner', 'straight'] as const)
    it(`converges with panel count in ${pose}`, () => {
      const rows = [32, 64, 128, 256].map((n) => {
        const t0 = performance.now();
        const s = run(n, pose);
        const ms = performance.now() - t0;
        const u = unitLoads(s);
        const l = sectionLoads(u, { speedKmh: 180, rho: 1.225 });
        return { perContour: 2 * n, C: l.coefficient!, 'N/m': l.downforce, main: l.perElement[0].downforce, f1: l.perElement[1].downforce, f2: l.perElement[2].downforce, closure: l.streamwiseClosure, kj: l.circulationMismatch, flux: s.diagnostics.sourceFlux, pen: s.diagnostics.penetration, kutta: s.diagnostics.kutta, cond: s.diagnostics.condition, minCp: Math.min(...s.cp), slot: s.diagnostics.slotResolution, ms };
      });
      console.table(rows);
      expect(Math.abs(rows[3].C - rows[2].C) / rows[3].C).toBeLessThan(0.01);
      expect(rows[2].C).toBeGreaterThan(0);
      expect(rows[2].pen).toBeLessThan(1e-9);
      expect(rows[2].kutta).toBeLessThan(1e-9);
    });
  it('scales with dynamic pressure only', () => {
    const u = unitLoads(run(64));
    const a = sectionLoads(u, { speedKmh: 180, rho: 1.225 });
    const b = sectionLoads(u, { speedKmh: 360, rho: 1.225 });
    const z = sectionLoads(u, { speedKmh: 0, rho: 1.225 });
    expect(a.q).toBeCloseTo(1531.25, 9);
    expect(b.downforce / a.downforce).toBeCloseTo(4, 12);
    expect(b.coefficient).toBe(a.coefficient);
    expect(z.downforce).toBe(0);
    expect(z.coefficient).toBeNull();
  });
});
