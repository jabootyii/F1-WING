import { describe, expect, it } from 'vitest';
import { installedSeedDocument } from '../src/model/seed';
import { addEndplates, addFlap, addGurney, addHinge, addMainplane, addPylons, blankDocument, duplicatePart, MAX_ELEMENTS, removeHinge, removePart, reorder } from '../src/model/construct';
import { startFrom, TEMPLATES } from '../src/model/templates';
import { highRotation, largerOpening, seedTravel, setMotion, setMoving } from '../src/model/mechanism';
import { readParam, setElementParam } from '../src/model/commands';
import { insertStation } from '../src/model/stations';
import { setSlot } from '../src/model/slots';
import { insertCorner, removeCorner } from '../src/model/hardware';
import { cutStation, evaluateDocument } from '../src/geometry/evaluate';
import { clearTravel, findHinge, sweep } from '../src/geometry/sweep';
import { findDefects, guideChecks, slotGaps } from '../src/geometry/checks';
import { rotateContour } from '../src/geometry/motion';
import { insidePolygon, polylineGap, polylinesIntersect } from '../src/geometry/planar';
import { measureSection } from '../src/geometry/section';
import { kuttaProblem, planSection } from '../src/solver/section';
import { solvePanels } from '../src/solver/panel';
import { analysisArchive, buildGlb, buildSurfaces } from '../src/export/surfaces';
import { designToScene, designToSI } from '../src/core/frames';
import type { DesignDocument } from '../src/model/document';

const seed = installedSeedDocument();
const wings = TEMPLATES.filter((t) => t.id !== 'blank').map((t) => [t.name, startFrom(t.id)] as const);
const built = wings.filter(([n]) => ['Spoon', 'Low drag', 'High downforce'].includes(n));
const ok = (r: { doc: DesignDocument; message?: string }) => { expect(r.message ?? '', 'message').not.toMatch(/cannot|limit/i); return r.doc; };

/** The same chain of steps as the parts menu. */
const fromBlank = () => {
  let d = addMainplane(blankDocument('Hand built'), { x: 210, z: 805, chord: 240, incidence: 2 });
  d = ok(addFlap(d)); d = ok(addFlap(d)); d = ok(addEndplates(d)); d = ok(addPylons(d)); d = ok(addHinge(d));
  return d;
};

describe('Construction', () => {
  it('a blank project becomes a complete wing with no defects, 10 mm slots and two solvable positions', () => {
    const d = fromBlank();
    expect(blankDocument().assembly.parts).toEqual([]);
    expect(d.assembly.elementOrder.length).toBe(3);
    expect(findDefects(evaluateDocument(d))).toEqual([]);
    for (const g of slotGaps(evaluateDocument(d), 0, 'corner', 512)) expect(g.gap).toBeCloseTo(10, 1);
    for (const pose of ['corner', 'straight'] as const) expect(planSection(evaluateDocument(d), 0, pose, 128).ok).toBe(true);
  });
  it('duplicate, reorder and delete keep the references between parts whole', () => {
    const d = fromBlank();
    const twin = duplicatePart(d, 'flap-1');
    expect(twin.id).not.toBeNull();
    expect(evaluateDocument(twin.doc).bodies.some((b) => b.partId === twin.id)).toBe(true);
    const order = d.assembly.elementOrder;
    expect(reorder(d, order[2], -1).doc.assembly.elementOrder).toEqual([order[0], order[2], order[1]]);
    const cut = removePart(d, order[2]).doc;
    expect(cut.assembly.elementOrder).toEqual(order.slice(0, 2));
    expect(() => evaluateDocument(cut)).not.toThrow();
    // Deleting the mainplane must not leave mounts or ribs that point at nothing.
    const headless = removePart(d, order[0]).doc;
    expect(() => evaluateDocument(headless)).not.toThrow();
    for (const p of headless.assembly.parts) if (p.kind === 'pylon') expect(headless.assembly.elementOrder).toContain(p.mount.elementId);
    expect(removeHinge(d).assembly.parts.some((p) => p.kind === 'pivot')).toBe(false);
    let many = d;
    for (let i = 0; i < 12; i++) many = addFlap(many).doc;
    expect(many.assembly.elementOrder.length).toBe(MAX_ELEMENTS);
  });
  it('edits an endplate corner list down to four corners and no further', () => {
    let d = insertCorner(seed, 'endplate-l', 0);
    const count = (q: DesignDocument) => { const p = q.assembly.parts.find((x) => x.id === 'endplate-l')!; return p.kind === 'endplate' ? p.outline.length : 0; };
    expect(count(d)).toBe(count(seed) + 1);
    for (let i = 0; i < 20; i++) d = removeCorner(d, 'endplate-l', 0);
    expect(count(d)).toBe(4);
    expect(() => evaluateDocument(d)).not.toThrow();
  });
  it('a Gurney is attached to its flap and blocks the cuts it crosses', () => {
    const g = addGurney(seed);
    const ev = evaluateDocument(g.doc);
    expect(ev.bodies.some((b) => b.partId === g.id && b.group === 'moving')).toBe(true);
    const p = planSection(ev, 0, 'corner', 128);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reason).toMatch(/Gurney/);
  });
});

