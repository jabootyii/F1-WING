import type { DesignDocument, StationValues } from './document';
import { stationKeys } from './document';
import { DEG } from '../core/units';
import { clamp, elementOf, followTrailingEdge, LIMITS, loftOf, quiet, sameY, withAssembly } from './commands';
import { insertStation, mapElement, type StationFrame } from './stations';

/** Rigid and shaping operations. `null` addresses the whole wing with its hardware and hinge. */
export type Target = string | null;
export interface Pivot { x: number; z: number }

const idsOf = (doc: DesignDocument, t: Target) => (t === null ? doc.assembly.elementOrder : [t]);
const mapAll = (doc: DesignDocument, t: Target, f: (q: StationFrame, y: number) => StationFrame, touch?: (y: number) => boolean) =>
  idsOf(doc, t).reduce((d, id) => mapElement(d, id, f, touch), doc);

/** Hardware and hinge follow a whole-wing move. Pylon necks re-seat themselves on the mainplane. */
const mapHardware = (doc: DesignDocument, f: (x: number, z: number) => [number, number], scale = 1): DesignDocument => {
  const { motion } = doc.assembly;
  const [axisX, axisZ] = f(motion.axisX, motion.axisZ);
  return withAssembly(doc, {
    motion: { ...motion, axisX, axisZ },
    parts: doc.assembly.parts.map((p) => {
      if (p.kind !== 'endplate') return p;
      return { ...p, outline: p.outline.map((c) => { const [x, z] = f(c.x, c.z); return { ...c, x, z, r: c.r * scale }; }) };
    }),
  });
};

export function translate(doc: DesignDocument, t: Target, dx: number, dz: number): DesignDocument {
  if (!Number.isFinite(dx) || !Number.isFinite(dz) || (dx === 0 && dz === 0)) return doc;
  const moved = withAssembly(doc, {
    parts: doc.assembly.parts.map((p) => (p.kind === 'wing-element' && (t === null || p.id === t) ? { ...p, origin: { x: p.origin.x + dx, z: p.origin.z + dz } } : p)),
  });
  return t === null ? mapHardware(moved, (x, z) => [x + dx, z + dz]) : moved;
}

const turn = (p: Pivot, deg: number) => {
  const cs = Math.cos(deg * DEG);
  const sn = Math.sin(deg * DEG);
  return (x: number, z: number): [number, number] => [p.x + (x - p.x) * cs - (z - p.z) * sn, p.z + (x - p.x) * sn + (z - p.z) * cs];
};

/** Positive raises the trailing edge. */
export function rotate(doc: DesignDocument, t: Target, deg: number, pivot: Pivot): DesignDocument {
  if (!Number.isFinite(deg) || deg === 0) return doc;
  const f = turn(pivot, deg);
  const next = mapAll(doc, t, (q) => { const [x, z] = f(q.x, q.z); return { x, z, v: { ...q.v, incidence: q.v.incidence + deg } }; });
  return t === null ? mapHardware(next, f) : next;
}

/** Section heights, nose radius included, when the section is stretched normal to its chord by k. */
function stretch(v: StationValues, k: number): StationValues {
  if (v.camber !== undefined || v.thickness !== undefined) return { ...v, camber: (v.camber ?? 0) * k, thickness: (v.thickness ?? 0) * k };
  const o = { ...v };
  for (const key of ['upZ', 'upS', 'upT', 'loZ', 'loS', 'loT'] as const) o[key] = (o[key] ?? 0) * k;
  o.nose = (o.nose ?? 0) * k * k;
  return o;
}

/**
 * Scale by axis about a pivot. X and Z act on positions and on the chord vector. The section is
 * stretched normal to its chord by the matching ratio; the small shear a rotated section would
 * pick up from unequal X and Z is not representable and is left out.
 */
