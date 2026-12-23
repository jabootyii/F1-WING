import type { WingElementPart } from '../model/document';
import { cosineSample, localTangent, sectionContour, sectionPoint, type SectionParams } from '../geometry/section';
import { DEG } from '../core/units';
import type { ElementLoft } from '../geometry/loft';
import type { MeshData, MeshGroup, Tessellation } from '../geometry/mesh';
import type { AssemblyContext, EvaluatedBody, MotionGroup, PartDefinition } from './registry';

const DENSITY: Record<Tessellation, { nu: number; dy: number }> = {
  drag: { nu: 36, dy: 26 },
  render: { nu: 88, dy: 7 },
  analysis: { nu: 96, dy: 9 },
};

/** How far the upper finish wraps under the nose, as a chord fraction. Display only. */
const PAINT_WRAP = 0.012;

/** End planes that lean with a tilted endplate, as Y at a height. */
export interface EndTrim {
  start?: (z: number) => number; end?: (z: number) => number;
  /** Which ends meet an endplate. Analysis surfaces continue a little way into it there. */
  seated?: [boolean, boolean];
}
/** Depth of that overlap, mm. Without it the end cap and the plate would share one coincident face. */
export const SEAT_DEPTH = 1.2;

/** Closed solid between two stations: upper skin, lower skin and planar end caps. */
export function tessellateSpan(loft: ElementLoft, y0: number, y1: number, quality: Tessellation, trim: EndTrim = {}): MeshData {
  const { nu, dy } = DENSITY[quality];
  const ny = Math.max(2, Math.ceil((y1 - y0) / dy));
  const rows = ny + 1;
  const cols = nu + 1;
  const skin = rows * cols;
  const total = skin * 2 + cols * 4;
  const positions = new Float64Array(total * 3);
  const normals = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);

  const U = Array.from({ length: cols }, (_, i) => cosineSample(i, nu));
  const h = 0.25;
  for (let r = 0; r < rows; r++) {
    const y = r === ny ? y1 : y0 + ((y1 - y0) * r) / ny;
    const p = loft.paramsAt(y);
    const pa = loft.paramsAt(y - h);
    const pb = loft.paramsAt(y + h);
    const cs = Math.cos(p.incidence * DEG);
    const sn = Math.sin(p.incidence * DEG);
    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? 1 : -1;
      let arc = 0;
      let px = 0;
      let pz = 0;
      for (let i = 0; i < cols; i++) {
        const u = U[i];
        const v = s * skin + r * cols + i;
        let [x, z] = sectionPoint(p, u, side as 1 | -1);
        let yv = y;
        const lean = r === 0 ? trim.start : r === ny ? trim.end : undefined;
        // On a leaning end plane Y depends on height and height on Y. The slopes are small, so this settles fast.
        if (lean) for (let k = 0; k < 6; k++) { yv = lean(z); [x, z] = sectionPoint(loft.paramsAt(yv), u, side as 1 | -1); }
        positions[v * 3] = x; positions[v * 3 + 1] = yv; positions[v * 3 + 2] = z;
        if (i > 0) arc += Math.hypot(x - px, z - pz);
        px = x; pz = z;
        uvs[v * 2] = side * arc; uvs[v * 2 + 1] = yv;
        const [ta, tb] = localTangent(p, u, side as 1 | -1);
        const tx = ta * cs - tb * sn;
        const tz = ta * sn + tb * cs;
        const [xa, za] = sectionPoint(pa, u, side as 1 | -1);
        const [xb, zb] = sectionPoint(pb, u, side as 1 | -1);
        const sx = (xb - xa) / (2 * h);
        const sz = (zb - za) / (2 * h);
        // T × S for the upper skin, S × T for the lower one; S = (sx, 1, sz).
        let nx = -tz * side;
        let nyv = (tz * sx - tx * sz) * side;
        let nz = tx * side;
        const l = Math.hypot(nx, nyv, nz) || 1;
        nx /= l; nyv /= l; nz /= l;
        normals[v * 3] = nx; normals[v * 3 + 1] = nyv; normals[v * 3 + 2] = nz;
      }
    }
  }

  const upper: number[] = [];
  const lowerPaint: number[] = [];
  const lower: number[] = [];
  const wrap = Math.max(1, U.findIndex((u) => u >= PAINT_WRAP));
  for (let r = 0; r < ny; r++)
    for (let i = 0; i < nu; i++) {
      const a = r * cols + i;
      const b = a + 1;
      const c = a + cols + 1;
      const d = a + cols;
      upper.push(a, b, c, a, c, d);
      const o = skin;
      (i < wrap ? lowerPaint : lower).push(o + a, o + c, o + b, o + a, o + d, o + c);
    }
  const caps: number[] = [];
  let base = skin * 2;
  for (const end of [0, 1]) {
    const r = end === 0 ? 0 : ny;
    for (let s = 0; s < 2; s++)
      for (let i = 0; i < cols; i++) {
        const src = s * skin + r * cols + i;
        const dst = base + s * cols + i;
        positions.set(positions.subarray(src * 3, src * 3 + 3), dst * 3);
        const lean = end === 0 ? trim.start : trim.end;
        const k = lean ? lean(1) - lean(0) : 0;
        const l = Math.hypot(1, k) * (end === 0 ? -1 : 1);
        normals[dst * 3 + 1] = 1 / l; normals[dst * 3 + 2] = -k / l;
        uvs[dst * 2] = positions[src * 3]; uvs[dst * 2 + 1] = positions[src * 3 + 2];
      }
    for (let i = 0; i < nu; i++) {
      const a = base + i;          // upper i
      const b = base + i + 1;      // upper i+1
      const c = base + cols + i + 1; // lower i+1
      const d = base + cols + i;   // lower i
      const tris: number[][] = [];
      if (i > 0) tris.push([a, d, c]);
      if (i < nu - 1) tris.push([a, c, b]); else if (i === 0) tris.push([a, c, b]);
      // At the nose and at the trailing edge the quad collapses to one triangle.
      for (const [p0, p1, p2] of tris) if (end === 0) caps.push(p0, p1, p2); else caps.push(p0, p2, p1);
    }
    base += cols * 2;
  }
  const indices = new Uint32Array(upper.length + lowerPaint.length + lower.length + caps.length);
  const groups: MeshGroup[] = [];
  let o = 0;
  const push = (finish: MeshGroup['finish'], list: number[]) => {
    indices.set(list, o);
    groups.push({ finish, start: o, count: list.length });
    o += list.length;
  };
  push('pearl', upper.concat(lowerPaint));
  push('carbon', lower);
  push('cap', caps);
  return { positions, normals, uvs, indices, groups };
}

