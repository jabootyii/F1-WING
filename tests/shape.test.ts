import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { installedSeedDocument, SEED } from '../src/model/seed';
import { CubicShape, controlPoints, fitStroke, legalCubic, measureCubic, withCamber, withCamberAt, withNoseRadius, withTeAngle, withThickness, withThicknessAt } from '../src/geometry/cubic';
import { editCubic, readCubic, readParam, readShape, setElementParam, setHeight, setShape, toCubic } from '../src/model/commands';
import { breakSymmetry, insertStation, mirrorFrom, moveStation, asymmetry, removeStation, removable, smoothSlopes, spanReport } from '../src/model/stations';
import { bend, falloff, readPlanform, rotate, scale, setHalfSpan, setPlanform, translate, twist } from '../src/model/transform';
import { setSlot } from '../src/model/slots';
import { MAIN_SECTION, blankDocument, profileBox } from '../src/model/construct';
import { startFrom } from '../src/model/templates';
import { hashJson } from '../src/core/hash';
import { parseDesign, parseDesignText, serialiseDesign, migrate } from '../src/model/schema';
import { cutStation, evaluateDocument } from '../src/geometry/evaluate';
import { slotGaps } from '../src/geometry/checks';
import type { DesignDocument } from '../src/model/document';

const seed = installedSeedDocument();
const drawn = startFrom('spoon');
const span = { scope: 'span', keepSlots: false } as const;
const at = (d: DesignDocument, id: string, y: number) => evaluateDocument(d).loft(id).paramsAt(y);
/** Every element outline at one station, as the solver receives it. */
const contours = (d: DesignDocument, y: number, pose: 'corner' | 'straight' = 'corner') => cutStation(evaluateDocument(d), y, pose, 24).elements.map((e) => e.contour);
const farthest = (a: Float64Array[], b: Float64Array[]) => {
  expect(a.map((c) => c.length)).toEqual(b.map((c) => c.length));
  let m = 0;
  a.forEach((c, k) => { for (let i = 0; i < c.length; i += 2) m = Math.max(m, Math.hypot(c[i] - b[k][i], c[i + 1] - b[k][i + 1])); });
  return m;
};

describe('Drawn sections', () => {
  const v = legalCubic(MAIN_SECTION);
  const s = new CubicShape(v);
  it('joins its two segments with one tangent and has the stated nose radius on both surfaces', () => {
    for (const side of [1, -1] as const) {
      const key = side === 1 ? 'up' : 'lo';
      const X = v[`${key}X`];
      const slope = (u: number) => { const [x, z] = s.tangent(u, side); return z / x; };
      expect(slope(X - 1e-7)).toBeCloseTo(slope(X + 1e-7), 5);
      expect(slope(X)).toBeCloseTo(v[`${key}S`], 6);
      // Near a round nose z² = 2·r·x, so z²/2x tends to the radius.
      expect(s.z(1e-7, side) ** 2 / 2e-7 / v.nose).toBeCloseTo(1, 2);
      expect(Math.abs(s.tangent(0, side)[0])).toBeLessThan(1e-12);
    }
    expect([s.z(0, 1), s.z(0, -1), s.z(1, 1), s.z(1, -1)].map((q) => q + 0)).toEqual([0, 0, 0, 0]);
  });
  it('each measured property goes to the value asked for', () => {
    const cases: [string, number, number][] = [
      ['thickness', 0.12, measureCubic(withThickness(v, 0.12)).thickness], ['camber', 0.05, measureCubic(withCamber(v, 0.05)).camber],
      ['noseRadius', 0.02, measureCubic(withNoseRadius(v, 0.02)).noseRadius], ['teAngle', 14, measureCubic(withTeAngle(v, 14)).teAngle],
      ['thicknessAt', 0.34, measureCubic(withThicknessAt(v, 0.34)).thicknessAt], ['camberAt', 0.5, measureCubic(withCamberAt(v, 0.5)).camberAt],
    ];
    for (const [name, want, got] of cases) expect(Math.abs(got - want), name).toBeLessThan(name.endsWith('At') ? 0.01 : name === 'teAngle' ? 0.01 : 2e-4);
  });
  it('any handle position still gives a single-valued curve', () => {
    const wild = legalCubic({ ...v, upX: 5, upA: 9, upB: -3, upC: 7, loX: -1, loA: 2, nose: -4 });
    for (const side of ['up', 'lo'] as const) { const { x } = controlPoints(wild, side); for (let i = 1; i < x.length; i++) expect(x[i]).toBeGreaterThanOrEqual(x[i - 1]); }
  });
  it('a stroke drawn along a curve reproduces that curve, and a short one is refused', () => {
    const target = new CubicShape(withThickness(v, 0.13));
    const stroke = Array.from({ length: 90 }, (_, i) => { const x = 0.02 + (0.96 * i) / 89; return [x, target.z(x, -1) + 0.0006 * Math.sin(i * 7)] as const; });
    const got = new CubicShape(fitStroke(v, 'lo', stroke)!);
    for (const u of [0.1, 0.3, 0.5, 0.7, 0.9]) expect(Math.abs(got.z(u, -1) - target.z(u, -1))).toBeLessThan(0.003);
    expect(got.z(0.4, 1)).toBeCloseTo(s.z(0.4, 1), 12);
    expect(fitStroke(v, 'lo', stroke.slice(0, 20))).toBeNull();
  });
  it('converting the RW-01 sections to curves moves no surface by more than 0.06 mm', () => {
    let d = seed;
    for (const id of seed.assembly.elementOrder) { const r = toCubic(d, id); expect(r.error).toBeLessThan(0.06); d = r.doc; }
    for (const y of [0, 210, 575]) for (const id of seed.assembly.elementOrder) {
      const [a, b] = [readShape(seed, id, 'span'), readShape(d, id, 'span')];
      expect(b.thickness).toBeCloseTo(a.thickness, 3);
      expect(at(d, id, y).chord).toBe(at(seed, id, y).chord);
    }
    expect(d.assembly.parts.filter((p) => p.kind === 'wing-element').every((p) => p.kind === 'wing-element' && p.section === 'cubic' && p.stations.every((q) => q.v.camber === undefined))).toBe(true);
    // A drawn section is really used by the cut and by the hash.
    const e = editCubic(d, 'main', 'span', (q) => ({ ...q, loZ: q.loZ - 0.01 }));
    expect(farthest(contours(e, 0), contours(d, 0))).toBeGreaterThan(1);
    expect(evaluateDocument(e).shapeHash()).not.toBe(evaluateDocument(d).shapeHash());
  });
  it('an edit across the span keeps the variation the wing already had', () => {
    const before = readCubic(drawn, 'main', 'tip')!;
    const d = editCubic(drawn, 'main', 'span', (q) => ({ ...q, loZ: q.loZ - 0.012 }));
    expect(readCubic(d, 'main', 'tip')!.loZ - before.loZ).toBeCloseTo(-0.012, 12);
    expect(readCubic(d, 'main', 'centre')!.loZ).not.toBe(readCubic(d, 'main', 'tip')!.loZ);
    expect(readShape(setShape(drawn, 'main', 'thickness', 0.14, { scope: 'centre', keepSlots: false }), 'main', 'centre').thickness).toBeCloseTo(0.14, 3);
  });
});

