import type { DesignDocument, MotionPreset, MotionSpec, PivotPart } from './document';
import { isWingElement, movingElements } from './document';
import { cutStation, evaluateAssembly } from '../geometry/evaluate';
import { slotGaps } from '../geometry/checks';
import { clearTravel, sweep } from '../geometry/sweep';
import { camberPoint } from '../geometry/section';
import { profileBox } from './construct';
import { SEED } from './seed';
import { withAssembly } from './commands';

/** Edits to the moving group. Endpoints are stored as absolute angles, so both are repeatable. */
export function setMotion(doc: DesignDocument, q: Partial<MotionSpec>): DesignDocument {
  if (Object.values(q).some((v) => typeof v === 'number' && !Number.isFinite(v))) return doc;
  const next = { ...doc.assembly.motion, preset: 'custom' as MotionPreset, ...q };
  return Object.entries(next).every(([k, v]) => doc.assembly.motion[k as keyof MotionSpec] === v) ? doc : withAssembly(doc, { motion: next });
}

/**
 * Put an element into the moving group or take it out. The forwardmost element stays fixed, and the
 * group is always the elements behind it from the first moving one back, so no slot is split by accident.
 */
export function setMoving(doc: DesignDocument, id: string, moving: boolean): DesignDocument {
  const order = doc.assembly.elementOrder;
  const i = order.indexOf(id);
  if (i < 1) return doc;
  const inGroup = (e: string) => (moving ? order.indexOf(e) >= i || movingElements(doc.assembly).some((m) => m.id === e) : order.indexOf(e) > i && movingElements(doc.assembly).some((m) => m.id === e));
  const ids = order.filter((e, k) => k > 0 && inGroup(e));
  return withAssembly(doc, {
    parts: doc.assembly.parts.map((p) => {
      if (isWingElement(p)) return { ...p, movableInboard: ids.includes(p.id) };
      if (p.kind === 'pivot') { const links: PivotPart['links'] = ids.map((e, k) => p.links.find((l) => l.elementId === e) ?? { elementId: e, chordFraction: k === ids.length - 1 ? 0.7 : 0.5 }); return links.length ? { ...p, links } : p; }
      return p;
    }),
  });
}

const openingAt = (doc: DesignDocument, angle: number): number => {
  const ev = evaluateAssembly({ ...doc.assembly, motion: { ...doc.assembly.motion, straightAngle: angle } });
  const cut = cutStation(ev, 0, 'straight', 24);
  if (cut.elements.length < 2) return 0;
  const first = movingElements(doc.assembly)[0]?.id;
  return slotGaps(ev, 0, 'straight', 48).find((g) => g.to === first)?.gap ?? 0;
};

export interface PresetResult { doc: DesignDocument; note: string }

/** Travel that opens the slot to `opening`, or as far as it goes, without touching a fixed part. */
function openTo(doc: DesignDocument, opening: number): { doc: DesignDocument; gap: number } {
  let best = -4;
  let gap = 0;
  for (let a = -4; a >= -45; a -= 0.5) { const g = openingAt(doc, a); if (g > gap) { best = a; gap = g; } if (g >= opening) break; }
  let next = setMotion(doc, { cornerAngle: 0, straightAngle: best, preset: 'larger-opening' });
  const ev = evaluateAssembly(next.assembly);
  if (sweep(ev).collision) { const a = clearTravel(ev); if (a !== null) next = setMotion(next, { straightAngle: a, preset: 'larger-opening' }); }
  return { doc: next, gap: openingAt(next, next.assembly.motion.straightAngle) };
}

/**
 * Larger opening: the hinge stays when it can reach `opening`. A hinge too far forward only turns the
 * flap nose in place, so then it moves aft along the last moving element until the slot opens.
 */
