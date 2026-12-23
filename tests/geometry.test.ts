import { describe, expect, it } from 'vitest';
import { installedSeedDocument } from '../src/model/seed';
import { setCentreDip, setElementParam } from '../src/model/commands';
import { cutStation, evaluateDocument, nearestCleanStation } from '../src/geometry/evaluate';
import { rotateContour, poseMatrix, rotatePlanar } from '../src/geometry/motion';
import { findDefects, guideChecks, slotGaps } from '../src/geometry/checks';
import { polylineGap } from '../src/geometry/planar';
import { registerPart, type EvaluatedBody } from '../src/parts/registry';
import { planSection } from '../src/solver/section';
import type { DesignDocument, Part } from '../src/model/document';
import type { MeshData } from '../src/geometry/mesh';

const doc = installedSeedDocument();
const ev = evaluateDocument(doc);
const motion = doc.assembly.motion;

describe('Motion', () => {
  it('returns to the exact Corner coordinates after any number of poses', () => {
    const at = () => cutStation(ev, 0, 'corner', 96).elements.map((e) => [...e.contour]);
    const first = at();
    for (let i = 0; i < 500; i++) cutStation(ev, 0, 'straight', 8);
    expect(at()).toEqual(first);
  });
  it('is rigid, and the matrix the renderer uses matches the planar rotation the solver uses', () => {
    const c = cutStation(ev, 0, 'corner', 40).elements[2].contour;
    const r = rotateContour(motion, motion.straightAngle, c);
    const M = poseMatrix(motion, motion.straightAngle);
    for (let i = 0; i < c.length; i += 2) {
      const [x, z] = rotatePlanar(motion, motion.straightAngle, c[i], c[i + 1]);
      expect(M[0] * c[i] + M[8] * c[i + 1] + M[12]).toBeCloseTo(x, 9);
      expect(M[2] * c[i] + M[10] * c[i + 1] + M[14]).toBeCloseTo(z, 9);
      expect(Math.hypot(r[i] - motion.axisX, r[i + 1] - motion.axisZ)).toBeCloseTo(Math.hypot(c[i] - motion.axisX, c[i + 1] - motion.axisZ), 9);
    }
  });
  it('keeps clearance through the whole travel, not only at the endpoints', () => {
    const cut = cutStation(ev, 0, 'corner', 96).elements;
    const gaps = Array.from({ length: 31 }, (_, i) => {
      const a = motion.cornerAngle + ((motion.straightAngle - motion.cornerAngle) * i) / 30;
      const f1 = rotateContour(motion, a, cut[1].contour);
      const f2 = rotateContour(motion, a, cut[2].contour);
      return [polylineGap(cut[0].contour, f1).gap, polylineGap(f1, f2).gap];
    });
    console.log('main–flap 1 gap through travel', gaps.filter((_, i) => i % 5 === 0).map((g) => g[0].toFixed(2)).join(' '));
    for (let i = 1; i < gaps.length; i++) expect(gaps[i][0]).toBeGreaterThan(gaps[i - 1][0] - 1e-9);
    for (const g of gaps) expect(g[1]).toBeCloseTo(gaps[0][1], 6);
    expect(gaps[0][0]).toBeGreaterThan(9.9);
  });
  it('leaves the outboard fixed portions and the mainplane where they are in Straight', () => {
    const a = cutStation(ev, 550, 'corner', 40);
    const b = cutStation(ev, 550, 'straight', 40);
    expect(b.elements.map((e) => [...e.contour])).toEqual(a.elements.map((e) => [...e.contour]));
    expect([...cutStation(ev, 0, 'straight', 40).elements[0].contour]).toEqual([...cutStation(ev, 0, 'corner', 40).elements[0].contour]);
    expect([...cutStation(ev, 530, 'straight', 40).elements[1].contour]).not.toEqual([...cutStation(ev, 530, 'corner', 40).elements[1].contour]);
  });
});

/** Intersect a mesh with the plane Y = y and measure how far the crossings are from the solver contour. */
function meshSectionDeviation(m: MeshData, y: number, contour: Float64Array): { max: number; crossings: number } {
  const P = m.positions;
  let max = 0;
  let crossings = 0;
  for (let t = 0; t < m.indices.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = m.indices[t + e] * 3;
    const b = m.indices[t + ((e + 1) % 3)] * 3;
    if ((P[a + 1] - y) * (P[b + 1] - y) >= 0) continue;
    const s = (y - P[a + 1]) / (P[b + 1] - P[a + 1]);
    const p = new Float64Array([P[a] + s * (P[b] - P[a]), P[a + 2] + s * (P[b + 2] - P[a + 2])]);
    crossings++;
    max = Math.max(max, polylineGap(p, contour).gap);
  }
  return { max, crossings };
}