export function scale(doc: DesignDocument, t: Target, k: { x: number; y: number; z: number }, pivot: Pivot): DesignDocument {
  if (![k.x, k.y, k.z].every((v) => Number.isFinite(v) && v > 0.05 && v < 20)) return doc;
  let next = doc;
  if (k.x !== 1 || k.z !== 1) {
    const f = (x: number, z: number): [number, number] => [pivot.x + k.x * (x - pivot.x), pivot.z + k.z * (z - pivot.z)];
    next = mapAll(next, t, (q) => {
      const [x, z] = f(q.x, q.z);
      const c = q.v.chord;
      const a = k.x * c * Math.cos(q.v.incidence * DEG);
      const b = k.z * c * Math.sin(q.v.incidence * DEG);
      const chord = Math.hypot(a, b);
      const v = k.x === k.z ? q.v : stretch(q.v, (k.x * k.z * c * c) / (chord * chord));
      return { x, z, v: { ...v, chord, incidence: Math.atan2(b, a) / DEG } };
    });
    if (t === null) next = mapHardware(next, f, Math.sqrt(k.x * k.z));
  }
  return k.y !== 1 && t === null ? setHalfSpan(next, next.assembly.halfSpan * k.y) : next;
}

/** Stretch the span. Stations scale; endplates, pivots and the moving cut keep their distance to the tip. */
export function setHalfSpan(doc: DesignDocument, half: number): DesignDocument {
  if (!Number.isFinite(half)) return doc;
  const a = doc.assembly;
  const h = clamp(half, 150, 1200);
  if (h === a.halfSpan) return doc;
  const k = h / a.halfSpan;
  const inset = (v: number) => Math.max(20, h - (a.halfSpan - v));
  return withAssembly(doc, {
    halfSpan: h,
    spine: { ...a.spine, stations: a.spine.stations.map((s) => ({ ...s, y: s.y * k, slope: s.slope / k })) },
    motion: { ...a.motion, movableToAbsY: inset(a.motion.movableToAbsY), fixedFromAbsY: inset(a.motion.fixedFromAbsY) },
    parts: a.parts.map((p) => {
      switch (p.kind) {
        case 'wing-element': return {
          ...p, stations: p.stations.map((s) => {
            const m = { ...s.m };
            for (const key of stationKeys(p.section)) m[key] = (s.m[key] ?? 0) / k;
            return { ...s, y: s.y * k, m };
          }),
        };
        case 'endplate': return { ...p, innerY: inset(p.innerY) };
        case 'pylon': return { ...p, y: p.y * k };
        case 'gurney': return { ...p, fromY: p.fromY * k, toY: p.toY * k };
        default: return p;
      }
    }),
  });
}

/** 1 at the centre of a region, 0 at and beyond its edge, with zero slope at both. */
export const falloff = (y: number, centre: number, half: number): number => {
  const s = Math.min(1, Math.abs(y - centre) / half);
  return 1 - s * s * (3 - 2 * s);
};

export interface Region { y: number; half: number }
/** Region clipped to the wing, wide enough to hold a station on each side. */
const fit = (doc: DesignDocument, r: Region): Region => ({ y: clamp(r.y, -doc.assembly.halfSpan, doc.assembly.halfSpan), half: clamp(r.half, 30, 2 * doc.assembly.halfSpan) });

/** Stations at the middle and both edges make the falloff exact and keep everything outside untouched. */
function frameRegion(doc: DesignDocument, r: Region): { doc: DesignDocument; weight: (y: number) => number } {
  const h = doc.assembly.halfSpan;
  const mirrored = doc.assembly.linked && Math.abs(r.y) > 1e-6;
  // Linked regions that would cross the centre are merged there so both sides meet smoothly.
  let next = doc;
  for (const y of [r.y, r.y - r.half, r.y + r.half]) if (Math.abs(y) < h - 1) next = insertStation(next, Math.abs(y) < 6 ? 0 : y);
  const weight = (y: number) => (mirrored ? Math.max(falloff(y, r.y, r.half), falloff(y, -r.y, r.half)) : falloff(y, r.y, r.half));
  return { doc: next, weight };
}

