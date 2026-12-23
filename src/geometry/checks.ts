import type { EvaluatedAssembly } from './evaluate';
import { cutStation } from './evaluate';
import { insidePolygon, polylineGap, polylinesIntersect, selfIntersects } from './planar';
import { sectionPoint, cosineSample, trailingEdge } from './section';
import { roundedOutline, outlineToContour } from './outline';
import type { PoseName } from '../model/document';
import type { Vec3 } from '../core/frames';

/**
 * Corner-pose profile volume as transcribed in the implementation brief (reference volume 30,
 * paragraph 30). It constrains the profiles only.
 */
export const PROFILE_ENVELOPE = {
  source: 'FIA 2026 Section C Issue 21, reference volume 30 (as transcribed in the brief)',
  xMin: 165, xMax: 630, absY: 575, zMax: 880, zBase: 725, rampFrom: 150, rampSlope: 60 / 425,
} as const;

export const envelopeFloor = (y: number): number =>
  Math.max(PROFILE_ENVELOPE.zBase, PROFILE_ENVELOPE.zBase + (Math.abs(y) - PROFILE_ENVELOPE.rampFrom) * PROFILE_ENVELOPE.rampSlope);

/** Signed clearance to the envelope, mm. Negative means outside. */
export function envelopeClearance(p: Readonly<Vec3>): { clearance: number; face: string } {
  const E = PROFILE_ENVELOPE;
  const [x, y, z] = p;
  const slope = Math.abs(y) > E.rampFrom ? Math.hypot(1, E.rampSlope) : 1;
  const c: [number, string][] = [
    [x - E.xMin, 'forward limit XR 165'],
    [E.xMax - x, 'rear limit XR 630'],
    [E.absY - Math.abs(y), 'span limit |Y| 575'],
    [E.zMax - z, 'upper limit Z 880'],
    [(z - envelopeFloor(y)) / slope, 'underside'],
  ];
  let best = c[0];
  for (const k of c) if (k[0] < best[0]) best = k;
  return { clearance: best[0], face: best[1] };
}

export type CheckState = 'pass' | 'warning' | 'violation' | 'unchecked';
export interface CheckResult {
  id: string;
  title: string;
  article: string;
  state: CheckState;
  detail: string;
  /** Nearest offending or limiting point, in the design frame. */
  point?: Vec3;
  value?: number;
}

export interface EnvelopeScan { samples: number; min: number; point: Vec3; face: string }

/** Dense sample of every trimmed profile surface in Corner pose. */
export function scanEnvelope(ev: EvaluatedAssembly, nu = 60, dy = 9): EnvelopeScan {
  let min = Infinity;
  let point: Vec3 = [0, 0, 0];
  let face = '';
  let samples = 0;
  const yl = -ev.ctx.trimAbsY(-1);
  const yr = ev.ctx.trimAbsY(1);
  const ny = Math.ceil((yr - yl) / dy);
  for (const id of ev.assembly.elementOrder) {
    const loft = ev.loft(id);
    for (let j = 0; j <= ny; j++) {
      const y = yl + ((yr - yl) * j) / ny;
      const p = loft.paramsAt(y);
      for (let i = 0; i <= nu; i++)
        for (const side of [1, -1] as const) {
          const [x, z] = sectionPoint(p, cosineSample(i, nu), side);
          const c = envelopeClearance([x, y, z]);
          samples++;
          if (c.clearance < min) { min = c.clearance; point = [x, y, z]; face = c.face; }
        }
    }
  }
  return { samples, min, point, face };
}

export interface SlotGap { from: string; to: string; gap: number; a: [number, number]; b: [number, number]; overlap: number }

/** Slot measurement in one section plane: smallest distance, and streamwise overlap at the trailing edge. */
export function slotGaps(ev: EvaluatedAssembly, y: number, pose: PoseName, n = 96): SlotGap[] {
  const cut = cutStation(ev, y, pose, n);
  const out: SlotGap[] = [];
  for (let i = 0; i + 1 < cut.elements.length; i++) {
    const a = cut.elements[i];
    const b = cut.elements[i + 1];
    const g = polylineGap(a.contour, b.contour);
    let nose = Infinity;
    for (let k = 0; k < b.contour.length; k += 2) nose = Math.min(nose, b.contour[k]);
    const crossing = polylinesIntersect(a.contour, b.contour);
    out.push({ from: a.elementId, to: b.elementId, gap: crossing ? 0 : g.gap, a: g.from, b: g.to, overlap: a.contour[0] - nose });
  }
  return out;
}

export interface Defect { id: string; severity: 'error' | 'warning'; partId: string; message: string; fix: string }