describe('Templates', () => {
  it.each(wings)('%s has no defects and passes the Guide checks that can be made', (_n, d) => {
    const ev = evaluateDocument(d);
    expect(findDefects(ev)).toEqual([]);
    expect(guideChecks(ev).filter((c) => c.state === 'violation')).toEqual([]);
  });
  it('the drawn templates have rounded noses, no thin edge and sections that differ along the span', () => {
    const rows: string[] = [];
    for (const [name, d] of built) for (const id of d.assembly.elementOrder) {
      const loft = evaluateDocument(d).loft(id);
      const m = [0, 0.64 * 575, 575].map((y) => ({ q: loft.paramsAt(y), m: measureSection(loft.paramsAt(y)) }));
      rows.push(`${name} ${id}: chord ${m.map((x) => x.q.chord.toFixed(0)).join('/')}, t/c ${m.map((x) => (x.m.thickness * 100).toFixed(1)).join('/')}%, nose ${m.map((x) => (x.m.noseRadius * x.q.chord).toFixed(1)).join('/')} mm`);
      for (const { q, m: s } of m) { expect(s.noseRadius * q.chord).toBeGreaterThan(0.8); expect(s.teAngle).toBeGreaterThan(4); expect(s.thicknessAt).toBeGreaterThan(0.12); expect(s.thicknessAt).toBeLessThan(0.45); }
      expect(m[0].q.chord).toBeGreaterThan(m[2].q.chord);
    }
    console.log(rows.join('\n'));
    // Mainplane and flap are different designs, not one section at two sizes.
    const s = built[0][1];
    const [a, b] = s.assembly.elementOrder.map((id) => measureSection(evaluateDocument(s).loft(id).paramsAt(0)));
    expect(Math.abs(a.thickness - b.thickness) + Math.abs(a.camber - b.camber)).toBeGreaterThan(0.01);
  });
  it('centre, shoulder and tip cuts keep their designed slot, without contact, in both positions', () => {
    for (const [name, d] of built) for (const pose of ['corner', 'straight'] as const) for (const y of [0, 368, 520]) {
      const e = cutStation(evaluateDocument(d), y, pose, 128).elements;
      for (let i = 1; i < e.length; i++) {
        expect(polylinesIntersect(e[i - 1].contour, e[i].contour), `${name} ${pose} ${y}`).toBe(false);
        expect(insidePolygon(e[i - 1].contour, e[i].contour[0], e[i].contour[1])).toBe(false);
      }
      const g = slotGaps(evaluateDocument(d), y, pose, 256);
      if (pose === 'corner') for (const q of g) { expect(q.gap, `${name} ${y}`).toBeGreaterThan(9.3); expect(q.gap).toBeLessThan(10.7); }
      else expect(g[0].gap).toBeGreaterThan(15);
    }
  });
});