describe('One geometry for display, cuts and solver', () => {
  it('render and analysis meshes agree with the exact section to 0.02 mm, away from mesh stations', () => {
    const d = evaluateDocument(setElementParam(setCentreDip(doc, 24), 'flap-1', 'incidence', 12, { scope: 'centre', keepSlots: true }));
    const out: string[] = [];
    for (const [q, limit] of [['render', 0.03], ['analysis', 0.02]] as const) {
      let worst = 0;
      for (const y of [7.7, 163.3, -391.9]) {
        const cut = cutStation(d, y, 'corner', 1024);
        for (const e of cut.elements) {
          const body = d.bodies.find((b) => { const c = b.cut(y); return c?.kind === 'lifting' && c.elementId === e.elementId; })!;
          const r = meshSectionDeviation(body.tessellate(q), y, e.contour);
          expect(r.crossings).toBeGreaterThan(50);
          worst = Math.max(worst, r.max);
        }
      }
      out.push(`${q} ${worst.toFixed(4)} mm`);
      expect(worst).toBeLessThan(limit);
    }
    console.log('mesh to section deviation:', out.join(', '));
  });
  it('mesh normals are unit length and face out of the solid', () => {
    for (const b of ev.bodies) {
      const m = b.tessellate('render');
      let flipped = 0;
      for (let t = 0; t < m.indices.length; t += 3) {
        const [a, c, d] = [m.indices[t] * 3, m.indices[t + 1] * 3, m.indices[t + 2] * 3];
        const u = [0, 1, 2].map((k) => m.positions[c + k] - m.positions[a + k]);
        const v = [0, 1, 2].map((k) => m.positions[d + k] - m.positions[a + k]);
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const area = Math.hypot(...n);
        if (area < 1e-6) continue;
        const avg = [0, 1, 2].map((k) => m.normals[a + k] + m.normals[c + k] + m.normals[d + k]);
        if ((n[0] * avg[0] + n[1] * avg[1] + n[2] * avg[2]) / area < 0) flipped++;
      }
      for (let i = 0; i < m.normals.length; i += 3) expect(Math.abs(Math.hypot(m.normals[i], m.normals[i + 1], m.normals[i + 2]) - 1)).toBeLessThan(1e-4);
      expect(flipped, b.id).toBe(0);
    }
  });
});

describe('Invalid sections and defects', () => {
  it('refuses cuts through hardware and names the nearest clean station', () => {
    const cut = cutStation(ev, 112, 'corner', 40);
    expect(cut.ok).toBe(false);
    if (!cut.ok) { expect(cut.reason).toMatch(/pylon/); expect(planSection(ev, cut.nearestCleanY!, 'corner', 128).ok).toBe(true); }
    expect(cutStation(ev, 533, 'corner', 40).ok).toBe(false);
    expect(cutStation(ev, 900, 'corner', 40).ok).toBe(false);
    expect(nearestCleanStation(ev, 0)).toBe(0);
  });
  it('reports a collision with its part and keeps the draft', () => {
    const d = evaluateDocument(setElementParam(doc, 'flap-1', 'dz', -14, { scope: 'span', keepSlots: false }));
    const hit = findDefects(d).find((q) => q.id.startsWith('hit:main|flap-1'));
    expect(hit?.severity).toBe('error');
    expect(hit?.fix.length).toBeGreaterThan(5);
    expect(findDefects(ev)).toEqual([]);
  });
  it('Guide flags a dip that leaves the envelope and a slot outside 8–12 mm', () => {
    const dip = guideChecks(evaluateDocument(setCentreDip(doc, 30))).find((c) => c.id === 'profile-volume');
    expect(dip?.state).toBe('violation');
    const slot = guideChecks(evaluateDocument(setElementParam(doc, 'flap-2', 'dz', 6, { scope: 'span', keepSlots: false }))).find((c) => c.id === 'slot-gap');
    expect(slot?.state).toBe('violation');
    expect(guideChecks(ev).filter((c) => c.state === 'unchecked').map((c) => c.id)).toEqual(['endplate-volume', 'pylon-volume']);
    expect(guideChecks(ev).find((c) => c.id === 'mechanism')?.state).toBe('pass');
    expect(slotGaps(ev, 0, 'straight', 128)[0].gap).toBeCloseTo(34.15, 1);
  });
});

describe('Extension contract', () => {
  it('a new fixed part registers without changes to the wing editor, renderer or solver', () => {
    const box = (id: string): EvaluatedBody => ({
      id: `${id}/body`, partId: id, patch: 'test_beam', label: 'Beam', group: 'fixed', span: [-20, 20],
      tessellate: () => ({ positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), normals: new Float32Array(12), uvs: new Float32Array(8), indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]), groups: [{ finish: 'graphite', start: 0, count: 12 }] }),
      cut: (y) => (Math.abs(y) <= 20 ? { kind: 'hardware', bodyId: `${id}/body`, label: 'Beam', group: 'fixed' } : null),
      signature: () => new Float64Array([1, 2, 3]),
    });
    const withBeam: DesignDocument = { ...doc, assembly: { ...doc.assembly, parts: [...doc.assembly.parts, { id: 'beam', kind: 'test-beam', name: 'Beam' } as unknown as Part] } };
    expect(() => evaluateDocument(withBeam)).toThrow(/No part definition/);
    const off = registerPart({ kind: 'test-beam', evaluate: (p) => [box(p.id)] });
    try {
      const e = evaluateDocument(withBeam);
      expect(e.bodies.some((b) => b.patch === 'test_beam')).toBe(true);
      expect(e.shapeHash()).not.toBe(ev.shapeHash());
      const blocked = planSection(e, 0, 'corner', 128);
      expect(blocked.ok).toBe(false);
      expect(planSection(e, 60, 'corner', 128).ok).toBe(true);
      const moved = setElementParam(withBeam, 'flap-2', 'chord', 92, { scope: 'span', keepSlots: true });
      expect(moved.assembly.parts.at(-1)).toBe(withBeam.assembly.parts.at(-1));
      expect(() => registerPart({ kind: 'test-beam', evaluate: () => [] })).toThrow(/already/);
    } finally { off(); }
  });
});
