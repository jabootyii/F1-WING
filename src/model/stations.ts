import type { DesignDocument, ElementStation, StationKey, StationValues, WingElementPart } from './document';
import { stationKeys, wingElements, wingStations } from './document';
import { hermite, hermiteSlope, type Knot } from '../geometry/hermite';
import { ElementLoft, Spine } from '../geometry/loft';
import { CUBIC_KEYS, legalCubic, type CubicValues } from '../geometry/cubic';
import { clamp, elementOf, quiet, replacePart, sameY, withAssembly } from './commands';

/**
 * Control stations. Stations are kept at the same span positions on every element and on the spine,
 * so one station is one place on the wing. Values and slopes are both stored, which makes insertion
 * exact: the two new cubic pieces are the old one, split.
 */
const knots = (st: readonly ElementStation[], k: StationKey): Knot[] => st.map((s) => ({ y: s.y, v: s.v[k] ?? 0, m: s.m[k] ?? 0 }));

const freshId = (base: string, taken: readonly { id: string }[]): string => {
  let n = taken.length;
  while (taken.some((t) => t.id === `${base}.s${n}`)) n++;
  return `${base}.s${n}`;
};

function splitElement(part: WingElementPart, y: number): WingElementPart {
  const st = part.stations;
  if (st.some((s) => sameY(s.y, y)) || y <= st[0].y || y >= st[st.length - 1].y) return part;
  const v = {} as StationValues;
  const m = {} as StationValues;
  for (const k of stationKeys(part.section)) { const q = knots(st, k); v[k] = hermite(q, y); m[k] = hermiteSlope(q, y); }
  return { ...part, stations: [...st, { id: freshId(part.id, st), y, v, m }].sort((a, b) => a.y - b.y) };
}

/** Insert a station across the whole wing without changing its shape. Linked sides receive both. */
export function insertStation(doc: DesignDocument, y: number, mirrored = doc.assembly.linked): DesignDocument {
  let next = doc;
  for (const at of mirrored && y !== 0 ? [y, -y] : [y]) {
    const a = next.assembly;
    const sp = a.spine.stations;
    const q: Knot[] = sp.map((s) => ({ y: s.y, v: s.dz, m: s.slope }));
    const inside = sp.length > 1 && at > sp[0].y && at < sp[sp.length - 1].y && !sp.some((s) => sameY(s.y, at));
    next = withAssembly(next, {
      spine: inside
        ? { ...a.spine, stations: [...sp, { id: freshId('spine', sp), y: at, dz: hermite(q, at), slope: hermiteSlope(q, at) }].sort((s, t) => s.y - t.y) }
        : a.spine,
      parts: a.parts.map((p) => (p.kind === 'wing-element' ? splitElement(p, at) : p)),
    });
  }
  return next;
}

/** The centre and the two ends carry the span, so they stay. */
export const removable = (doc: DesignDocument, y: number): boolean => {
  const ys = wingStations(doc.assembly);
  return y !== 0 && ys.length > 3 && !sameY(y, ys[0]) && !sameY(y, ys[ys.length - 1]);
};

export function removeStation(doc: DesignDocument, y: number): DesignDocument {
  if (!removable(doc, y)) return doc;
  const hit = (q: number) => sameY(q, y) || (doc.assembly.linked && sameY(q, -y));
  const a = doc.assembly;
  return withAssembly(doc, {
    spine: { ...a.spine, stations: a.spine.stations.filter((s) => !hit(s.y)) },
    parts: a.parts.map((p) => (p.kind === 'wing-element' ? { ...p, stations: p.stations.filter((s) => !hit(s.y)) } : p)),
  });
}

/** Slide a station along the span, keeping its values. It stops short of its neighbours. */
export function moveStation(doc: DesignDocument, y: number, to: number): { doc: DesignDocument; y: number } {
  if (!removable(doc, y) || !Number.isFinite(to)) return { doc, y };
  const ys = wingStations(doc.assembly);
  const i = ys.findIndex((q) => sameY(q, y));
  const gap = 12;
  const target = clamp(to, ys[i - 1] + gap, ys[i + 1] - gap);
  const shift = (q: number) => (sameY(q, y) ? target : doc.assembly.linked && sameY(q, -y) ? -target : q);
  const a = doc.assembly;
  return {
    y: target,
    doc: withAssembly(doc, {
      spine: { ...a.spine, stations: a.spine.stations.map((s) => (shift(s.y) === s.y ? s : { ...s, y: shift(s.y) })) },
      parts: a.parts.map((p) => (p.kind === 'wing-element' ? { ...p, stations: p.stations.map((s) => (shift(s.y) === s.y ? s : { ...s, y: shift(s.y) })) } : p)),
    }),
  };
}

/**
 * Slope that makes curvature continuous at the middle knot with its neighbours as they are. On a rising or
 * falling run it is limited so that the curve cannot overshoot. At a peak or a dip it falls back to zero.
 */
