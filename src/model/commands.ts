import type { DesignDocument, ElementStation, Part, RearWingAssembly, StationKey, StationValues, WingElementPart } from './document';
import { findPart, isWingElement, shapeKeys } from './document';
import { ElementLoft, Spine } from '../geometry/loft';
import { measureSection, surfaceHeight, trailingEdge, type SectionParams } from '../geometry/section';
import {
  CUBIC_KEYS, fitCubic, legalCubic, withCamber, withCamberAt, withNoseRadius, withTeAngle, withThickness, withThicknessAt,
  type CubicKey, type CubicValues, type SectionMeasure,
} from '../geometry/cubic';
import { installedSeedDocument } from './seed';

/**
 * Pure edits: document in, document out. Undo keeps whole snapshots, so an undone edit returns the
 * identical object and therefore the identical hashes and cached results.
 */
export type EditScope = 'span' | 'centre' | 'tip' | 'station';
export interface EditOptions {
  scope: EditScope;
  /** Translate downstream elements with this trailing edge so each slot is retained. */
  keepSlots: boolean;
  /** Station edited when the scope is `station`. Its mirror follows while the sides are linked. */
  stationY?: number;
  /** Tip edited when the sides are independent. */
  side?: -1 | 1;
}

export const LIMITS = {
  chord: { min: 30, max: 420 },
  camber: { min: -0.03, max: 0.16 },
  thickness: { min: 0.03, max: 0.22 },
  incidence: { min: -20, max: 75 },
  dx: { min: -300, max: 300 },
  dz: { min: -250, max: 250 },
  dip: { min: -80, max: 140 },
  tipRise: { min: -80, max: 160 },
} as const;
const limitOf = (key: StationKey): { min: number; max: number } =>
  (key in LIMITS ? LIMITS[key as keyof typeof LIMITS] : { min: -Infinity, max: Infinity });

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const sameY = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;
/** Differences below this are arithmetic noise, not slopes. */
export const quiet = (v: number): number => (Math.abs(v) < 1e-9 ? 0 : v);

export const withAssembly = (doc: DesignDocument, a: Partial<RearWingAssembly>): DesignDocument =>
  ({ ...doc, assembly: { ...doc.assembly, ...a } });

export const replacePart = (doc: DesignDocument, part: Part): DesignDocument =>
  withAssembly(doc, { parts: doc.assembly.parts.map((p) => (p.id === part.id ? part : p)) });

export const elementOf = (doc: DesignDocument, id: string): WingElementPart => {
  const p = findPart(doc, id);
  if (!p || !isWingElement(p)) throw new Error(`Not a wing element: ${id}`);
  return p;
};
export const loftOf = (doc: DesignDocument, id: string): ElementLoft => new ElementLoft(elementOf(doc, id), new Spine(doc.assembly));

/* ------------------------------------------------------------------- scope */

export type ScopeLike = EditScope | Omit<EditOptions, 'keepSlots'>;
const asOptions = (s: ScopeLike): Omit<EditOptions, 'keepSlots'> => (typeof s === 'string' ? { scope: s } : s);

/** Span position that represents a scope when reading a value. */
export function activeY(doc: DesignDocument, id: string, scope: ScopeLike): number {
  const o = asOptions(scope);
  const st = elementOf(doc, id).stations;
  if (o.scope === 'tip') return !doc.assembly.linked && o.side === -1 ? st[0].y : st[st.length - 1].y;
  if (o.scope === 'station' && o.stationY !== undefined) return (st.find((s) => sameY(s.y, o.stationY as number)) ?? st[0]).y;
  return (st.find((s) => s.y === 0) ?? st[0]).y;
}

export function inScope(doc: DesignDocument, st: readonly ElementStation[], scope: ScopeLike): (s: ElementStation) => boolean {
  const o = asOptions(scope);
  const { linked } = doc.assembly;
  switch (o.scope) {
    case 'span': return () => true;
    case 'centre': return (s) => s.y === 0;
    case 'tip': return (s) => (s === st[0] && (linked || o.side !== 1)) || (s === st[st.length - 1] && (linked || o.side !== -1));
    case 'station': return (s) => o.stationY !== undefined && (sameY(s.y, o.stationY) || (linked && sameY(s.y, -o.stationY)));
  }
}

const stationAt = (part: WingElementPart, y: number): ElementStation => part.stations.find((s) => sameY(s.y, y)) ?? part.stations[0];

/** Value shown for a scope. */
export const readParam = (doc: DesignDocument, id: string, key: StationKey, scope: ScopeLike): number =>
  stationAt(elementOf(doc, id), activeY(doc, id, scope)).v[key] ?? 0;