describe('Span stations', () => {
  it.each([['RW-01', seed], ['Spoon', drawn]] as const)('inserting a station leaves the %s surface where it was', (_n, d) => {
    const e = insertStation(d, 263);
    for (const p of e.assembly.parts) if (p.kind === 'wing-element') expect(p.stations.map((s) => s.y)).toEqual(expect.arrayContaining([-263, 263]));
    for (const y of [0, 91, 262, 264, 402, -350, 575]) expect(farthest(contours(e, y), contours(d, y))).toBeLessThan(1e-9);
  });
  it('an edit at one station moves only the spans next to it', () => {
    let d = drawn;
    for (const y of [100, 300, 450]) d = insertStation(d, y);
    const e = setElementParam(d, 'flap-1', 'incidence', readParam(d, 'flap-1', 'incidence', { scope: 'station', stationY: 450 }) + 3, { scope: 'station', stationY: 450, keepSlots: false });
    expect(farthest(contours(e, 450), contours(d, 450))).toBeGreaterThan(2);
    // Cuts further in are not affected, coordinate for coordinate, so their results stay valid.
    for (const y of [0, 100, 180, -90]) expect(contours(e, y).map((c) => [...c])).toEqual(contours(d, y).map((c) => [...c]));
  });
  it('a linked edit is symmetric, and breaking symmetry gives independent sides that can be mirrored back', () => {
    const o = { scope: 'station', stationY: 370, keepSlots: false } as const;
    const linked = setElementParam(drawn, 'main', 'chord', 260, o);
    expect(asymmetry(linked)).toBeLessThan(1e-9);
    const free = setElementParam(breakSymmetry(drawn), 'main', 'chord', 260, o);
    expect(at(free, 'main', 370).chord).toBeCloseTo(260, 9);
    expect(contours(free, -370).map((c) => [...c])).toEqual(contours(drawn, -370).map((c) => [...c]));
    expect(asymmetry(free)).toBeGreaterThan(1);
    const back = mirrorFrom(free, 1);
    expect(back.assembly.linked).toBe(true);
    expect(at(back, 'main', -370).chord).toBeCloseTo(260, 9);
    expect(asymmetry(back)).toBeLessThan(1e-9);
  });
  it('moves and removes inner stations and never the ends', () => {
    const d = insertStation(drawn, 263);
    const m = moveStation(d, 263, 300);
    expect(m.y).toBe(300);
    expect(at(m.doc, 'main', 300).chord).toBeCloseTo(at(d, 'main', 263).chord, 9);
    expect(removable(d, 575)).toBe(false);
    expect(removeStation(d, 575)).toBe(d);
    expect(hashJson(removeStation(d, 263).assembly.parts.map((p) => p.id))).toBe(hashJson(drawn.assembly.parts.map((p) => p.id)));
    const list = (q: DesignDocument) => q.assembly.parts.flatMap((p) => (p.kind === 'wing-element' ? [p.stations.length] : []));
    expect(list(removeStation(d, 263))).toEqual(list(drawn));
  });
  it('reports a curvature step and an overshoot, and Smooth here reduces the step', () => {
    // A height that falls steadily outwards, with a level spot left in the middle of the run.
    let d = insertStation(insertStation(seed, 200), 380);
    d = setHeight(setHeight(d, 200, 14), 380, 30);
    const step = (q: DesignDocument) => spanReport(q, 'main').stations.find((s) => s.y === 200)!.heightStep;
    expect(step(d)).toBeGreaterThan(step(insertStation(seed, 200)) + 0.1);
    expect(step(smoothSlopes(d, 200))).toBeLessThan(0.05 * step(d));
    const p = d.assembly.parts.find((q) => q.id === 'main')!;
    if (p.kind !== 'wing-element') throw new Error('main');
    const kink = { ...d, assembly: { ...d.assembly, parts: d.assembly.parts.map((q) => (q === p ? { ...p, stations: p.stations.map((s) => (s.y === 200 ? { ...s, m: { ...s.m, chord: 1.5 } } : s)) } : q)) } };
    expect(spanReport(kink, 'main').overshoots.some((o) => o.key === 'chord')).toBe(true);
    expect(spanReport(smoothSlopes(kink, 200), 'main').overshoots).toEqual([]);
    expect(spanReport(drawn, 'main').overshoots).toEqual([]);
  });
});