function smoothSlope(a: Knot, b: Knot, c: Knot): number {
  const h0 = b.y - a.y;
  const h1 = c.y - b.y;
  const d0 = (b.v - a.v) / h0;
  const d1 = (c.v - b.v) / h1;
  if (d0 * d1 <= 0) return 0;
  const m = ((3 * d1 - c.m) / h1 + (3 * d0 - a.m) / h0) / (2 / h0 + 2 / h1);
  const most = 3 * Math.min(Math.abs(d0), Math.abs(d1));
  return Math.sign(d0) * clamp(m * Math.sign(d0), 0, most);
}

/** Smooth one station, or settle all of them together. */
export function smoothSlopes(doc: DesignDocument, y?: number, ids?: readonly string[]): DesignDocument {
  let d = smoothPass(doc, y, ids);
  if (y === undefined) for (let i = 0; i < 12; i++) d = smoothPass(d, y, ids);
  return d;
}
function smoothPass(doc: DesignDocument, y?: number, ids?: readonly string[]): DesignDocument {
  const a = doc.assembly;
  const hit = (q: number) => y === undefined || sameY(q, y) || (a.linked && sameY(q, -y));
  const relax = (st: readonly { y: number }[], i: number, val: (j: number) => number, slope: (j: number) => number) => {
    if (i === 0 || i === st.length - 1) return slope(i);
    const [p, q, r] = [i - 1, i, i + 1].map((j) => ({ y: st[j].y, v: val(j), m: slope(j) }));
    return smoothSlope(p, q, r);
  };
  return withAssembly(doc, {
    spine: ids ? a.spine : { ...a.spine, stations: a.spine.stations.map((s, i, st) => (hit(s.y) ? { ...s, slope: relax(st, i, (j) => st[j].dz, (j) => st[j].slope) } : s)) },
    parts: a.parts.map((p) => (p.kind === 'wing-element' && (!ids || ids.includes(p.id))
      ? {
        ...p, stations: p.stations.map((s, i, st) => {
          if (!hit(s.y)) return s;
          const m = { ...s.m };
          for (const k of stationKeys(p.section)) m[k] = relax(st, i, (j) => st[j].v[k] ?? 0, (j) => st[j].m[k] ?? 0);
          return { ...s, m };
        }),
      } : p)),
  });
}

/* --------------------------------------------------------- continuity report */

export interface StationContinuity {
  y: number;
  /** Step in the second derivative of leading-edge height and chord across the station, 1/m. */
  heightStep: number;
  chordStep: number;
}
export interface Overshoot { elementId: string; key: StationKey; y: number; amount: number }
export interface SpanReport { stations: StationContinuity[]; overshoots: Overshoot[] }

const secondLeft = (a: Knot, b: Knot) => { const h = b.y - a.y; return (6 * (a.v - b.v)) / (h * h) + (2 * a.m + 4 * b.m) / h; };
const secondRight = (a: Knot, b: Knot) => { const h = b.y - a.y; return (6 * (b.v - a.v)) / (h * h) - (4 * a.m + 2 * b.m) / h; };

const TOLERANCE: Partial<Record<StationKey, number>> = { chord: 0.5, dx: 0.5, dz: 0.5, incidence: 0.1, thickness: 0.001, camber: 0.001, upZ: 0.001, loZ: 0.001 };

/** Position and tangent always match at a station. This reports curvature steps and overshoot. */
export function spanReport(doc: DesignDocument, id: string): SpanReport {
  const part = elementOf(doc, id);
  const st = part.stations;
  const step = (q: Knot[], i: number) => 1000 * Math.abs(secondRight(q[i], q[i + 1]) - secondLeft(q[i - 1], q[i]));
  const height: Knot[] = st.map((s) => {
    const sp = doc.assembly.spine.stations.map((t) => ({ y: t.y, v: t.dz, m: t.slope }));
    return { y: s.y, v: s.v.dz + hermite(sp, s.y), m: s.m.dz + hermiteSlope(sp, s.y) };
  });
  const chord = knots(st, 'chord');
  const stations = st.slice(1, -1).map((s, i) => ({ y: s.y, heightStep: step(height, i + 1), chordStep: step(chord, i + 1) }));
  const overshoots: Overshoot[] = [];
  for (const [k, tol] of Object.entries(TOLERANCE) as [StationKey, number][]) {
    if (!(k in st[0].v)) continue;
    const q = knots(st, k);
    for (let i = 0; i + 1 < q.length; i++) {
      const lo = Math.min(q[i].v, q[i + 1].v);
      const hi = Math.max(q[i].v, q[i + 1].v);
      let worst = 0;
      let at = 0;
      for (let j = 1; j < 16; j++) {
        const y = q[i].y + ((q[i + 1].y - q[i].y) * j) / 16;
        const v = hermite(q, y);
        const d = Math.max(lo - v, v - hi);
        if (d > worst) { worst = d; at = y; }
      }
      if (worst > tol) overshoots.push({ elementId: id, key: k, y: at, amount: worst });
    }
  }
  return { stations, overshoots };
}

/* ----------------------------------------------------------- mapped edits */

/** Absolute placement and shape of one element at one station. */
export interface StationFrame { x: number; z: number; v: StationValues }

/**
 * Rewrite stations through a function of the evaluated section. Slopes come from the same function
 * just beside the station, so a smooth map stays smooth between stations.
 */