describe('Mechanism', () => {
  /** Clearance at many angles with no knowledge of how the sweep picks its steps. */
  const brute = (d: DesignDocument, y: number, n = 160) => {
    const m = d.assembly.motion;
    const e = cutStation(evaluateDocument(d), y, 'corner', 96).elements;
    let least = Infinity;
    for (let i = 0; i <= n; i++) {
      const a = m.cornerAngle + ((m.straightAngle - m.cornerAngle) * i) / n;
      const flap = rotateContour(m, a, e[1].contour);
      if (polylinesIntersect(e[0].contour, flap)) return 0;
      least = Math.min(least, polylineGap(e[0].contour, flap).gap);
    }
    return least;
  };
  it.each(wings.filter(([n]) => n !== 'Single element'))('%s clears its whole travel, and an independent scan agrees', (_n, d) => {
    const r = sweep(evaluateDocument(d));
    expect(r.collision).toBeNull();
    expect(r.tightest!.gap).toBeGreaterThan(8);
    for (const y of [0, 400]) expect(brute(d, y)).toBeGreaterThan(r.tightest!.gap - 0.05);
  });
  it('finds the first contact, offers a shorter travel and another hinge, and both clear', () => {
    const bad = setMotion(seed, { straightAngle: 30 });
    const ev = evaluateDocument(bad);
    const c = sweep(ev).collision!;
    expect(c.fraction).toBeGreaterThan(0);
    expect(c.fraction).toBeLessThan(1);
    // Just before the angle reported there is still air, and just after it there is none.
    const near = (a: number) => brute(setMotion(seed, { straightAngle: a }), c.y, 60);
    expect(near(c.angle - 0.4)).toBeGreaterThan(0);
    expect(near(c.angle + 0.4)).toBe(0);
    const stop = clearTravel(ev)!;
    expect(stop).toBeLessThan(c.angle);
    expect(sweep(evaluateDocument(setMotion(bad, { straightAngle: stop }))).collision).toBeNull();
    expect(findDefects(ev).some((q) => q.id === 'travel')).toBe(true);
    const deep = setMotion(seed, { axisX: 470, axisZ: 740, straightAngle: -150 });
    const h = findHinge(deep);
    expect(h).not.toBeNull();
    expect(sweep(evaluateDocument(setMotion(deep, { axisX: h!.axisX, axisZ: h!.axisZ }))).collision).toBeNull();
  });
  it('the larger opening turns the group about its hinge and scales nothing', () => {
    const r = largerOpening(seed);
    const [a, b] = [evaluateDocument(seed), evaluateDocument(r.doc)];
    expect(slotGaps(b, 0, 'straight', 256)[0].gap).toBeGreaterThan(55);
    expect(slotGaps(b, 0, 'straight', 256)[1].gap).toBeCloseTo(slotGaps(a, 0, 'corner', 256)[1].gap, 6);
    expect(cutStation(b, 0, 'corner', 32).elements.map((e) => [...e.contour])).toEqual(cutStation(a, 0, 'corner', 32).elements.map((e) => [...e.contour]));
    expect([...cutStation(b, 550, 'straight', 32).elements[1].contour]).toEqual([...cutStation(a, 550, 'corner', 32).elements[1].contour]);
    expect(sweep(b).collision).toBeNull();
    expect(seedTravel(r.doc).doc.assembly.motion).toEqual(seed.assembly.motion);
  });
  it('high rotation clears the fixed parts, and its reversed trailing edge blocks the 2D solve', () => {
    for (const [name, d] of [['RW-01', seed], ...built.slice(0, 1)] as const) {
      const r = highRotation(d)!;
      expect(r, name).not.toBeNull();
      expect(r.doc.assembly.motion.straightAngle).toBe(-178);
      const s = sweep(evaluateDocument(r.doc));
      expect(s.collision).toBeNull();
      expect(brute(r.doc, 0)).toBeGreaterThan(5);
      expect(planSection(evaluateDocument(r.doc), 0, 'corner', 128).ok).toBe(true);
      const p = planSection(evaluateDocument(r.doc), 0, 'straight', 128);
      expect(p.ok).toBe(false);
      if (!p.ok) expect(p.reason).toMatch(/trailing edge/i);
    }
    expect(kuttaProblem(cutStation(evaluateDocument(seed), 0, 'straight', 64).elements)).toBeNull();
  });
  it('moving elements stay a rear block, so the first element is always fixed', () => {
    expect(setMoving(seed, 'main', true)).toBe(seed);
    const d = setMoving(seed, 'flap-1', false);
    const [, f1, f2] = [cutStation(evaluateDocument(d), 0, 'corner', 16), cutStation(evaluateDocument(d), 0, 'straight', 16)].flatMap((c) => [c.elements]).map((e) => e)[1];
    const c = cutStation(evaluateDocument(d), 0, 'corner', 16).elements;
    expect([...f1.contour]).toEqual([...c[1].contour]);
    expect([...f2.contour]).not.toEqual([...c[2].contour]);
  });
});

