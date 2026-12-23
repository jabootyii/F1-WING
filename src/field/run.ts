import { divide, markSolids, type Level, type LevelSpec, type VelocityField } from './levels';
import { frozenCut, readManifest, type RunManifest } from './manifest';
import type { EvaluatedAssembly } from '../geometry/evaluate';
import { evaluateDocument } from '../geometry/evaluate';

/** A stored time history in memory. Each snapshot is kept as the integers in the file. */
export interface LoadedRun {
  manifest: RunManifest;
  /** The frozen design. The field is only ever drawn on this. */
  geometry: EvaluatedAssembly;
  contours: Float64Array[];
  frames: Int16Array[];
  /** Fastest stored value of all snapshots, over the inlet speed. */
  peak: number;
}

const count = (levels: LevelSpec[]): number => levels.reduce((a, l) => a + l.nx * l.nz, 0) * 2;

/** Differences along each row to integers, in place. The two components are stored one after the other for each level. */
export function undelta(q: Int16Array, levels: LevelSpec[]): Int16Array {
  let o = 0;
  for (const l of levels) for (let part = 0; part < 2; part++) for (let j = 0; j < l.nz; j++) {
    for (let i = 1; i < l.nx; i++) q[o + i] = (q[o + i] + q[o + i - 1]) << 16 >> 16;
    o += l.nx;
  }
  return q;
}
export function delta(q: Int16Array, levels: LevelSpec[]): Int16Array {
  let o = 0;
  for (const l of levels) for (let part = 0; part < 2; part++) for (let j = 0; j < l.nz; j++) {
    for (let i = l.nx - 1; i > 0; i--) q[o + i] = (q[o + i] - q[o + i - 1]) << 16 >> 16;
    o += l.nx;
  }
  return q;
}

async function inflate(bytes: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/** Compares the file with the checksum in its manifest. Browsers offer this only on localhost and over HTTPS. */
async function genuine(file: ArrayBuffer, sha256: string): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return true;
  const sum = new Uint8Array(await subtle.digest('SHA-256', file));
  return [...sum].map((b) => b.toString(16).padStart(2, '0')).join('') === sha256;
}

export async function decodeFrame(m: RunManifest, file: ArrayBuffer, index: number): Promise<Int16Array> {
  const [at, length] = m.files.chunks[index];
  if (at < 0 || at + length > file.byteLength) throw new Error('The stored frames are incomplete.');
  const raw = await inflate(new Uint8Array(file, at, length));
  if (raw.byteLength !== count(m.plane.levels) * 2) throw new Error('A stored frame has the wrong size.');
  return undelta(new Int16Array(raw), m.plane.levels);
}

/** Builds the levels once. Solids and dividers come from the frozen outline, not from the file. */
export function runField(run: LoadedRun): VelocityField {
  const levels: Level[] = run.manifest.plane.levels.map((s) => ({ ...s, data: new Float32Array(s.nx * s.nz * 4) }));
  const f: VelocityField = { levels, contours: run.contours, dividers: new Float32Array() };
  f.dividers = divide(levels, run.contours);
  return f;
}

/** Writes one stored snapshot into the field. Nothing is interpolated in time. */
export function showFrame(run: LoadedRun, f: VelocityField, index: number): void {
  const q = run.frames[index];
  const { quantum, invalid } = run.manifest.velocity;
  let o = 0;
  for (const L of f.levels) {
    const n = L.nx * L.nz;
    for (let k = 0; k < n; k++) {
      const u = q[o + k];
      const ok = u !== invalid;
      L.data[k * 4] = ok ? u * quantum : 0;
      L.data[k * 4 + 1] = ok ? q[o + n + k] * quantum : 0;
      L.data[k * 4 + 2] = ok ? 1 : 0;
    }
    o += 2 * n;
  }
}

export type Fetcher = (path: string, signal?: AbortSignal) => Promise<Response>;

/** Which run ships with the application, or null when there is none. */
export async function findRun(get: Fetcher, signal?: AbortSignal): Promise<{ folder: string; manifest: RunManifest } | null> {
  const r = await get('fields/index.json', signal);
  if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return null;
  const list = await r.json() as { runs?: unknown };
  const id = Array.isArray(list.runs) ? list.runs[0] : null;
  if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) return null;
  const folder = `fields/${id}`;
  const m = await get(`${folder}/manifest.json`, signal);
  if (!m.ok) throw new Error('The manifest of the stored run is missing.');
  return { folder, manifest: readManifest(await m.json()) };
}

export async function loadRun(found: { folder: string; manifest: RunManifest }, get: Fetcher, progress: (share: number) => void, signal?: AbortSignal): Promise<LoadedRun> {
  const { manifest, folder } = found;
  const geometry = evaluateDocument(manifest.geometry.design);
  const contours = frozenCut(manifest, geometry).map((e) => e.contour);
  const r = await get(`${folder}/${manifest.files.frames}`, signal);
  if (!r.ok) throw new Error('The stored frames are missing.');
  const file = await r.arrayBuffer();
  if (file.byteLength !== manifest.files.bytes) throw new Error('The stored frames are incomplete.');
  if (!await genuine(file, manifest.files.sha256)) throw new Error('The stored frames do not match their manifest.');
  const frames: Int16Array[] = [];
  let peak = 0;
  for (let i = 0; i < manifest.time.values.length; i++) {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    const q = await decodeFrame(manifest, file, i);
    let o = 0;
    for (const l of manifest.plane.levels) {
      const n = l.nx * l.nz;
      for (let k = o; k < o + n; k++) if (q[k] !== manifest.velocity.invalid) peak = Math.max(peak, q[k] * q[k] + q[k + n] * q[k + n]);
      o += 2 * n;
    }
    frames.push(q);
    progress((i + 1) / manifest.time.values.length);
  }
  const run = { manifest, geometry, contours, frames, peak: Math.sqrt(peak) * manifest.velocity.quantum };
  checkMask(run);
  return run;
}

/** The stored mask must agree with the outline. Otherwise the field belongs to another shape or place. */
function checkMask(run: LoadedRun): void {
  const { invalid } = run.manifest.velocity;
  let o = 0;
  for (const l of run.manifest.plane.levels) {
    const solid = markSolids(l, run.contours);
    let wrong = 0;
    let all = 0;
    for (let k = 0; k < solid.length; k++) if (solid[k]) { all++; if (run.frames[0][o + k] !== invalid) wrong++; }
    if (wrong > 0.02 * Math.max(50, all)) throw new Error('The solids in the stored field are not where the frozen design has them.');
    o += 2 * solid.length;
  }
}