describe('Shaping operations', () => {
  it('moves and turns are rigid, and the wing keeps its slots', () => {
    const moved = rotate(translate(drawn, null, 12, -7), null, 6, { x: 400, z: 780 });
    // Exact at the stations. Between them the wing is interpolated, which a turn does not commute with.
    for (const y of [0, 370, -185]) {
      const [a, b] = [contours(drawn, y), contours(moved, y)];
      a.forEach((c, k) => { for (let i = 2; i < c.length; i += 14) expect(Math.hypot(b[k][i] - b[k][0], b[k][i + 1] - b[k][1])).toBeCloseTo(Math.hypot(c[i] - c[0], c[i + 1] - c[1]), 6); });
    }
    const g = (d: DesignDocument) => slotGaps(evaluateDocument(d), 0, 'straight', 96).map((q) => q.gap);
    g(moved).forEach((v, i) => expect(v).toBeCloseTo(g(drawn)[i], 5));
  });
  it('scales about the pivot and scales every length equally', () => {
    const pivot = { x: 300, z: 800 };
    const d = scale(drawn, null, { x: 1.2, y: 1, z: 1.2 }, pivot);
    const [a, b] = [contours(drawn, 185), contours(d, 185)];
    a.forEach((c, k) => { for (let i = 0; i < c.length; i += 2) { expect(b[k][i]).toBeCloseTo(pivot.x + 1.2 * (c[i] - pivot.x), 6); expect(b[k][i + 1]).toBeCloseTo(pivot.z + 1.2 * (c[i + 1] - pivot.z), 6); } });
    expect(scale(drawn, null, { x: 0, y: 1, z: 1 }, pivot)).toBe(drawn);
  });
  it('changes the span without changing a section at the matching fraction', () => {
    const d = setHalfSpan(drawn, 480);
    expect(d.assembly.halfSpan).toBe(480);
    for (const f of [0, 0.35, 0.6]) expect(farthest(contours(d, 480 * f), contours(drawn, 575 * f))).toBeLessThan(1e-9);
  });
  it('bends and twists inside the region only', () => {
    const b = bend(drawn, null, { y: 300, half: 150 }, 9);
    const t = twist(drawn, 'main', { y: 300, half: 150 }, 2);
    expect([falloff(300, 300, 150), falloff(450, 300, 150), falloff(900, 300, 150)]).toEqual([1, 0, 0]);
    expect(at(b, 'main', 300).z - at(drawn, 'main', 300).z).toBeCloseTo(9, 9);
    expect(at(t, 'main', 300).incidence - at(drawn, 'main', 300).incidence).toBeCloseTo(2, 9);
    for (const y of [0, 149, 451, 575]) { expect(farthest(contours(b, y), contours(drawn, y))).toBeLessThan(1e-9); expect(farthest(contours(t, y), contours(drawn, y))).toBeLessThan(1e-9); }
    expect(at(b, 'main', -300).z - at(drawn, 'main', -300).z).toBeCloseTo(9, 9);
    expect(at(bend(breakSymmetry(drawn), null, { y: 300, half: 150 }, 9), 'main', -300).z).toBeCloseTo(at(drawn, 'main', -300).z, 9);
  });
  it('sets sweep, taper and tip twist, and reads them back', () => {
    const d = setPlanform(seed, 'main', { sweep: 30, taper: 0.7, twist: -2 });
    const p = readPlanform(d, 'main');
    expect(p.sweep).toBeCloseTo(30, 6); expect(p.taper).toBeCloseTo(0.7, 6); expect(p.twist).toBeCloseTo(-2, 6);
    expect(farthest(contours(d, 0), contours(seed, 0))).toBeLessThan(1e-9);
  });
  it('solves the gap and overlap asked for, or says why it cannot and leaves the draft', () => {
    const r = setSlot(drawn, 'flap-1', { gap: 12, overlap: 5 }, { scope: 'span', keepSlots: true });
    expect(r.conflict).toBeNull();
    for (const y of [0, 185, 370]) {
      const [a, b] = contours(r.doc, y);
      expect(slotGaps(evaluateDocument(r.doc), y, 'corner', 512)[0].gap).toBeCloseTo(12, 1);
      let nose = Infinity; for (let i = 0; i < b.length; i += 2) nose = Math.min(nose, b[i]);
      expect(a[0] - nose).toBeCloseTo(5, 0);
    }
    const bad = setSlot(drawn, 'flap-1', { gap: 4, overlap: -30 }, span);
    expect(bad.doc).toBe(drawn);
    expect(bad.conflict).toMatch(/cannot|No position/);
    expect(setSlot(drawn, 'main', { gap: 4, overlap: 1 }, span).conflict).toMatch(/no slot/);
  });
});

