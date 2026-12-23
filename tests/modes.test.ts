import { describe, expect, it } from 'vitest';
import { installedSeedDocument } from '../src/model/seed';
import { addFlap, addMainplane, blankDocument } from '../src/model/construct';
import { evaluateDocument } from '../src/geometry/evaluate';
import { slotGaps } from '../src/geometry/checks';
import { composeResult, doubt, planSection, solvedFrom, type SectionResult } from '../src/solver/section';
import { solvePanels } from '../src/solver/panel';
import { sectionLoads, unitLoads } from '../src/solver/loads';
import { chordFractions, comparisonCsv } from '../src/solver/table';
import { percent } from '../src/ui/format';
import type { PoseName } from '../src/model/document';

/** The owner's operating point: Y 0, 180 km/h, 1.225 kg/m³, stored flap angles. */
const doc = installedSeedDocument();
const ev = evaluateDocument(doc);
const flow = { speedKmh: 180, rho: 1.225 };
function solve(pose: PoseName, panels: number): SectionResult {
  const plan = planSection(ev, 0, pose, panels);
  if (!plan.ok) throw new Error(plan.reason);
  const r = plan.request;
  const run = (e: typeof r.elements) => solvePanels(e.map((q) => ({ id: q.elementId, xz: q.contour, lifting: true })));
  const coarse = unitLoads(run(r.coarse)).map((u) => u.downforce);
  return composeResult(solvedFrom(r.key, run(r.elements), { downforce: coarse.reduce((a, b) => a + b, 0), perElement: coarse }, 0), r, doc, ev);
}
const load = (r: SectionResult) => sectionLoads(r.unit, flow);

describe('Corner and Straight at the baseline', () => {
  it('opens the first slot from about 10.00 to 34.15 mm and keeps the moving slot constant', () => {
    const [c, s] = (['corner', 'straight'] as const).map((p) => slotGaps(ev, 0, p, 1024).map((g) => g.gap));
    expect(c[0]).toBeCloseTo(10.0, 2);
    expect(s[0]).toBeCloseTo(34.15, 2);
    expect(s[1]).toBeCloseTo(c[1], 9);
  });
  it('compares with the independent 512-panel calculation of about 879 and 353 N/m', () => {
    const rows = (['corner', 'straight'] as const).map((pose) => [128, 192, 256, 512].map((n) => load(solve(pose, n)).downforce));
    console.log('N/m at 128/192/256/512 panels per contour\n', rows.map((r, i) => `${i ? 'straight' : 'corner  '} ${r.map((v) => v.toFixed(2)).join('  ')}`).join('\n '));
    // These bounds describe two panel codes agreeing to discretisation error. Nothing in the app reads them.
    expect(Math.abs(rows[0][3] - 879)).toBeLessThan(3);
    expect(Math.abs(rows[1][3] - 353)).toBeLessThan(3);
    // Refinement moves the answer steadily and by less each time.
    for (const r of rows) { const d = r.slice(1).map((v, i) => v - r[i]); expect(d.every((v) => v > 0)).toBe(true); expect(d[1]).toBeLessThan(d[0]); }
  });
  it('returns to the identical Corner request, pressure and load', () => {
    const a = solve('corner', 192);
    const b = solve('straight', 192);
    const c = solve('corner', 192);
    expect(b.key).not.toBe(a.key);
    expect(c.key).toBe(a.key);
    expect(c.solution.cp).toEqual(a.solution.cp);
    expect(load(c)).toEqual(load(a));
  });
  it('the elements add up to the section, and the pressure integral agrees with circulation', () => {
    for (const pose of ['corner', 'straight'] as const) {
      const r = solve(pose, 256);
      const l = load(r);
      expect(l.perElement.reduce((a, e) => a + e.downforce, 0)).toBeCloseTo(l.downforce, 9);
      expect(l.circulationMismatch).toBeLessThan(0.01);
      expect(Math.abs(l.streamwiseClosure)).toBeLessThan(0.02);
    }
  });
});

describe('Comparison numbers', () => {
  it('chord fractions run from 0 at the nose to 1 at the trailing edge on every element', () => {
    const r = solve('straight', 128);
    const u = chordFractions(r);
    r.elements.forEach((_, k) => {
      const part = u.slice(r.solution.offsets[k], r.solution.offsets[k + 1]);
      expect(Math.min(...part)).toBeGreaterThan(-0.01);
      expect(Math.min(...part)).toBeLessThan(0.01);
      expect(Math.max(...part)).toBeGreaterThan(0.99);
      expect(Math.max(...part)).toBeLessThanOrEqual(1);
    });
  });
  it('gives no percentage when the first value is close to zero', () => {
    const q = 1531.25;
    expect(percent(0, 50, q, 451)).toBeNull();
    expect(percent(5, 50, q, 451)).toBeNull();
    expect(percent(874.9, 350.9, q, 451)).toBeCloseTo(-59.89, 1);
    expect(percent(-200, -100, q, 451)).toBeCloseTo(50, 9);
    expect(percent(200, 100, 0, 451)).toBeNull();
  });
  it('writes both sides with their conditions and one row per panel', () => {
    const csv = comparisonCsv([{ label: 'Corner', result: solve('corner', 128), ...flow }, { label: 'Straight "B"', result: solve('straight', 128), ...flow }]);
    const rows = csv.trim().split('\n').filter((l) => !l.startsWith('#')).slice(1);
    expect(rows.length).toBe(2 * 3 * 128);
    expect(rows.every((l) => l.split(',').length === 8 && !l.includes('NaN'))).toBe(true);
    expect(csv).toMatch(/not a full-car or 3D result/);
  });
});

describe('doubtful loads', () => {
  it('names the element and the direction that weakens its suction peak', () => {
    const solve = (incidence: number, flaps: number) => {
      let d = addMainplane(blankDocument(), { x: 210, z: 805, chord: 240, incidence });
      for (let i = 0; i < flaps; i++) d = addFlap(d).doc;
      const plan = planSection(evaluateDocument(d), 0, 'corner', 128);
      if (!plan.ok) throw new Error(plan.reason);
      const solution = solvePanels(plan.request.elements.map((e) => ({ id: e.elementId, xz: e.contour, lifting: true })));
      return { r: { elements: plan.request.elements, solution } as unknown as SectionResult, peak: Math.min(...solution.cp) };
    };
    const steep = solve(2, 2);
    expect(doubt(steep.r)).toMatch(/on Mainplane\..*Less incidence/);
    expect(solve(-2, 2).peak).toBeGreaterThan(steep.peak);
    const low = solve(-9, 0);
    expect(doubt(low.r)).toMatch(/on Mainplane\..*More incidence/);
    expect(solve(-6, 0).peak).toBeGreaterThan(low.peak);
    expect(doubt(solve(2, 0).r)).toBeNull();
  });
});
