import type { DesignDocument, StationValues } from './document';
import { ElementLoft, Spine } from '../geometry/loft';
import { cosineSample, sectionPoint, trailingEdge, type SectionParams } from '../geometry/section';
import { elementOf, followTrailingEdge, inScope, quiet, replacePart, type EditOptions } from './commands';

/**
 * Slot placement as a constraint: put a flap so that the smallest distance to the element in front
 * is `gap` and its nose sits `overlap` ahead of that element's trailing edge. Overlap fixes X and
 * the gap then fixes Z, so the two can be set independently.
 */
export interface SlotTarget { gap: number; overlap: number }

const N = 96;
/** Part of a contour facing the slot, as a polyline: aft half of the front element, fore part of the flap. */
function facing(p: SectionParams, from: number, to: number): Float64Array {
  const pts: number[] = [];
  const us = Array.from({ length: N + 1 }, (_, i) => cosineSample(i, N)).filter((u) => u >= from && u <= to);
  const up = us.map((u) => sectionPoint(p, u, 1));
  const lo = us.map((u) => sectionPoint(p, u, -1));
  // Run through the closed end (the trailing edge, or the nose) without a gap in the polyline.
  const run = to >= 1 ? [...up, ...lo.reverse().slice(1)] : [...up.reverse(), ...lo.slice(1)];
  for (const [x, z] of run) pts.push(x, z);
  return Float64Array.from(pts);
}

/** Squared distances from every vertex of one polyline to the segments of the other, offset by (dx,dz). */
function nearest2(p: Float64Array, px: number, pz: number, q: Float64Array, qx: number, qz: number, best: number): number {
  for (let j = 0; j + 3 < q.length; j += 2) {
    const ax = q[j] + qx;
    const az = q[j + 1] + qz;
    const dx = q[j + 2] + qx - ax;
    const dz = q[j + 3] + qz - az;
    const l2 = dx * dx + dz * dz || 1e-300;
    for (let i = 0; i < p.length; i += 2) {
      const ex = p[i] + px - ax;
      const ez = p[i + 1] + pz - az;
      let s = (ex * dx + ez * dz) / l2;
      s = s < 0 ? 0 : s > 1 ? 1 : s;
      const fx = ex - s * dx;
      const fz = ez - s * dz;
      const d = fx * fx + fz * fz;
      if (d < best) best = d;
    }
  }
  return best;
}
const distance = (a: Float64Array, b: Float64Array, dx: number, dz: number): number =>
  Math.sqrt(nearest2(b, dx, dz, a, 0, 0, nearest2(a, 0, 0, b, dx, dz, Infinity)));

/** Leading-edge position that meets the target above the front element, or null when no such position exists. */
export function placeInSlot(front: SectionParams, flap: SectionParams, t: SlotTarget): [number, number] | null {
  const f: SectionParams = { ...flap, x: 0, z: 0 };
  const a = facing(front, 0.5, 1);
  const b = facing(f, 0, 0.75);
  let nose = Infinity;
  for (let i = 0; i < b.length; i += 2) nose = Math.min(nose, b[i]);
  const [tx, tz] = trailingEdge(front);
  const x = tx - t.overlap - nose;
  let hi = tz + t.gap + 0.25 * flap.chord + 30;
  let dHi = distance(a, b, x, hi);
  if (dHi < t.gap) return null;
  // Lowering the flap by the spare clearance can never overshoot the target, so walk down safely and
  // stop at the first height that is close. From there the exact root is bracketed.
  let lo = -Infinity;
  let dLo = 0;
  for (let i = 0; i < 80; i++) {
    const spare = dHi - t.gap;
    const z = hi - Math.max(spare * 1.02, 0.02);
    if (z < tz - flap.chord) return null;
    const d = distance(a, b, x, z);
    if (d < t.gap) { lo = z; dLo = d; break; }
    hi = z; dHi = d;
  }
  if (lo === -Infinity) return null;
  for (let i = 0; i < 40 && hi - lo > 1e-10; i++) {
    let m = lo + ((hi - lo) * (t.gap - dLo)) / (dHi - dLo);
    if (i % 3 === 2 || !(m > lo && m < hi)) m = (lo + hi) / 2;
    const d = distance(a, b, x, m);
    if (Math.abs(d - t.gap) < 1e-11) return [x, m];
    if (d >= t.gap) { hi = m; dHi = d; } else { lo = m; dLo = d; }
  }
  return [x, (lo + hi) / 2];
}

export interface SlotResult { doc: DesignDocument; conflict: string | null }

/** Place an element behind the one in front of it at every station in scope. */
export function setSlot(doc: DesignDocument, id: string, target: SlotTarget, opt: EditOptions): SlotResult {
  const order = doc.assembly.elementOrder;
  const i = order.indexOf(id);
  if (i < 1) return { doc, conflict: 'The first element has no slot in front of it.' };
  if (!(target.gap > 0)) return { doc, conflict: 'The gap must be larger than zero.' };
  const spine = new Spine(doc.assembly);
  const part = elementOf(doc, id);
  const front = new ElementLoft(elementOf(doc, order[i - 1]), spine);
  const own = new ElementLoft(part, spine);
  const at = (y: number) => placeInSlot(front.paramsAt(y), own.paramsAt(y), target);
  const hit = inScope(doc, part.stations, opt);
  const h = 0.4;
  let conflict: string | null = null;
  const last = part.stations.length - 1;
  const stations = part.stations.map((s, k) => {
    if (!hit(s)) return s;
    const p = at(s.y);
    if (!p) {
      conflict ??= target.overlap < -target.gap
        ? `The flap nose is ${(-target.overlap).toFixed(1)} mm behind the trailing edge, so the gap cannot be ${target.gap.toFixed(1)} mm. Increase the overlap.`
        : `No position gives a ${target.gap.toFixed(1)} mm gap with ${target.overlap.toFixed(1)} mm overlap at Y ${s.y.toFixed(0)}. Reduce the overlap or the flap incidence.`;
      return s;
    }
    const v: StationValues = { ...s.v, dx: p[0] - part.origin.x, dz: p[1] - part.origin.z - spine.rise(s.y) };
    let m = s.m;
    if (opt.scope === 'span') {
      const a = k === 0 ? p : at(s.y - h);
      const b = k === last ? p : at(s.y + h);
      const w = k === 0 || k === last ? h : 2 * h;
      const [ra, rb] = [spine.rise(k === 0 ? s.y : s.y - h), spine.rise(k === last ? s.y : s.y + h)];
      if (a && b) m = { ...m, dx: quiet((b[0] - a[0]) / w), dz: quiet((b[1] - rb - a[1] + ra) / w) };
    }
    return { ...s, v, m };
  });
  if (conflict) return { doc, conflict };
  const next = replacePart(doc, { ...part, stations });
  return { doc: opt.keepSlots ? followTrailingEdge(doc, next, id) : next, conflict: null };
}