/** Move everything downstream of an element with its trailing edge. */
export function followTrailingEdge(before: DesignDocument, after: DesignDocument, id: string): DesignDocument {
  const order = after.assembly.elementOrder;
  const downstream = order.slice(order.indexOf(id) + 1);
  if (!downstream.length) return after;
  const a = loftOf(before, id);
  const b = loftOf(after, id);
  const shift = (y: number): [number, number] => {
    const [ax, az] = trailingEdge(a.paramsAt(y));
    const [bx, bz] = trailingEdge(b.paramsAt(y));
    return [bx - ax, bz - az];
  };
  const h = 0.25;
  let next = after;
  for (const other of downstream) {
    const p = elementOf(next, other);
    const last = p.stations.length - 1;
    next = replacePart(next, {
      ...p,
      stations: p.stations.map((s, i) => {
        const [dx, dz] = shift(s.y);
        const [x0, z0] = i === 0 ? [dx, dz] : shift(s.y - h);
        const [x1, z1] = i === last ? [dx, dz] : shift(s.y + h);
        const w = i === 0 || i === last ? h : 2 * h;
        return {
          ...s,
          v: { ...s.v, dx: s.v.dx + dx, dz: s.v.dz + dz },
          m: { ...s.m, dx: s.m.dx + quiet((x1 - x0) / w), dz: s.m.dz + quiet((z1 - z0) / w) },
        };
      }),
    });
  }
  return next;
}

const patchStations = (doc: DesignDocument, id: string, scope: ScopeLike, f: (v: StationValues) => StationValues): DesignDocument => {
  const part = elementOf(doc, id);
  const hit = inScope(doc, part.stations, scope);
  return replacePart(doc, { ...part, stations: part.stations.map((s) => (hit(s) ? { ...s, v: f(s.v) } : s)) });
};

export function setElementParam(doc: DesignDocument, id: string, key: StationKey, value: number, opt: EditOptions): DesignDocument {
  if (!Number.isFinite(value)) return doc;
  const { min, max } = limitOf(key);
  const delta = clamp(value, min, max) - readParam(doc, id, key, opt);
  if (delta === 0) return doc;
  const next = patchStations(doc, id, opt, (v) => ({ ...v, [key]: clamp((v[key] ?? 0) + delta, min, max) }));
  return opt.keepSlots ? followTrailingEdge(doc, next, id) : next;
}

/* ----------------------------------------------------------- section shape */

export type ShapeProperty = keyof SectionMeasure;

export const readShape = (doc: DesignDocument, id: string, scope: ScopeLike): SectionMeasure =>
  measureSection(loftOf(doc, id).paramsAt(activeY(doc, id, scope)));

const cubicOf = (s: ElementStation): CubicValues => Object.fromEntries(CUBIC_KEYS.map((k) => [k, s.v[k] ?? 0])) as CubicValues;
export const readCubic = (doc: DesignDocument, id: string, scope: ScopeLike): CubicValues | null => {
  const part = elementOf(doc, id);
  return part.section === 'cubic' ? cubicOf(stationAt(part, activeY(doc, id, scope))) : null;
};

/**
 * Edit the drawn curves. The change made at the active station is applied as a difference to every
 * station in scope, so a section that already varies along the span keeps its variation.
 */
export function editCubic(doc: DesignDocument, id: string, scope: ScopeLike, f: (v: CubicValues) => CubicValues): DesignDocument {
  const from = readCubic(doc, id, scope);
  if (!from) return doc;
  const to = legalCubic(f(from));
  const changed = CUBIC_KEYS.filter((k) => to[k] !== from[k]);
  if (!changed.length || changed.some((k) => !Number.isFinite(to[k]))) return doc;
  return patchStations(doc, id, scope, (v) => {
    const q = { ...Object.fromEntries(CUBIC_KEYS.map((k) => [k, v[k] ?? 0])) } as CubicValues;
    for (const k of changed) q[k] = q[k] === from[k] ? to[k] : q[k] + to[k] - from[k];
    return { ...v, ...legalCubic(q) };
  });
}

const SHAPERS: Record<ShapeProperty, (v: CubicValues, x: number) => CubicValues> = {
  thickness: withThickness, thicknessAt: withThicknessAt, camber: withCamber, camberAt: withCamberAt, noseRadius: withNoseRadius, teAngle: withTeAngle,
};

export function setShape(doc: DesignDocument, id: string, prop: ShapeProperty, value: number, opt: EditOptions): DesignDocument {
  if (!Number.isFinite(value)) return doc;
  if (elementOf(doc, id).section === 'cubic') return editCubic(doc, id, opt, (v) => SHAPERS[prop](v, value));
  return prop === 'camber' || prop === 'thickness' ? setElementParam(doc, id, prop, value, opt) : doc;
}