describe('Edits and unrelated cuts', () => {
  it('a station edit changes the solver key only where the shape changed', () => {
    const d = insertStation(insertStation(startFrom('spoon'), 100), 480);
    const key = (q: DesignDocument, y: number) => { const p = planSection(evaluateDocument(q), y, 'corner', 128); if (!p.ok) throw new Error(p.reason); return p.request.key; };
    const e = setElementParam(d, 'flap-2', 'camber', 0, { scope: 'station', stationY: 480, keepSlots: false });
    const f = setElementParam(d, 'flap-2', 'incidence', 20, { scope: 'station', stationY: 480, keepSlots: false });
    expect(key(f, 0)).toBe(key(d, 0));
    expect(key(f, 60)).toBe(key(d, 60));
    expect(key(f, 470)).not.toBe(key(d, 470));
    expect(key(e, 0)).toBe(key(d, 0));
  });
  it('an unsolvable draft is kept and says what to change', () => {
    const d = setSlot(startFrom('spoon'), 'flap-1', { gap: 9, overlap: 8 }, { scope: 'span', keepSlots: true }).doc;
    const hit = setElementParam(d, 'flap-1', 'dz', readParam(d, 'flap-1', 'dz', 'span') - 14, { scope: 'span', keepSlots: false });
    const defects = findDefects(evaluateDocument(hit));
    expect(defects.some((q) => q.severity === 'error' && q.at && q.fix.length > 10)).toBe(true);
    const p = planSection(evaluateDocument(hit), 0, 'corner', 128);
    if (!p.ok) throw new Error(p.reason);
    expect(() => solvePanels(p.request.elements.map((e) => ({ id: e.elementId, xz: e.contour, lifting: true })))).toThrow(/intersect/);
    expect(findDefects(evaluateDocument(d))).toEqual([]);
  });
});

