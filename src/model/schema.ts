import type { DesignDocument, Part } from './document';
import { DESIGN_SCHEMA, STATION_KEYS } from './document';
import { SEED, installedSeedDocument, type Seed } from './seed';
import { canonicalJson, hashJson } from '../core/hash';

/** Strict structural validation. Imported files are data and are never trusted. */
export class SchemaError extends Error {
  constructor(readonly path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = 'SchemaError';
  }
}

type Obj = Record<string, unknown>;
const fail = (path: string, m: string): never => { throw new SchemaError(path, m); };
const obj = (v: unknown, path: string): Obj =>
  (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : fail(path, 'expected an object'));
const arr = (v: unknown, path: string, max = 200): unknown[] =>
  (Array.isArray(v) && v.length <= max ? v : fail(path, `expected an array of at most ${max} items`));
const str = (v: unknown, path: string, max = 400): string =>
  (typeof v === 'string' && v.length <= max ? v : fail(path, 'expected a short string'));
const num = (v: unknown, path: string, lo = -1e5, hi = 1e5): number =>
  (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : fail(path, `expected a number from ${lo} to ${hi}`));
const bool = (v: unknown, path: string): boolean => (typeof v === 'boolean' ? v : fail(path, 'expected true or false'));
const sideOf = (v: unknown, path: string): -1 | 1 => (v === -1 || v === 1 ? v : fail(path, 'expected -1 or 1'));

function part(v: unknown, path: string): Part {
  const o = obj(v, path);
  const base = { id: str(o.id, `${path}.id`), name: str(o.name, `${path}.name`) };
  if (!/^[a-z0-9-]{1,40}$/i.test(base.id)) fail(`${path}.id`, 'use letters, digits and hyphens');
  const values = (q: unknown, p: string) => {
    const s = obj(q, p);
    return Object.fromEntries(STATION_KEYS.map((k) => [k, num(s[k], `${p}.${k}`)])) as Record<(typeof STATION_KEYS)[number], number>;
  };
  switch (o.kind) {
    case 'wing-element': {
      const origin = obj(o.origin, `${path}.origin`);
      const stations = arr(o.stations, `${path}.stations`).map((s, i) => {
        const p = `${path}.stations[${i}]`;
        const q = obj(s, p);
        const st = { id: str(q.id, `${p}.id`), y: num(q.y, `${p}.y`), v: values(q.v, `${p}.v`), m: values(q.m, `${p}.m`) };
        if (!(st.v.chord > 0)) fail(`${p}.v.chord`, 'chord must be positive');
        if (!(st.v.thickness > 0)) fail(`${p}.v.thickness`, 'thickness must be positive');
        return st;
      });
      if (stations.length < 2) fail(`${path}.stations`, 'needs at least two stations');
      for (let i = 1; i < stations.length; i++) if (!(stations[i].y > stations[i - 1].y)) fail(`${path}.stations[${i}].y`, 'stations must increase in Y');
      if (o.role !== 'mainplane' && o.role !== 'flap') fail(`${path}.role`, 'expected mainplane or flap');
      return {
        ...base, kind: 'wing-element', role: o.role as 'mainplane' | 'flap',
        origin: { x: num(origin.x, `${path}.origin.x`), z: num(origin.z, `${path}.origin.z`) },
        stations, movableInboard: bool(o.movableInboard, `${path}.movableInboard`),
      };
    }
    case 'endplate':
      return {
        ...base, kind: 'endplate', side: sideOf(o.side, `${path}.side`),
        innerY: num(o.innerY, `${path}.innerY`, 1, 2000), thickness: num(o.thickness, `${path}.thickness`, 0.5, 80),
        edgeThickness: num(o.edgeThickness, `${path}.edgeThickness`, 0.2, 80), taperWidth: num(o.taperWidth, `${path}.taperWidth`, 0, 300),
        outline: arr(o.outline, `${path}.outline`, 60).map((c, i) => {
          const p = `${path}.outline[${i}]`;
          const q = obj(c, p);
          return { id: str(q.id, `${p}.id`), x: num(q.x, `${p}.x`), z: num(q.z, `${p}.z`), r: num(q.r, `${p}.r`, 0, 1000) };
        }),
      };
    case 'pylon': {
      const m = obj(o.mount, `${path}.mount`);
      return {
        ...base, kind: 'pylon', y: num(o.y, `${path}.y`),
        mount: { elementId: str(m.elementId, `${path}.mount.elementId`), chordFraction: num(m.chordFraction, `${path}.mount.chordFraction`, 0, 1) },
        path: arr(o.path, `${path}.path`, 60).map((c, i) => {
          const p = `${path}.path[${i}]`;
          const q = obj(c, p);
          return { x: num(q.x, `${p}.x`), z: num(q.z, `${p}.z`), w: num(q.w, `${p}.w`, 0.5, 500), t: num(q.t, `${p}.t`, 0.5, 200) };
        }),
      };
    }
    case 'pivot':
      return {
        ...base, kind: 'pivot', side: sideOf(o.side, `${path}.side`),
        ribThickness: num(o.ribThickness, `${path}.ribThickness`, 0.5, 50), ribMargin: num(o.ribMargin, `${path}.ribMargin`, 0.5, 80),
        links: arr(o.links, `${path}.links`, 10).map((c, i) => {
          const p = `${path}.links[${i}]`;
          const q = obj(c, p);
          return { elementId: str(q.elementId, `${p}.elementId`), chordFraction: num(q.chordFraction, `${p}.chordFraction`, 0, 1) };
        }),
      };
    default:
      return fail(`${path}.kind`, `unknown part kind ${JSON.stringify(o.kind)}`);
  }
}