/** Raise or lower a part of the span. The whole wing bends on its spine, so slots are kept. */
export function bend(doc: DesignDocument, t: Target, region: Region, dz: number): DesignDocument {
  if (!Number.isFinite(dz) || dz === 0) return doc;
  const r = fit(doc, region);
  const { doc: next, weight } = frameRegion(doc, r);
  const inside = (y: number) => weight(y) > 0;
  if (t !== null) return mapElement(next, t, (q, y) => ({ ...q, z: q.z + dz * weight(y) }), inside);
  const h = 0.05;
  return withAssembly(next, {
    spine: {
      ...next.assembly.spine,
      stations: next.assembly.spine.stations.map((s) => (inside(s.y)
        ? { ...s, dz: s.dz + dz * weight(s.y), slope: s.slope + quiet((dz * (weight(s.y + h) - weight(s.y - h))) / (2 * h)) } : s)),
    },
  });
}

/** Change incidence over a part of the span about a chosen chord fraction of each section. */
export function twist(doc: DesignDocument, t: Target, region: Region, deg: number, chordFraction = 0.25): DesignDocument {
  if (!Number.isFinite(deg) || deg === 0) return doc;
  const r = fit(doc, region);
  const { doc: next, weight } = frameRegion(doc, r);
  return mapAll(next, t, (q, y) => {
    const a = deg * weight(y);
    const th = q.v.incidence * DEG;
    const c = q.v.chord * chordFraction;
    const [x, z] = turn({ x: q.x + c * Math.cos(th), z: q.z + c * Math.sin(th) }, a)(q.x, q.z);
    return { x, z, v: { ...q.v, incidence: clamp(q.v.incidence + a, LIMITS.incidence.min, LIMITS.incidence.max) } };
  }, (y) => weight(y) > 0);
}

/* ------------------------------------------------------------- planform */

const towardsTip = (doc: DesignDocument, side: 0 | -1 | 1) => (y: number) => (side !== 0 && y * side < 0 ? 0 : 1 - falloff(y, 0, doc.assembly.halfSpan));

export interface Planform { sweep: number; taper: number; twist: number }

export function readPlanform(doc: DesignDocument, id: string, side: 0 | -1 | 1 = 0): Planform {
  const st = elementOf(doc, id).stations;
  const c = st.find((s) => sameY(s.y, 0)) ?? st[0];
  const e = side === -1 ? st[0] : st[st.length - 1];
  return { sweep: e.v.dx - c.v.dx, taper: e.v.chord / c.v.chord, twist: e.v.incidence - c.v.incidence };
}

/**
 * Sweep, taper and tip twist, blended smoothly from the centre. For the whole wing the elements move
 * together and later flaps follow the trailing edge in front of them. Side 0 edits both ends.
 */
export function setPlanform(doc: DesignDocument, t: Target, want: Partial<Planform>, side: 0 | -1 | 1 = 0): DesignDocument {
  const ids = idsOf(doc, t);
  if (!ids.length) return doc;
  const now = readPlanform(doc, ids[0], side);
  const w = towardsTip(doc, doc.assembly.linked ? 0 : side);
  const touch = (y: number) => w(y) > 0;
  const dx = (want.sweep ?? now.sweep) - now.sweep;
  const kc = clamp(want.taper ?? now.taper, 0.2, 3) / now.taper;
  const da = (want.twist ?? now.twist) - now.twist;
  if (![dx, kc, da].every(Number.isFinite)) return doc;
  let next = doc;
  if (dx !== 0) next = mapAll(next, t, (q, y) => ({ ...q, x: q.x + dx * w(y) }), touch);
  if (da !== 0) {
    // One centre of rotation per station, the first leading edge, so the slots turn with the wing.
    const lead = loftOf(next, ids[0]);
    next = mapAll(next, t, (q, y) => {
      const [x, z] = turn(lead.paramsAt(y), da * w(y))(q.x, q.z);
      return { x, z, v: { ...q.v, incidence: q.v.incidence + da * w(y) } };
    }, touch);
  }
  if (kc !== 1) for (const id of ids) {
    const sized = mapElement(next, id, (q, y) => ({ ...q, v: { ...q.v, chord: clamp(q.v.chord * (1 + (kc - 1) * w(y)), LIMITS.chord.min, LIMITS.chord.max) } }), touch);
    next = t === null ? followTrailingEdge(next, sized, id) : sized;
  }
  return next;
}
