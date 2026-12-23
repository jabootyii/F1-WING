import type { EvaluatedAssembly } from './evaluate';
import { cutStation } from './evaluate';
import { insidePolygon, polylineGap, polylinesIntersect, selfIntersects } from './planar';
import { sectionPoint, cosineSample, measureSection, surfaceHeight, trailingEdge } from './section';
import { roundedOutline, outlineToContour } from './outline';
import { hasMotion, isWingElement, wingStations, type PoseName } from '../model/document';
import { rotatePlanar } from './motion';
import { sweep } from './sweep';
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

export interface Defect {
  id: string;
  severity: 'error' | 'warning';
  partId: string;
  message: string;
  fix: string;
  /** Where it is, in the design frame and in the pose it was found in. Marked on the model. */
  at?: Vec3;
}

/** Thinnest manufacturable-looking edge kept without a warning, mm across the section at 97% chord. */
const THIN = 0.35;

/** Geometric validity. Runs in Sandbox as well as Guide, and never discards the draft. */
export function findDefects(ev: EvaluatedAssembly): Defect[] {
  const defects: Defect[] = [];
  const { assembly } = ev;
  if (!assembly.elementOrder.length) return defects;
  const left = -ev.ctx.trimAbsY(-1) + 0.01;
  const right = ev.ctx.trimAbsY(1) - 0.01;
  const raw = [left, right, ...wingStations(assembly).filter((y) => y > left && y < right)];
  for (let k = -5; k <= 5; k++) raw.push((k / 5.5) * Math.min(right, -left));
  const sorted = [...new Set(raw)].sort((a, b) => a - b);
  const stations = assembly.linked ? sorted.filter((y) => y >= 0) : sorted;
  const name = (id: string) => assembly.parts.find((p) => p.id === id)?.name ?? id;
  const at = (y: number) => `at Y ${y.toFixed(0)}`;
  for (const id of assembly.elementOrder) {
    const loft = ev.loft(id);
    let worst = Infinity;
    for (const y of stations) {
      const p = loft.paramsAt(y);
      const thick = (u: number) => surfaceHeight(p, u, 1) - surfaceHeight(p, u, -1);
      let least = Infinity;
      let u0 = 0.5;
      for (let i = 1; i < 32; i++) { const u = i / 32; const t = thick(u); if (t < least) { least = t; u0 = u; } }
      if (!(p.chord > 1) || !(least > 0)) {
        const [x, z] = sectionPoint(p, u0, 1);
        defects.push({ id: `solid:${id}`, severity: 'error', partId: id, message: `${name(id)}: the upper and lower curves cross ${at(y)}, ${(u0 * 100).toFixed(0)}% chord`, fix: 'Increase the thickness, or drag the lower curve away from the upper one.', at: [x, y, z] });
        break;
      }
      const edge = thick(0.97) * p.chord;
      if (edge < worst) {
        worst = edge;
        if (edge < THIN && !defects.some((d) => d.id === `thin:${id}`)) {
          const [x, z] = trailingEdge(p);
          defects.push({ id: `thin:${id}`, severity: 'warning', partId: id, message: `${name(id)} is ${edge.toFixed(2)} mm thick 3% ahead of its trailing edge ${at(y)}`, fix: 'Open the trailing-edge angle or lengthen the chord.', at: [x, y, z] });
        }
      }
      const r = measureSection(p).noseRadius * p.chord;
      if (r < 0.25 && !defects.some((d) => d.id === `nose:${id}`)) defects.push({ id: `nose:${id}`, severity: 'warning', partId: id, message: `${name(id)} has a ${r.toFixed(2)} mm nose radius ${at(y)}`, fix: 'Raise the nose radius. The section solver needs a rounded nose.', at: [p.x, y, p.z] });
    }
  }
  if (defects.some((d) => d.severity === 'error')) return defects;
  for (const pose of hasMotion(assembly) ? (['corner', 'straight'] as const) : (['corner'] as const)) {
    const seen = new Set<string>();
    for (const y of stations) {
      const cut = cutStation(ev, y, pose, 40);
      for (const e of cut.elements)
        if (!seen.has(e.elementId) && selfIntersects(e.contour)) {
          seen.add(e.elementId);
          defects.push({ id: `self:${e.elementId}:${pose}`, severity: 'error', partId: e.elementId, message: `${e.label} crosses itself ${at(y)}`, fix: 'Reduce camber or increase thickness.', at: [e.contour[0], y, e.contour[1]] });
        }
      for (let i = 0; i < cut.elements.length; i++)
        for (let j = i + 1; j < cut.elements.length; j++) {
          const a = cut.elements[i];
          const b = cut.elements[j];
          const key = `${a.elementId}|${b.elementId}`;
          if (seen.has(key)) continue;
          if (polylinesIntersect(a.contour, b.contour)) {
            seen.add(key);
            const g = polylineGap(a.contour, b.contour);
            defects.push({
              id: `hit:${key}:${pose}`, severity: 'error', partId: b.elementId,
              message: `${a.label} and ${b.label} intersect ${at(y)} in ${pose === 'corner' ? 'Corner' : 'Straight'}`,
              fix: 'Move the flap away, or turn on Keep slots before changing the upstream element.', at: [g.from[0], y, g.from[1]],
            });
          }
        }
    }
  }
  for (const part of assembly.parts) {
    if (part.kind === 'endplate') {
      const outline = roundedOutline(part.outline, 3);
      const poly = outlineToContour(outline);
      if (selfIntersects(outlineToContour(roundedOutline(part.outline, 0, 3, 60)))) {
        const c = part.outline[0];
        defects.push({ id: `outline:${part.id}`, severity: 'error', partId: part.id, message: `The ${part.name.toLowerCase()} outline crosses itself`, fix: 'Move the last corner back outside, or undo.', at: [c.x, part.side * part.innerY, c.z] });
        continue;
      }
      for (const id of assembly.elementOrder) {
        const y = part.side * (ev.ctx.trimAbsY(part.side) - 0.01);
        const p = ev.loft(id).paramsAt(y);
        const probes: [number, number][] = [trailingEdge(p), sectionPoint(p, 0, 1), sectionPoint(p, 0.3, 1), sectionPoint(p, 0.3, -1), sectionPoint(p, 0.7, -1)];
        const out = probes.find(([x, z]) => !insidePolygon(poly, x, z));
        if (out) defects.push({ id: `mount:${part.id}:${id}`, severity: 'warning', partId: id, message: `${name(id)} reaches past the ${part.name.toLowerCase()} outline`, fix: `Select the ${part.name.toLowerCase()} and use Fit to wing, or move its corners out.`, at: [out[0], y, out[1]] });
      }
    }
    if (part.kind === 'pylon') {
      const p = ev.loft(part.mount.elementId).paramsAt(part.y);
      const [mx, mz] = sectionPoint(p, part.mount.chordFraction, 1);
      const last = part.path[part.path.length - 1];
      const off = Math.hypot(last.x - mx, last.z - (mz + 13));
      if (off > 22) defects.push({ id: `seat:${part.id}`, severity: 'warning', partId: part.id, message: `The ${part.name.toLowerCase()} ends ${off.toFixed(0)} mm away from its seat on the ${name(part.mount.elementId).toLowerCase()}`, fix: 'Select the mount and use Re-seat.', at: [mx, part.y, mz] });
    }
  }
  if (hasMotion(assembly) && !defects.some((d) => d.severity === 'error')) {
    const r = sweep(ev, { n: 32 });
    if (r.collision) {
      const c = r.collision;
      defects.push({
        id: 'travel', severity: 'error', partId: c.moving.partId, message: `${c.moving.label} touches ${c.fixed.label.toLowerCase()} at ${c.angle.toFixed(1)}° of travel, Y ${c.y.toFixed(0)}`,
        fix: 'Open Mechanism to see the contact and a travel or hinge that clears it.', at: [c.at[0], c.y, c.at[1]],
      });
    }
  }
  return defects;
}

