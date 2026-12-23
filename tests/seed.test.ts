import { describe, expect, it } from 'vitest';
import { SEED, installedSeedDocument, rawSeedDocument } from '../src/model/seed';
import { evaluateDocument, cutStation } from '../src/geometry/evaluate';
import { pointSetGap } from '../src/geometry/planar';
import { scanEnvelope } from '../src/geometry/checks';
import { trailingEdge } from '../src/geometry/section';
import { auditMesh } from '../src/geometry/mesh';

const raw = evaluateDocument(rawSeedDocument());
const rw = evaluateDocument(installedSeedDocument());

describe('Stage 00 · seed regression', () => {
  it('reconstructs the three trailing edges to 0.02 mm', () => {
    SEED.profiles.forEach((p, i) => {
      const [x, z] = trailingEdge(raw.loft(p.id).paramsAt(0));
      const [ex, ez] = SEED.regression.trailingEdgesXRZ[i];
      console.log(p.id, 'TE', x.toFixed(6), z.toFixed(6), 'error', (x - ex).toExponential(2), (z - ez).toExponential(2));
      expect(Math.abs(x - ex)).toBeLessThan(0.02);
      expect(Math.abs(z - ez)).toBeLessThan(0.02);
    });
  });
  it('reproduces both 10 mm centreline gaps and the Straight gaps', () => {
    for (const [pose, expected] of [['corner', [10, 10]], ['straight', [34.15, 10]]] as const) {
      const cut = cutStation(raw, 0, pose, 512);
      expect(cut.ok).toBe(true);
      expected.forEach((g, i) => {
        const { gap } = pointSetGap(cut.elements[i].contour, cut.elements[i + 1].contour);
        console.log(pose, i, gap.toFixed(4));
        expect(Math.abs(gap - g)).toBeLessThan(0.02);
      });
    }
  });
  it('keeps the trimmed profiles inside the Corner envelope on a dense sample', () => {
    const scan = scanEnvelope(rw, 160, 2);
    console.log('envelope samples', scan.samples, 'min clearance', scan.min.toFixed(3), scan.face, scan.point.map((v) => v.toFixed(1)));
    expect(scan.samples).toBeGreaterThan(500_000);
    expect(scan.min).toBeGreaterThan(0);
  });
  it('produces closed, consistently oriented solids', () => {
    for (const b of rw.bodies) for (const q of ['drag', 'render', 'analysis'] as const) {
      if (b.id.includes('fasteners') && q !== 'analysis') continue;
      const a = auditMesh(b.tessellate(q));
      if (q === 'analysis') console.log(b.id.padEnd(24), a);
      expect(a.boundaryEdges, b.id).toBe(0);
      expect(a.nonManifoldEdges, b.id).toBe(0);
      expect(a.inconsistentEdges, b.id).toBe(0);
      expect(a.volume, b.id).toBeGreaterThan(0);
    }
  });
});