/** Replace the equation section by drawn curves fitted to it. Returns the largest deviation in mm. */
export function toCubic(doc: DesignDocument, id: string): { doc: DesignDocument; error: number } {
  const part = elementOf(doc, id);
  if (part.section === 'cubic') return { doc, error: 0 };
  const loft = loftOf(doc, id);
  const seen = new Map<string, { values: CubicValues; error: number }>();
  const fitAt = (y: number) => {
    const p = loft.paramsAt(y);
    const key = `${p.camber},${p.thickness}`;
    let f = seen.get(key);
    if (!f) { f = fitCubic((u) => surfaceHeight(p, u, 1), (u) => surfaceHeight(p, u, -1), measureSection(p).noseRadius); seen.set(key, f); }
    return { ...f, chord: p.chord };
  };
  let error = 0;
  const strip = ({ camber: _c, thickness: _t, ...rest }: StationValues): StationValues => rest;
  const stations = part.stations.map((s) => {
    const f = fitAt(s.y);
    error = Math.max(error, f.error * f.chord);
    const zero = Object.fromEntries(CUBIC_KEYS.map((k) => [k, 0])) as CubicValues;
    // Slopes of the analytic shape values are carried over through a small finite difference.
    if (s.m.camber || s.m.thickness) {
      const h = 2;
      const a = fitAt(s.y - h).values;
      const b = fitAt(s.y + h).values;
      for (const k of CUBIC_KEYS) zero[k] = quiet((b[k] - a[k]) / (2 * h));
    }
    return { ...s, v: { ...strip(s.v), ...f.values }, m: { ...strip(s.m), ...zero } };
  });
  return { doc: replacePart(doc, { ...part, section: 'cubic', stations }), error };
}

/* ------------------------------------------------------------- whole wing */

/** Centre dip in millimetres below the seed spine. Neighbouring stations and their slope stay fixed. */
export const readDip = (doc: DesignDocument): number => {
  const s = doc.assembly.spine.stations.find((q) => q.y === 0);
  return s ? 0 - s.dz : 0;
};

export function setCentreDip(doc: DesignDocument, dip: number): DesignDocument {
  if (!Number.isFinite(dip)) return doc;
  const v = clamp(dip, LIMITS.dip.min, LIMITS.dip.max);
  if (v === readDip(doc)) return doc;
  return withAssembly(doc, {
    spine: { ...doc.assembly.spine, stations: doc.assembly.spine.stations.map((s) => (s.y === 0 ? { ...s, dz: 0 - v } : s)) },
  });
}

/** Height of the whole wing at one station, relative to its unbent spine. The mirrored station follows while linked. */
export const readHeight = (doc: DesignDocument, y: number): number => doc.assembly.spine.stations.find((s) => sameY(s.y, y))?.dz ?? 0;
export function setHeight(doc: DesignDocument, y: number, dz: number): DesignDocument {
  if (!Number.isFinite(dz) || dz === readHeight(doc, y)) return doc;
  const v = clamp(dz, -LIMITS.dip.max, LIMITS.tipRise.max);
  const { spine, linked } = doc.assembly;
  return withAssembly(doc, { spine: { ...spine, stations: spine.stations.map((s) => (sameY(s.y, y) || (linked && sameY(s.y, -y)) ? { ...s, dz: v } : s)) } });
}

export function setTipRise(doc: DesignDocument, rise: number): DesignDocument {
  if (!Number.isFinite(rise)) return doc;
  const v = clamp(rise, LIMITS.tipRise.min, LIMITS.tipRise.max);
  return v === doc.assembly.spine.tipRise ? doc : withAssembly(doc, { spine: { ...doc.assembly.spine, tipRise: v } });
}

export const rename = (doc: DesignDocument, name: string): DesignDocument => {
  const n = name.trim().slice(0, 80);
  return n && n !== doc.name ? { ...doc, name: n } : doc;
};

const fromSeed = (doc: DesignDocument) => doc.derivedFrom?.schema === 'strata.reference-wing.v1';
/** An element can go back to RW-01 only in a design that started from it. */
export const canReset = (doc: DesignDocument, id: string): boolean => fromSeed(doc) && findPart(installedSeedDocument(), id) !== undefined;
export function resetElement(doc: DesignDocument, id: string): DesignDocument {
  const seed = canReset(doc, id) ? findPart(installedSeedDocument(), id) : undefined;
  return seed && seed.kind === 'wing-element' ? replacePart(doc, seed) : doc;
}

