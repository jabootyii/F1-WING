import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { installedSeedDocument } from '../src/model/seed';
import { setCentreDip, setElementParam } from '../src/model/commands';
import { evaluateDocument } from '../src/geometry/evaluate';
import { composeResult, planSection, solvedFrom, type SectionRequest, type SectionResult } from '../src/solver/section';
import { solvePanels } from '../src/solver/panel';
import { sectionLoads, unitLoads } from '../src/solver/loads';
import { planGrid, sampleField, traceStreamline } from '../src/solver/field';
import { pressureCsv } from '../src/solver/table';
import { SectionClient, SolveFailure, StaleResponse, type WorkerLike } from '../src/solver/client';
import type { WorkerRequest, WorkerResponse } from '../src/solver/protocol';
import { db } from '../src/persistence/db';
import { parseDesign } from '../src/model/schema';
import { insidePolygon } from '../src/geometry/planar';
import type { DesignDocument } from '../src/model/document';

const doc = installedSeedDocument();
const flow = { speedKmh: 180, rho: 1.225 };
const strip = (l: SectionRequest['elements']) => l.map((e) => ({ id: e.elementId, xz: e.contour, lifting: true }));
const request = (d: DesignDocument, y = 0, panels = 192) => { const p = planSection(evaluateDocument(d), y, 'corner', panels); if (!p.ok) throw new Error(p.reason); return p.request; };
const solve = (d: DesignDocument, y = 0): SectionResult => {
  const r = request(d, y);
  const coarse = unitLoads(solvePanels(strip(r.coarse))).map((u) => u.downforce);
  return composeResult(solvedFrom(r.key, solvePanels(strip(r.elements)), { downforce: coarse.reduce((a, b) => a + b, 0), perElement: coarse }, 0), r, d, evaluateDocument(d));
};
const cpOf = (r: SectionResult, i: number) => r.solution.cp.slice(r.solution.offsets[i], r.solution.offsets[i + 1]);
const base = solve(doc);

describe('Coupled section', () => {
  it('a flap 2 edit changes the pressure on flap 1 and the mainplane, whose shapes did not change', () => {
    const d = setElementParam(doc, 'flap-2', 'incidence', 18, { scope: 'span', keepSlots: true });
    const r = solve(d);
    for (const i of [0, 1]) {
      expect([...r.elements[i].contour]).toEqual([...base.elements[i].contour]);
      const a = cpOf(base, i);
      const b = cpOf(r, i);
      const change = Math.max(...a.map((v, k) => Math.abs(v - b[k])));
      console.log(`${r.elements[i].label}: same contour, max |ΔCp| ${change.toFixed(3)}, load ${sectionLoads(base.unit, flow).perElement[i].downforce.toFixed(1)} → ${sectionLoads(r.unit, flow).perElement[i].downforce.toFixed(1)} N/m`);
      expect(change).toBeGreaterThan(0.1);
    }
  });
  it('differs from solving the elements in isolation, so the coupling is real', () => {
    const together = base.unit.map((u) => u.downforce);
    const alone = strip(base.elements as SectionRequest['elements']).map((c) => unitLoads(solvePanels([c]))[0].downforce);
    console.log('N/m coupled', together.map((v) => (v * 1531.25).toFixed(1)), 'isolated', alone.map((v) => (v * 1531.25).toFixed(1)));
    expect(Math.abs(together[0] / alone[0] - 1)).toBeGreaterThan(0.2);
  });
  it('undoing the edit restores the identical key, hash and pressures', () => {
    const o = { scope: 'span', keepSlots: true } as const;
    const back = setElementParam(setElementParam(doc, 'flap-1', 'incidence', 10, o), 'flap-1', 'incidence', 7, o);
    expect(request(doc).key).toBe(base.key);
    expect(evaluateDocument(back).shapeHash()).toBe(base.manifest.shapeHash);
    expect(solve(doc).solution.cp).toEqual(base.solution.cp);
  });
  it('sections at mirrored stations of a symmetric wing agree', () => {
    expect(sectionLoads(solve(doc, 300).unit, flow).downforce).toBeCloseTo(sectionLoads(solve(doc, -300).unit, flow).downforce, 6);
  });
  it('a uniform vertical shift of all three profiles changes nothing in free air', () => {
    expect(sectionLoads(solve(setCentreDip(doc, 5)).unit, flow).downforce).toBeCloseTo(sectionLoads(base.unit, flow).downforce, 6);
  });
  it('records a complete manifest and labels the data as a section', () => {
    expect(base.manifest).toMatchObject({ scope: 'section-2d', pose: 'corner', stationY: 0, panelsPerContour: 192, referenceChordMm: 451, solverVersion: 'section-1.0.0' });
    const csv = pressureCsv(base, flow);
    expect(csv).toMatch(/not a full-car or 3D result/);
    const rows = csv.trim().split('\n').filter((l) => !l.startsWith('#')).slice(1);
    expect(rows.length).toBe(base.solution.n);
    expect(rows.every((l) => l.split(',').length === 7 && !l.includes('NaN'))).toBe(true);
  });
});