function makeBody(part: WingElementPart, loft: ElementLoft, id: string, y0: number, y1: number, group: MotionGroup, trim: EndTrim = {}): EvaluatedBody {
  return {
    id,
    partId: part.id,
    patch: `rw_${part.id.replace(/-/g, '')}`,
    label: part.name,
    group,
    span: [y0, y1],
    tessellate: (q) => {
      if (q !== 'analysis' || !trim.seated) return tessellateSpan(loft, y0, y1, q, trim);
      const [a, b] = trim.seated.map((on) => (on ? SEAT_DEPTH : 0));
      const { start, end } = trim;
      return tessellateSpan(loft, y0 - a, y1 + b, q, { start: start && ((z) => start(z) - a), end: end && ((z) => end(z) + b) });
    },
    cut: (y) => {
      if (y < y0 || y > y1) return null;
      const p: SectionParams = loft.paramsAt(y);
      return { kind: 'lifting', elementId: part.id, bodyId: id, group, chord: p.chord, incidence: p.incidence, contour: (n) => sectionContour(p, n) };
    },
    signature: () => {
      const n = 24;
      const k = 40;
      const out = new Float64Array((n + 1) * (2 * k + 1) * 3);
      let o = 0;
      for (let i = 0; i <= n; i++) {
        const y = y0 + ((y1 - y0) * i) / n;
        const c = sectionContour(loft.paramsAt(y), k);
        for (let j = 0; j < c.length; j += 2) { out[o++] = c[j]; out[o++] = y; out[o++] = c[j + 1]; }
      }
      return out;
    },
  };
}

export const wingElementDefinition: PartDefinition<WingElementPart> = {
  kind: 'wing-element',
  evaluate(part, ctx: AssemblyContext) {
    const loft = ctx.loft(part.id);
    const left = -ctx.trimAbsY(-1);
    const right = ctx.trimAbsY(1);
    const leaning = (side: -1 | 1) => ctx.assembly.parts.some((p) => 'tilt' in p && 'side' in p && p.side === side && p.tilt !== 0);
    const plated = (side: -1 | 1) => ctx.assembly.parts.some((p) => p.kind === 'endplate' && p.side === side);
    const start = leaning(-1) ? (z: number) => -ctx.trimAt(-1, z) : undefined;
    const end = leaning(1) ? (z: number) => ctx.trimAt(1, z) : undefined;
    if (!part.movableInboard) return [makeBody(part, loft, `${part.id}/full`, left, right, 'fixed', { start, end, seated: [plated(-1), plated(1)] })];
    const inb = Math.min(ctx.motion.movableToAbsY, right, -left);
    const out = ctx.motion.fixedFromAbsY;
    const bodies = [makeBody(part, loft, `${part.id}/inboard`, -inb, inb, 'moving')];
    // Nothing is left outboard when the moving part reaches the endplates.
    if (-left - out > 2) bodies.push(makeBody(part, loft, `${part.id}/outboard-l`, left, -out, 'fixed', { start, seated: [plated(-1), false] }));
    if (right - out > 2) bodies.push(makeBody(part, loft, `${part.id}/outboard-r`, out, right, 'fixed', { end, seated: [false, plated(1)] }));
    return bodies;
  },
};