describe('Analysis export', () => {
  it.each([['RW-01', seed], ['Low drag', startFrom('low-drag')], ['Built from blank', fromBlank()]] as const)('%s: every solid is closed in both positions and agrees with the editor cuts', (_n, d) => {
    const ev = evaluateDocument(d);
    for (const pose of ['corner', 'straight'] as const) {
      const set = buildSurfaces(ev, pose);
      expect(set.entries.filter((e) => !e.closed).map((e) => e.solid)).toEqual([]);
      expect(new Set(set.entries.map((e) => e.solid)).size).toBe(set.entries.length);
      expect(set.omitted.every((o) => o.includes('fastener'))).toBe(true);
      expect(set.stl.match(/^solid /gm)!.length).toBe(set.entries.length);
      // Slice the exported triangles and measure them against the outline the solver gets, metres against millimetres.
      const y = 163.3;
      for (const e of cutStation(ev, y, pose, 512).elements) {
        const meshes = set.meshes.filter((m) => m.body.cut(y)?.kind === 'lifting' && m.body.partId === e.elementId);
        expect(meshes.length).toBe(1);
        const { positions: P, indices: I } = meshes[0].mesh;
        let worst = 0;
        let crossings = 0;
        for (let t = 0; t < I.length; t += 3) for (let k = 0; k < 3; k++) {
          const [a, b] = [I[t + k] * 3, I[t + ((k + 1) % 3)] * 3];
          if ((P[a + 1] - y) * (P[b + 1] - y) >= 0) continue;
          const s = (y - P[a + 1]) / (P[b + 1] - P[a + 1]);
          crossings++;
          if (crossings % 9 === 0) worst = Math.max(worst, polylineGap(new Float64Array([P[a] + s * (P[b] - P[a]), P[a + 2] + s * (P[b + 2] - P[a + 2])]), e.contour).gap);
        }
        expect(crossings).toBeGreaterThan(100);
        expect(worst, `${e.elementId} ${pose}`).toBeLessThan(0.02);
      }
    }
  });
  it('writes metres in STL and an archive whose directory matches its files', () => {
    const ev = evaluateDocument(startFrom('single'));
    const set = buildSurfaces(ev, 'corner');
    const xs = [...set.stl.slice(0, 400_000).matchAll(/vertex (\S+) (\S+) (\S+)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
    const P = set.meshes[0].mesh.positions;
    const first = designToSI([P[set.meshes[0].mesh.indices[0] * 3], P[set.meshes[0].mesh.indices[0] * 3 + 1], P[set.meshes[0].mesh.indices[0] * 3 + 2]]);
    xs[0].forEach((v, i) => expect(v).toBeCloseTo(first[i], 7));
    expect(Math.max(...xs.map((v) => Math.abs(v[1])))).toBeLessThan(1);
    const zip = analysisArchive(startFrom('single'), ev, ['corner']);
    const v = new DataView(zip.buffer);
    const end = zip.length - 22;
    expect(v.getUint32(end, true)).toBe(0x06054b50);
    const count = v.getUint16(end + 10, true);
    let at = v.getUint32(end + 16, true);
    const names: string[] = [];
    for (let i = 0; i < count; i++) {
      expect(v.getUint32(at, true)).toBe(0x02014b50);
      const [size, len, local] = [v.getUint32(at + 24, true), v.getUint16(at + 28, true), v.getUint32(at + 42, true)];
      const name = new TextDecoder().decode(zip.slice(at + 46, at + 46 + len));
      names.push(name);
      expect(v.getUint32(local, true)).toBe(0x04034b50);
      if (name.endsWith('.json')) expect(() => JSON.parse(new TextDecoder().decode(zip.slice(local + 30 + len, local + 30 + len + size)))).not.toThrow();
      at += 46 + len;
    }
    expect(names).toEqual(['corner/rear-wing.stl', 'corner/manifest.json', 'design.strata.json']);
  });
  it('writes a GLB whose header, bounds and node tags are consistent', () => {
    const ev = evaluateDocument(seed);
    const glb = buildGlb(ev, 'straight', 'RW-01');
    const v = new DataView(glb.buffer);
    expect([v.getUint32(0, true), v.getUint32(4, true), v.getUint32(8, true)]).toEqual([0x46546c67, 2, glb.length]);
    const n = v.getUint32(12, true);
    const j = JSON.parse(new TextDecoder().decode(glb.slice(20, 20 + n)));
    expect(j.nodes.length).toBe(ev.bodies.length);
    expect(j.nodes[0].extras.partId).toBe(ev.bodies[0].partId);
    const top = Math.max(...j.meshes.map((m: any) => j.accessors[m.primitives[0].attributes.POSITION].max[1]));
    let z = 0;
    for (const b of ev.bodies) { const q = b.tessellate('render').positions; for (let i = 2; i < q.length; i += 3) z = Math.max(z, q[i]); }
    expect(top).toBeCloseTo(designToScene([0, 0, z])[1], 2);
  });
});