/* ------------------------------------------------------------- differences */

/** Human-readable parameter differences, for A/B comparison. */
export interface DesignDifference { label: string; a: string; b: string }

export function describeDifferences(a: DesignDocument, b: DesignDocument): DesignDifference[] {
  const out: DesignDifference[] = [];
  const num = (v: number, unit: string, d = 1) => `${v.toFixed(d)}${unit}`;
  const add = (label: string, x: number, y: number, fmt: (v: number) => string) => {
    if (Math.abs(x - y) > 1e-9) out.push({ label, a: fmt(x), b: fmt(y) });
  };
  const mm = (v: number) => num(v, ' mm');
  add('Centre dip', readDip(a), readDip(b), mm);
  add('Tip rise', a.assembly.spine.tipRise, b.assembly.spine.tipRise, mm);
  add('Half span', a.assembly.halfSpan, b.assembly.halfSpan, mm);
  type Read = [string, (d: DesignDocument, id: string, s: EditScope) => number, (v: number) => string];
  const place = (key: 'chord' | 'incidence' | 'dx' | 'dz') => (d: DesignDocument, id: string, s: EditScope) => readParam(d, id, key, s);
  const shape = (key: ShapeProperty) => (d: DesignDocument, id: string, s: EditScope) => readShape(d, id, s)[key];
  const pc = (v: number) => num(v * 100, '%', 2);
  const reads: Read[] = [
    ['chord', place('chord'), mm], ['camber', shape('camber'), pc], ['thickness', shape('thickness'), pc],
    ['incidence', place('incidence'), (v) => num(v, '°', 2)], ['offset X', place('dx'), (v) => num(v, ' mm', 2)], ['offset Z', place('dz'), (v) => num(v, ' mm', 2)],
    ['nose radius', (d, id, s) => shape('noseRadius')(d, id, s) * readParam(d, id, 'chord', s), (v) => num(v, ' mm', 2)],
    ['trailing-edge angle', shape('teAngle'), (v) => num(v, '°', 1)],
  ];
  const ids = [...new Set([...a.assembly.elementOrder, ...b.assembly.elementOrder])];
  for (const id of ids) {
    const pa = findPart(a, id);
    const pb = findPart(b, id);
    if (!pa || !pb || !isWingElement(pa) || !isWingElement(pb)) { const p = pa ?? pb; if (p) out.push({ label: p.name, a: pa ? 'present' : 'none', b: pb ? 'present' : 'none' }); continue; }
    if (pa === pb) continue;
    const drawn = pa.section === 'cubic' || pb.section === 'cubic';
    for (const [label, read, f] of drawn ? reads : reads.slice(0, 6)) {
      const c: [number, number] = [read(a, id, 'centre'), read(b, id, 'centre')];
      const t: [number, number] = [read(a, id, 'tip'), read(b, id, 'tip')];
      const same = Math.abs(c[1] - c[0] - (t[1] - t[0])) < 1e-9 && Math.abs(c[0] - t[0]) < 1e-9;
      if (same) add(`${pa.name} ${label}`, c[0], c[1], f);
      else {
        add(`${pa.name} ${label}, centre`, c[0], c[1], f);
        add(`${pa.name} ${label}, tip`, t[0], t[1], f);
      }
    }
    if (drawn && shapeKeys('cubic').some((k) => Math.abs(readParam(a, id, k, 'centre') - readParam(b, id, k as CubicKey, 'centre')) > 1e-9) && !out.some((d) => d.label.startsWith(pa.name)))
      out.push({ label: `${pa.name} section`, a: 'as drawn', b: 'redrawn' });
    add(`${pa.name} stations`, pa.stations.length, pb.stations.length, (v) => String(v));
  }
  const ma = a.assembly.motion;
  const mb = b.assembly.motion;
  add('Hinge XR', ma.axisX, mb.axisX, mm);
  add('Hinge Z', ma.axisZ, mb.axisZ, mm);
  add('Straight angle', ma.straightAngle, mb.straightAngle, (v) => num(v, '°', 1));
  for (const p of [...a.assembly.parts, ...b.assembly.parts.filter((q) => !findPart(a, q.id))]) {
    if (isWingElement(p)) continue;
    const pa = findPart(a, p.id);
    const pb = findPart(b, p.id);
    if (!pa || !pb) out.push({ label: p.name, a: pa ? 'present' : 'none', b: pb ? 'present' : 'none' });
    else if (pa !== pb && JSON.stringify(pa) !== JSON.stringify(pb)) out.push({ label: p.name, a: 'as built', b: 'changed' });
  }
  return out;
}

export type { SectionParams };