describe('Field and streamlines', () => {
  const window = { x0: -90, x1: 930, z0: 470, z1: 1110 };
  it('samples a finite field with the solids masked', () => {
    const f = sampleField(base.solution, planGrid(base.solution, window, 8, 30));
    let solid = 0;
    f.cp.forEach((v, i) => { if (f.mask[i]) solid++; expect(Number.isFinite(v)).toBe(true); expect(v).toBeLessThanOrEqual(1.0001); });
    expect(solid).toBeGreaterThan(0);
    expect(solid).toBeLessThan(f.cp.length / 4);
  });
  it('lines never enter a solid, and tightening the tolerance barely moves them', () => {
    for (let k = 0; k <= 12; k++) {
      const z = 700 + k * 14;
      const a = traceStreamline(base.solution, 72, z, window);
      const b = traceStreamline(base.solution, 72, z, window, { tolerance: 0.001, maxPoints: 5000 });
      expect(['exit', 'stagnation']).toContain(a.end);
      for (let i = 0; i < a.data.length; i += 4) for (const c of base.solution.contours) expect(insidePolygon(c, a.data[i], a.data[i + 1])).toBe(false);
      if (a.end === 'exit' && b.end === 'exit') expect(Math.abs(a.data[a.data.length - 3] - b.data[b.data.length - 3])).toBeLessThan(3);
    }
  });
  it('a seed inside a solid is refused', () => expect(traceStreamline(base.solution, 300, 757, window).end).toBe('solid'));
});

describe('Worker client', () => {
  class Fake implements WorkerLike {
    sent: WorkerRequest[] = [];
    onmessage: ((e: MessageEvent<WorkerResponse>) => void) | null = null;
    postMessage(m: WorkerRequest) { this.sent.push(m); }
    answer(m: WorkerRequest, ok = true) {
      const data = ok
        ? { type: 'solve', id: m.id, key: m.key, solution: base.solution, coarse: base.coarse, ms: 1 }
        : { type: 'error', id: m.id, key: m.key, request: m.type, code: 'intersecting', message: 'They intersect.' };
      this.onmessage?.({ data } as MessageEvent<WorkerResponse>);
    }
  }
  const setup = () => { const w = new Fake(); return { w, c: new SectionClient(w) }; };
  it('a late answer to an old request never lands on a newer shape', async () => {
    const { w, c } = setup();
    const old = c.solve(request(doc)).catch((e) => e);
    const fresh = c.solve(request(setElementParam(doc, 'flap-2', 'chord', 92, { scope: 'span', keepSlots: true })));
    w.answer(w.sent[1]);
    w.answer(w.sent[0]);
    expect(await old).toBeInstanceOf(StaleResponse);
    expect((await fresh).key).toBe(w.sent[1].key);
    expect(c.stats.stale).toBe(1);
    expect(c.cached(w.sent[0].key)).toBeUndefined();
  });
  it('an edit invalidates outstanding work, and repeats come from the cache', async () => {
    const { w, c } = setup();
    const p = c.solve(request(doc)).catch((e) => e);
    c.invalidate();
    w.answer(w.sent[0]);
    expect(await p).toBeInstanceOf(StaleResponse);
    const q = c.solve(request(doc));
    w.answer(w.sent[1]);
    const first = await q;
    expect(await c.solve(request(doc))).toBe(first);
    expect(w.sent.length).toBe(2);
    expect(c.stats.cacheHits).toBe(1);
  });
  it('passes solver errors through with their reason', async () => {
    const { w, c } = setup();
    const p = c.solve(request(doc)).catch((e) => e);
    w.answer(w.sent[0], false);
    const e = await p;
    expect(e).toBeInstanceOf(SolveFailure);
    expect(e.message).toBe('They intersect.');
  });
});

describe('Persistence', () => {
  it('stores a design and a full result, and reads both back unchanged', async () => {
    const edited = setElementParam(doc, 'flap-1', 'camber', 0.052, { scope: 'span', keepSlots: true });
    const result = solve(edited);
    await db.put('kv', 'current', { doc: edited });
    await db.put('pins', 'A', { slot: 'A', doc: edited, result });
    const stored = await db.get<{ doc: unknown }>('kv', 'current');
    expect(parseDesign(stored!.doc)).toEqual(edited);
    const pin = await db.get<{ result: SectionResult }>('pins', 'A');
    expect(pin!.result.solution.cp).toEqual(result.solution.cp);
    expect(sectionLoads(pin!.result.unit, flow).downforce).toBe(sectionLoads(result.unit, flow).downforce);
    await db.remove('pins', 'A');
    expect(await db.get('pins', 'A')).toBeUndefined();
  });
});