export function parseDesign(value: unknown): DesignDocument {
  const o = obj(migrate(value), 'document');
  if (o.schema !== DESIGN_SCHEMA) fail('document.schema', `unsupported schema ${JSON.stringify(o.schema)}`);
  const a = obj(o.assembly, 'assembly');
  if (a.kind !== 'rear-wing') fail('assembly.kind', 'expected rear-wing');
  const frame = obj(a.frame, 'assembly.frame');
  const spine = obj(a.spine, 'assembly.spine');
  const motion = obj(a.motion, 'assembly.motion');
  const parts = arr(a.parts, 'assembly.parts').map((p, i) => part(p, `assembly.parts[${i}]`));
  const ids = new Set(parts.map((p) => p.id));
  if (ids.size !== parts.length) fail('assembly.parts', 'part ids must be unique');
  const order = arr(a.elementOrder, 'assembly.elementOrder', 12).map((s, i) => str(s, `assembly.elementOrder[${i}]`));
  const elements = parts.filter((p) => p.kind === 'wing-element').map((p) => p.id);
  if (order.length === 0 || order.length !== elements.length || order.some((id) => !elements.includes(id)) || new Set(order).size !== order.length)
    fail('assembly.elementOrder', 'must list every wing element exactly once');
  for (const p of parts) {
    if (p.kind === 'pylon' && !elements.includes(p.mount.elementId)) fail(`part ${p.id}`, 'is mounted to a missing element');
    if (p.kind === 'pivot' && p.links.some((l) => !elements.includes(l.elementId))) fail(`part ${p.id}`, 'links to a missing element');
  }
  const from = o.derivedFrom === null || o.derivedFrom === undefined ? null : obj(o.derivedFrom, 'derivedFrom');
  return {
    schema: DESIGN_SCHEMA,
    id: str(o.id, 'id'), name: str(o.name, 'name', 80), notes: str(o.notes ?? '', 'notes', 4000),
    derivedFrom: from && { name: str(from.name, 'derivedFrom.name'), schema: str(from.schema, 'derivedFrom.schema'), checksum: str(from.checksum, 'derivedFrom.checksum') },
    assembly: {
      id: str(a.id, 'assembly.id'), kind: 'rear-wing',
      frame: { x: num(frame.x, 'assembly.frame.x'), y: num(frame.y, 'assembly.frame.y'), z: num(frame.z, 'assembly.frame.z') },
      halfSpan: num(a.halfSpan, 'assembly.halfSpan', 50, 3000),
      spine: {
        tipRise: num(spine.tipRise, 'assembly.spine.tipRise', -1000, 1000),
        stations: arr(spine.stations, 'assembly.spine.stations').map((s, i) => {
          const p = `assembly.spine.stations[${i}]`;
          const q = obj(s, p);
          return { id: str(q.id, `${p}.id`), y: num(q.y, `${p}.y`), dz: num(q.dz, `${p}.dz`), slope: num(q.slope, `${p}.slope`) };
        }),
      },
      elementOrder: order, parts,
      motion: {
        axisX: num(motion.axisX, 'motion.axisX'), axisZ: num(motion.axisZ, 'motion.axisZ'),
        movableToAbsY: num(motion.movableToAbsY, 'motion.movableToAbsY', 1), fixedFromAbsY: num(motion.fixedFromAbsY, 'motion.fixedFromAbsY', 1),
        cornerAngle: num(motion.cornerAngle, 'motion.cornerAngle', -90, 90), straightAngle: num(motion.straightAngle, 'motion.straightAngle', -90, 90),
        durationMs: num(motion.durationMs, 'motion.durationMs', 0, 10_000),
      },
    },
  };
}

/** Older or foreign documents become the current schema here. A raw seed file imports as RW-01. */
export function migrate(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const schema = (value as Obj).schema;
  if (schema === 'strata.reference-wing.v1') {
    if (hashJson(value) !== hashJson(SEED)) throw new SchemaError('document', 'this seed differs from the frozen RW-01 seed');
    return installedSeedDocument(value as Seed);
  }
  return value;
}

export const serialiseDesign = (doc: DesignDocument): string => `${JSON.stringify(JSON.parse(canonicalJson(doc)), null, 2)}\n`;
export const parseDesignText = (text: string): DesignDocument => {
  if (text.length > 2_000_000) throw new SchemaError('file', 'larger than 2 MB');
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new SchemaError('file', 'is not valid JSON'); }
  return parseDesign(v);
};