export function mapElement(doc: DesignDocument, id: string, f: (q: StationFrame, y: number) => StationFrame, touch: (y: number) => boolean = () => true): DesignDocument {
  const part = elementOf(doc, id);
  const spine = new Spine(doc.assembly);
  const loft = new ElementLoft(part, spine);
  const keys = stationKeys(part.section);
  const eval_ = (y: number): StationValues => {
    const v = {} as StationValues;
    for (const k of keys) v[k] = loft.value(k, y);
    const q = f({ x: part.origin.x + v.dx, z: part.origin.z + v.dz + spine.rise(y), v }, y);
    const o = { ...q.v, dx: q.x - part.origin.x, dz: q.z - part.origin.z - spine.rise(y) };
    return part.section === 'cubic' ? { ...o, ...legalCubic(Object.fromEntries(CUBIC_KEYS.map((k) => [k, o[k] ?? 0])) as CubicValues) } : o;
  };
  const h = 0.05;
  const last = part.stations.length - 1;
  return replacePart(doc, {
    ...part,
    stations: part.stations.map((s, i) => {
      if (!touch(s.y)) return s;
      const v = eval_(s.y);
      const a = i === 0 ? v : eval_(s.y - h);
      const b = i === last ? v : eval_(s.y + h);
      const w = i === 0 || i === last ? h : 2 * h;
      const m = {} as StationValues;
      for (const k of keys) m[k] = quiet(((b[k] ?? 0) - (a[k] ?? 0)) / w);
      return { ...s, v, m };
    }),
  });
}

/* ---------------------------------------------------------------- symmetry */

/** Largest left/right difference of any stored value, used to tell a true mirror from a broken one. */
export function asymmetry(doc: DesignDocument): number {
  const spine = new Spine(doc.assembly);
  let worst = 0;
  for (const e of wingElements(doc.assembly)) {
    const l = new ElementLoft(e, spine);
    for (const s of e.stations) {
      const a = l.paramsAt(Math.abs(s.y));
      const b = l.paramsAt(-Math.abs(s.y));
      worst = Math.max(worst, Math.abs(a.x - b.x), Math.abs(a.z - b.z), Math.abs(a.chord - b.chord), Math.abs(a.incidence - b.incidence));
      if (a.cubic && b.cubic) for (const k of CUBIC_KEYS) worst = Math.max(worst, 100 * Math.abs(a.cubic.values[k] - b.cubic.values[k]));
      else worst = Math.max(worst, 100 * Math.abs(a.camber - b.camber), 100 * Math.abs(a.thickness - b.thickness));
    }
  }
  return worst;
}

export const breakSymmetry = (doc: DesignDocument): DesignDocument => (doc.assembly.linked ? withAssembly(doc, { linked: false }) : doc);

/** Copy one side onto the other and link them again. Slopes change sign, values do not. */
export function mirrorFrom(doc: DesignDocument, side: -1 | 1): DesignDocument {
  const a = doc.assembly;
  const own = (y: number) => y * side > 0;
  const flip = (m: StationValues): StationValues => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v === 0 ? 0 : -(v as number)])) as StationValues;
  const elements = a.parts.map((p) => {
    if (p.kind === 'wing-element') {
      const keep = p.stations.filter((s) => own(s.y));
      const mid = p.stations.filter((s) => s.y === 0).map((s) => ({ ...s, m: Object.fromEntries(Object.keys(s.m).map((k) => [k, 0])) as StationValues }));
      const other = keep.map((s, i) => ({ id: `${p.id}.m${i}`, y: -s.y, v: { ...s.v }, m: flip(s.m) }));
      return { ...p, stations: [...keep, ...mid, ...other].sort((s, t) => s.y - t.y) };
    }
    return p;
  });
  // Hardware pairs share everything but their side.
  const parts = elements.map((p) => {
    if (p.kind === 'endplate' && p.side !== side) {
      const o = elements.find((q) => q.kind === 'endplate' && q.side === side);
      return o && o.kind === 'endplate' ? { ...o, id: p.id, name: p.name, side: p.side } : p;
    }
    if (p.kind === 'pivot' && p.side !== side) {
      const o = elements.find((q) => q.kind === 'pivot' && q.side === side);
      return o && o.kind === 'pivot' ? { ...o, id: p.id, name: p.name, side: p.side } : p;
    }
    if (p.kind === 'pylon' && p.y * side < 0) {
      const o = elements.find((q) => q.kind === 'pylon' && q.y * side > 0);
      return o && o.kind === 'pylon' ? { ...o, id: p.id, name: p.name, y: -o.y } : p;
    }
    return p;
  });
  const sp = a.spine.stations;
  const kept = sp.filter((s) => own(s.y));
  return withAssembly(doc, {
    linked: true, parts,
    spine: {
      ...a.spine,
      stations: [...kept, ...sp.filter((s) => s.y === 0).map((s) => ({ ...s, slope: 0 })), ...kept.map((s, i) => ({ id: `spine.m${i}`, y: -s.y, dz: s.dz, slope: s.slope === 0 ? 0 : -s.slope }))].sort((s, t) => s.y - t.y),
    },
  });
}