export function largerOpening(doc: DesignDocument, opening = 60): PresetResult {
  let r = openTo(doc, opening);
  let moved = false;
  const last = movingElements(doc.assembly).at(-1);
  if (r.gap < opening * 0.95 && last) {
    const p = evaluateAssembly(doc.assembly).loft(last.id).paramsAt(0);
    for (const u of [0.8, 0.95, 1.1]) {
      const [x, z] = camberPoint(p, Math.min(u, 1), 14);
      const t = openTo(setMotion(doc, { axisX: Math.round(x + Math.max(0, u - 1) * p.chord), axisZ: Math.round(z) }), opening);
      if (t.gap > r.gap + 1) { r = t; moved = true; }
      if (r.gap >= opening * 0.95) break;
    }
  }
  const m = r.doc.assembly.motion;
  return { doc: r.doc, note: `${moved ? `Hinge moved to XR ${m.axisX}, Z ${m.axisZ}` : 'Same hinge'}, ${Math.abs(m.straightAngle).toFixed(1)}° of travel, ${r.gap.toFixed(1)} mm opening at the centre.` };
}

/**
 * High rotation: an original Sandbox mechanism in which the group rolls nose-over-top through about
 * half a turn and comes to rest inverted, clear of the mainplane. The hinge is searched over the box
 * of the moving profiles for the position with the largest clearance through the entire travel.
 */
export function highRotation(doc: DesignDocument, travel = -178): PresetResult | null {
  const moving = movingElements(doc.assembly);
  const box = profileBox(doc, 0);
  if (!moving.length || !box) return null;
  const first = evaluateAssembly(doc.assembly).loft(moving[0].id).paramsAt(0);
  let best: { x: number; z: number; gap: number } | null = null;
  const planes = [0, doc.assembly.halfSpan * 0.6, Math.min(doc.assembly.motion.movableToAbsY, doc.assembly.halfSpan) - 2];
  const score = (x: number, z: number, all: boolean) => {
    const ev = evaluateAssembly(setMotion(doc, { axisX: x, axisZ: z, cornerAngle: 0, straightAngle: travel }).assembly);
    // Clearance is only informative away from the start, where it equals the Corner slot. Measure how
    // far the group ends up from the mainplane as the tie-breaker.
    const r = sweep(ev, all ? {} : { planes, n: 18 });
    if (r.collision) return -1;
    const end = cutStation(ev, 0, 'straight', 24);
    let low = Infinity;
    for (const e of end.elements.slice(1)) for (let i = 1; i < e.contour.length; i += 2) low = Math.min(low, e.contour[i]);
    let top = -Infinity;
    for (let i = 1; i < end.elements[0].contour.length; i += 2) top = Math.max(top, end.elements[0].contour[i]);
    return (r.tightest?.gap ?? 0) + 0.05 * Math.min(120, low - top);
  };
  for (let x = first.x + 10; x <= box.x1; x += 14)
    for (let z = box.z0 + 40; z <= box.z1 + 70; z += 14) {
      const g = score(x, z, false);
      if (g > (best?.gap ?? 0)) best = { x, z, gap: g };
    }
  if (!best || score(best.x, best.z, true) < 0) return null;
  const next = setMotion(doc, { axisX: Math.round(best.x), axisZ: Math.round(best.z), cornerAngle: 0, straightAngle: travel, durationMs: 1200, preset: 'high-rotation' });
  return { doc: next, note: `Sandbox mechanism. ${Math.abs(travel)}° of travel about a new hinge. The profiles come to rest inverted, so no 2D load is calculated for Straight.` };
}

export function seedTravel(doc: DesignDocument): PresetResult {
  const m = SEED.motion;
  const own = doc.derivedFrom?.schema === 'strata.reference-wing.v1';
  return {
    doc: setMotion(doc, { ...(own ? { axisX: m.axisXR, axisZ: m.axisZ } : {}), cornerAngle: 0, straightAngle: m.straightAngleInXZ, durationMs: m.durationMs, preset: 'seed' }),
    note: `${Math.abs(m.straightAngleInXZ)}° of travel, the value chosen in the RW-01 seed. It is a design choice, not a rule.`,
  };
}
