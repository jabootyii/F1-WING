import type { DesignDocument, ElementStation, Part, RearWingAssembly, StationKey, WingElementPart } from './document';
import { findPart, isWingElement } from './document';
import { ElementLoft, Spine } from '../geometry/loft';
import { trailingEdge } from '../geometry/section';
import { installedSeedDocument } from './seed';

/**
 * Pure edits: document in, document out. Undo keeps whole snapshots, so an undone edit returns the
 * identical object and therefore the identical hashes and cached results.
 */
export type EditScope = 'span' | 'centre' | 'tip';
export interface EditOptions {
  scope: EditScope;
  /** Translate downstream elements with this trailing edge so each slot is retained. */
  keepSlots: boolean;
}

export const LIMITS: Record<StationKey | 'dip' | 'tipRise', { min: number; max: number }> = {
  chord: { min: 30, max: 420 },
  camber: { min: -0.03, max: 0.16 },
  thickness: { min: 0.03, max: 0.22 },
  incidence: { min: -20, max: 60 },
  dx: { min: -150, max: 150 },
  dz: { min: -120, max: 120 },
  dip: { min: -80, max: 140 },
  tipRise: { min: -40, max: 160 },
};

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const withAssembly = (doc: DesignDocument, a: Partial<RearWingAssembly>): DesignDocument =>
  ({ ...doc, assembly: { ...doc.assembly, ...a } });

const replacePart = (doc: DesignDocument, part: Part): DesignDocument =>
  withAssembly(doc, { parts: doc.assembly.parts.map((p) => (p.id === part.id ? part : p)) });

const element = (doc: DesignDocument, id: string): WingElementPart => {
  const p = findPart(doc, id);
  if (!p || !isWingElement(p)) throw new Error(`Not a wing element: ${id}`);
  return p;
};

const inScope = (s: ElementStation, scope: EditScope): boolean =>
  scope === 'span' || (scope === 'centre' ? s.y === 0 : s.y !== 0);

/** Value shown for a scope. Linked symmetry makes both tips equal. */
export function readParam(doc: DesignDocument, id: string, key: StationKey, scope: EditScope): number {
  const st = element(doc, id).stations;
  const s = scope === 'tip' ? st[st.length - 1] : (st.find((q) => q.y === 0) ?? st[0]);
  return s.v[key];
}

const loftOf = (doc: DesignDocument, id: string) => new ElementLoft(element(doc, id), new Spine(doc.assembly));

export function setElementParam(doc: DesignDocument, id: string, key: StationKey, value: number, opt: EditOptions): DesignDocument {
  if (!Number.isFinite(value)) return doc;
  const { min, max } = LIMITS[key];
  const target = clamp(value, min, max);
  const delta = target - readParam(doc, id, key, opt.scope);
  if (delta === 0) return doc;
  const part = element(doc, id);
  const stations = part.stations.map((s) =>
    inScope(s, opt.scope) ? { ...s, v: { ...s.v, [key]: clamp(s.v[key] + delta, min, max) } } : s);
  let next = replacePart(doc, { ...part, stations });
  const order = doc.assembly.elementOrder;
  const downstream = order.slice(order.indexOf(id) + 1);
  if (opt.keepSlots && downstream.length) {
    const before = loftOf(doc, id);
    const after = loftOf(next, id);
    for (const other of downstream) {
      const p = element(next, other);
      next = replacePart(next, {
        ...p,
        stations: p.stations.map((s) => {
          const [ax, az] = trailingEdge(before.paramsAt(s.y));
          const [bx, bz] = trailingEdge(after.paramsAt(s.y));
          return { ...s, v: { ...s.v, dx: s.v.dx + bx - ax, dz: s.v.dz + bz - az } };
        }),
      });
    }
  }
  return next;
}

/** Centre dip in millimetres below the seed spine. Tips and their slope stay fixed. */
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

export function setTipRise(doc: DesignDocument, rise: number): DesignDocument {
  if (!Number.isFinite(rise)) return doc;
  const v = clamp(rise, LIMITS.tipRise.min, LIMITS.tipRise.max);
  return v === doc.assembly.spine.tipRise ? doc : withAssembly(doc, { spine: { ...doc.assembly.spine, tipRise: v } });
}

export const rename = (doc: DesignDocument, name: string): DesignDocument => {
  const n = name.trim().slice(0, 80);
  return n && n !== doc.name ? { ...doc, name: n } : doc;
};

/** Put one element back to its RW-01 definition. */
export function resetElement(doc: DesignDocument, id: string): DesignDocument {
  const seed = findPart(installedSeedDocument(), id);
  return seed && seed.kind === 'wing-element' ? replacePart(doc, seed) : doc;
}

/** Human-readable parameter differences, for A/B comparison. */
export interface DesignDifference { label: string; a: string; b: string }

export function describeDifferences(a: DesignDocument, b: DesignDocument): DesignDifference[] {
  const out: DesignDifference[] = [];
  const num = (v: number, unit: string, d = 1) => `${v.toFixed(d)}${unit}`;
  const add = (label: string, x: number, y: number, fmt: (v: number) => string) => {
    if (Math.abs(x - y) > 1e-9) out.push({ label, a: fmt(x), b: fmt(y) });
  };
  add('Centre dip', readDip(a), readDip(b), (v) => num(v, ' mm'));
  add('Tip rise', a.assembly.spine.tipRise, b.assembly.spine.tipRise, (v) => num(v, ' mm'));
  const fmt: Record<StationKey, [string, (v: number) => string]> = {
    chord: ['chord', (v) => num(v, ' mm')],
    camber: ['camber', (v) => num(v * 100, '%', 2)],
    thickness: ['thickness', (v) => num(v * 100, '%', 2)],
    incidence: ['incidence', (v) => num(v, '°', 2)],
    dx: ['offset X', (v) => num(v, ' mm', 2)],
    dz: ['offset Z', (v) => num(v, ' mm', 2)],
  };
  for (const id of a.assembly.elementOrder) {
    const pa = findPart(a, id);
    const pb = findPart(b, id);
    if (!pa || !pb || !isWingElement(pa) || !isWingElement(pb)) continue;
    for (const key of Object.keys(fmt) as StationKey[]) {
      const [label, f] = fmt[key];
      const c: [number, number] = [readParam(a, id, key, 'centre'), readParam(b, id, key, 'centre')];
      const t: [number, number] = [readParam(a, id, key, 'tip'), readParam(b, id, key, 'tip')];
      const same = Math.abs(c[1] - c[0] - (t[1] - t[0])) < 1e-9 && Math.abs(c[0] - t[0]) < 1e-9;
      if (same) add(`${pa.name} ${label}`, c[0], c[1], f);
      else {
        add(`${pa.name} ${label}, centre`, c[0], c[1], f);
        add(`${pa.name} ${label}, tip`, t[0], t[1], f);
      }
    }
  }
  return out;
}