describe('Files', () => {
  const old = JSON.parse(readFileSync(new URL('./fixtures/stage01-design.json', import.meta.url), 'utf8')) as { design: any; cuts: { pose: 'corner' | 'straight'; y: number; contours: number[][] }[] };
  it('opens a design saved by the Stage 01 build with every surface point unchanged', () => {
    expect(old.design.schema).toBe('strata.design.v1');
    const d = parseDesign(old.design);
    expect(d.schema).toBe('strata.design.v2');
    expect(d.assembly.motion.preset).toBe('seed');
    for (const c of old.cuts) {
      const now = cutStation(evaluateDocument(d), c.y, c.pose, 8).elements.map((e) => e.contour);
      now.forEach((q, k) => q.forEach((v, i) => expect(Math.abs(v - c.contours[k][i])).toBeLessThan(2e-9)));
    }
    expect(parseDesignText(serialiseDesign(d))).toEqual(d);
  });
  it('round-trips straight, spoon and asymmetric designs with the same document, hash and surfaces', () => {
    const lopsided = setElementParam(breakSymmetry(insertStation(drawn, 250)), 'flap-2', 'chord', 97, { scope: 'station', stationY: 250, keepSlots: false });
    for (const d of [startFrom('single'), drawn, lopsided, startFrom('low-drag'), blankDocument()]) {
      const back = parseDesignText(serialiseDesign(d));
      expect(back).toEqual(d);
      if (!d.assembly.elementOrder.length) continue;
      expect(evaluateDocument(back).shapeHash()).toBe(evaluateDocument(d).shapeHash());
      for (const y of [-333, 0, 250]) expect(contours(back, y)).toEqual(contours(d, y));
    }
  });
  it('refuses a file whose drawn section is incomplete', () => {
    const j = JSON.parse(serialiseDesign(drawn));
    delete j.assembly.parts.find((p: { id: string }) => p.id === 'main').stations[0].v.upX;
    expect(() => parseDesign(j)).toThrow(/upX/);
  });
  it('the seed file still builds the same wing, with its stored endplate outline', () => {
    const d = installedSeedDocument();
    const plate = d.assembly.parts.find((p) => p.kind === 'endplate')!;
    if (plate.kind !== 'endplate') throw new Error('plate');
    const outline = plate.outline.map((c) => [c.x, c.z]);
    evaluateDocument(d).bodies.forEach((b) => b.tessellate('drag'));
    expect(plate.outline.map((c) => [c.x, c.z])).toEqual(outline);
    expect(hashJson(parseDesign(migrate(SEED)).assembly)).toBe(hashJson(d.assembly));
    expect(profileBox(d, 0)!.x0).toBeGreaterThan(165);
  });
});