/** Geometric validity. Runs in Sandbox as well as Guide, and never discards the draft. */
export function findDefects(ev: EvaluatedAssembly): Defect[] {
  const defects: Defect[] = [];
  const trim = Math.min(ev.ctx.trimAbsY(-1), ev.ctx.trimAbsY(1));
  const stations = [0, 150, 300, 450, trim - 0.01];
  const name = (id: string) => ev.assembly.parts.find((p) => p.id === id)?.name ?? id;
  for (const id of ev.assembly.elementOrder) {
    const loft = ev.loft(id);
    for (const y of stations) {
      const p = loft.paramsAt(y);
      if (!(p.chord > 1) || !(p.thickness > 0)) {
        defects.push({ id: `solid:${id}`, severity: 'error', partId: id, message: `${name(id)} has no positive thickness at Y ${y.toFixed(0)}`, fix: 'Increase chord or thickness.' });
        break;
      }
    }
  }
  if (defects.length) return defects;
  for (const pose of ['corner', 'straight'] as const) {
    const seen = new Set<string>();
    for (const y of stations) {
      const cut = cutStation(ev, y, pose, 40);
      for (const e of cut.elements)
        if (!seen.has(e.elementId) && selfIntersects(e.contour)) {
          seen.add(e.elementId);
          defects.push({ id: `self:${e.elementId}:${pose}`, severity: 'error', partId: e.elementId, message: `${e.label} crosses itself at Y ${y.toFixed(0)}`, fix: 'Reduce camber or increase thickness.' });
        }
      for (let i = 0; i < cut.elements.length; i++)
        for (let j = i + 1; j < cut.elements.length; j++) {
          const a = cut.elements[i];
          const b = cut.elements[j];
          const key = `${a.elementId}|${b.elementId}`;
          if (seen.has(key)) continue;
          if (polylinesIntersect(a.contour, b.contour)) {
            seen.add(key);
            defects.push({
              id: `hit:${key}:${pose}`, severity: 'error', partId: b.elementId,
              message: `${a.label} and ${b.label} intersect at Y ${y.toFixed(0)} in ${pose === 'corner' ? 'Corner' : 'Straight'}`,
              fix: 'Move the flap away, or turn on Keep slots before changing the upstream element.',
            });
          }
        }
    }
  }
  for (const part of ev.assembly.parts) {
    if (part.kind !== 'endplate') continue;
    const poly = outlineToContour(roundedOutline(part.outline, 3));
    for (const id of ev.assembly.elementOrder) {
      const p = ev.loft(id).paramsAt(part.side * part.innerY);
      const probes: [number, number][] = [trailingEdge(p), sectionPoint(p, 0, 1), sectionPoint(p, 0.3, 1), sectionPoint(p, 0.3, -1)];
      if (probes.some(([x, z]) => !insidePolygon(poly, x, z)))
        defects.push({ id: `mount:${part.id}:${id}`, severity: 'warning', partId: id, message: `${name(id)} reaches past the ${part.name.toLowerCase()} outline`, fix: 'Lower the tip rise or shorten the chord. Endplate editing arrives in Stage 02.' });
    }
  }
  return defects;
}

/** Implemented Guide checks plus an explicit list of what has not been checked. */
export function guideChecks(ev: EvaluatedAssembly): CheckResult[] {
  const scan = scanEnvelope(ev);
  const envState: CheckState = scan.min < 0 ? 'violation' : scan.min < 1 ? 'warning' : 'pass';
  const trim = Math.min(ev.ctx.trimAbsY(-1), ev.ctx.trimAbsY(1));
  const step = 23;
  let lo = { gap: Infinity, y: 0, pair: '' };
  let hi = { gap: -Infinity, y: 0, pair: '' };
  let count = 0;
  for (let y = -Math.floor(trim / step) * step; y <= trim; y += step) {
    const gaps = slotGaps(ev, y, 'corner', 64);
    if (gaps.length !== ev.assembly.elementOrder.length - 1) continue;
    count++;
    for (const g of gaps) {
      if (g.gap < lo.gap) lo = { gap: g.gap, y, pair: `${g.from} to ${g.to}` };
      if (g.gap > hi.gap) hi = { gap: g.gap, y, pair: `${g.from} to ${g.to}` };
    }
  }
  const slotBad = lo.gap < 8 || hi.gap > 12;
  const worst = 8 - lo.gap > hi.gap - 12 ? lo : hi;
  return [
    {
      id: 'profile-volume', title: 'Profiles inside reference volume', article: 'Reference volume 30 · Corner', state: envState,
      detail: scan.min < 0 ? `${(-scan.min).toFixed(2)} mm outside the ${scan.face}` : `${scan.min.toFixed(2)} mm to the ${scan.face}`,
      point: scan.point, value: scan.min,
    },
    {
      id: 'slot-gap', title: 'Slot gap 8–12 mm', article: 'C3.11 · Corner', state: slotBad ? 'violation' : 'pass',
      detail: slotBad ? `${worst.gap.toFixed(2)} mm, ${worst.pair}, Y ${worst.y}` : `${lo.gap.toFixed(2)} to ${hi.gap.toFixed(2)} mm. Section-plane estimate at ${count} stations, not a spherical gauge`,
      value: worst.gap,
    },
    { id: 'endplate-volume', title: 'Endplate volume', article: 'Reference volume 31', state: 'unchecked', detail: 'Not implemented' },
    { id: 'pylon-volume', title: 'Pylon volume', article: 'Reference volume 32', state: 'unchecked', detail: 'Not implemented' },
    { id: 'mechanism', title: 'Moving mechanism', article: 'C3.11.6', state: 'unchecked', detail: 'Geometry follows the brief. No article check yet' },
  ];
}