/** Implemented Guide checks plus an explicit list of what has not been checked. */
export function guideChecks(ev: EvaluatedAssembly): CheckResult[] {
  const { assembly } = ev;
  const n = assembly.elementOrder.length;
  const volumes: CheckResult[] = [
    { id: 'endplate-volume', title: 'Endplate volume', article: 'Reference volume 31', state: 'unchecked', detail: 'The brief names this volume without its dimensions, so there is nothing to test against' },
    { id: 'pylon-volume', title: 'Pylon volume', article: 'Reference volume 32', state: 'unchecked', detail: 'The brief names this volume without its dimensions, so there is nothing to test against' },
  ];
  if (n === 0) return [{ id: 'empty', title: 'No profiles yet', article: 'Guide', state: 'unchecked', detail: 'Checks start with the mainplane' }, ...volumes];
  const scan = scanEnvelope(ev);
  const envState: CheckState = scan.min < 0 ? 'violation' : scan.min < 1 ? 'warning' : 'pass';
  const trim = Math.min(ev.ctx.trimAbsY(-1), ev.ctx.trimAbsY(1));
  const step = 23;
  let lo = { gap: Infinity, y: 0, pair: '', at: [0, 0] as [number, number] };
  let hi = { ...lo, gap: -Infinity };
  let count = 0;
  for (let y = -Math.floor(trim / step) * step; y <= trim; y += step) {
    const gaps = slotGaps(ev, y, 'corner', 64);
    if (gaps.length !== n - 1) continue;
    count++;
    for (const g of gaps) {
      const q = { gap: g.gap, y, pair: `${g.from} to ${g.to}`, at: g.b };
      if (g.gap < lo.gap) lo = q;
      if (g.gap > hi.gap) hi = q;
    }
  }
  const slotBad = lo.gap < 8 || hi.gap > 12;
  const worst = 8 - lo.gap > hi.gap - 12 ? lo : hi;
  const out: CheckResult[] = [
    {
      id: 'profile-volume', title: 'Profiles inside reference volume', article: 'Reference volume 30 · Corner', state: envState,
      detail: scan.min < 0 ? `${(-scan.min).toFixed(2)} mm outside the ${scan.face}` : `${scan.min.toFixed(2)} mm to the ${scan.face}`,
      point: scan.point, value: scan.min,
    },
    { id: 'profile-count', title: 'Up to three profiles', article: 'C3.11', state: n <= 3 ? 'pass' : 'violation', detail: `${n} nonintersecting ${n === 1 ? 'volume' : 'volumes'}`, value: n },
  ];
  if (n > 1) out.push({
    id: 'slot-gap', title: 'Slot gap 8–12 mm', article: 'C3.11 · Corner', state: slotBad ? 'violation' : 'pass',
    detail: slotBad ? `${worst.gap.toFixed(2)} mm, ${worst.pair}, Y ${worst.y}` : `${lo.gap.toFixed(2)} to ${hi.gap.toFixed(2)} mm. Section-plane estimate at ${count} stations, not a spherical gauge`,
    value: worst.gap, ...(slotBad ? { point: [worst.at[0], worst.y, worst.at[1]] as Vec3 } : {}),
  });
  const gurney = assembly.parts.filter((p) => p.kind === 'gurney');
  if (gurney.length) {
    const last = assembly.elementOrder[n - 1];
    const bad = gurney.find((g) => g.elementId !== last || g.height > 10);
    out.push({ id: 'gurney', title: 'Gurney up to 10 mm, rearmost profile', article: 'C3.11', state: bad ? 'violation' : 'pass', detail: bad ? (bad.elementId !== last ? `${bad.name} is not on the rearmost profile` : `${bad.name} is ${bad.height.toFixed(1)} mm high`) : `${Math.max(...gurney.map((g) => g.height)).toFixed(1)} mm high`, value: Math.max(...gurney.map((g) => g.height)) });
  }
  const m = assembly.motion;
  const moving = assembly.parts.filter(isWingElement).filter((e) => e.movableInboard);
  if (!moving.length) out.push({ id: 'mechanism', title: 'Moving mechanism', article: 'C3.11.6', state: 'unchecked', detail: 'This wing has no moving group' });
  else {
    const faults: string[] = [];
    if (moving.some((e) => e.id === assembly.elementOrder[0])) faults.push('the forwardmost profile must stay fixed');
    if (assembly.elementOrder.slice(1).some((id) => !moving.some((e) => e.id === id))) faults.push('every profile behind the first moves in the brief');
    if (m.movableToAbsY < 530 || m.movableToAbsY > 535) faults.push(`moving parts end at |Y| ${m.movableToAbsY.toFixed(0)}, not between 530 and 535`);
    if (m.fixedFromAbsY > 535) faults.push(`fixed parts start at |Y| ${m.fixedFromAbsY.toFixed(0)}, beyond 535`);
    if (m.straightAngle >= m.cornerAngle) faults.push('Straight does not decrease incidence');
    if (m.durationMs > 400) faults.push(`travel takes ${m.durationMs} ms, more than 400 ms`);
    // Incidence is only decreased while the trailing edge still points aft after the turn.
    const lead = moving.map((e) => ev.loft(e.id).paramsAt(0)).map((p) => { const [x0] = rotatePlanar(m, m.straightAngle, p.x, p.z); const [tx, tz] = trailingEdge(p); return rotatePlanar(m, m.straightAngle, tx, tz)[0] - x0; });
    if (lead.some((dx) => dx <= 0)) faults.push('the profiles are reversed in Straight, which this Guide does not cover');
    out.push({
      id: 'mechanism', title: 'Moving mechanism', article: 'C3.11.6 as transcribed in the brief', state: faults.length ? 'violation' : 'pass',
      detail: faults.length ? faults.map((f, i) => (i ? f : f[0].toUpperCase() + f.slice(1))).join('. ') : `Rigid group about one transverse axis, ${(m.straightAngle - m.cornerAngle).toFixed(1)}°, ${m.durationMs} ms`,
    });
  }
  return [...out, ...volumes];
}
