// Turns finished OpenFOAM cases into the small time history the Tunnel view plays.
//   npx vite-node cfd/pack.ts -- --case <dir> --id <name> [--from 8] [--average-from 8] [--fine <dir>] [--step <dir>] [--domain <dir>] [--start <dir>] [--others-from 4]
// Writes public/fields/<name>, and a fixture with raw cell values for the tests.
// The stored grid is interpolated inside each solver cell, with the wall value on the wall. Nothing is
// smoothed, and nothing is interpolated in time.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { cutStation, evaluateDocument } from '../src/geometry/evaluate';
import { slotGaps } from '../src/geometry/checks';
import { poseAngle } from '../src/geometry/motion';
import { installedSeedDocument } from '../src/model/seed';
import { boundsOf, gridOver, markSolids, velocityIn, type LevelSpec } from '../src/field/levels';
import { cutHash, readManifest, RUN_CUT_POINTS, RUN_SCHEMA, type RunManifest, type RunSensitivity } from '../src/field/manifest';
import { delta, runField, showFrame, type LoadedRun } from '../src/field/run';
import type { PoseName } from '../src/model/document';

const args = process.argv.slice(2).filter((a) => a !== '--');
const text = (k: string, d = ''): string => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1]; };
interface Case {
  options: { re: number; wall: number; wake: number; dt: number; upstream: number; downstream: number; side: number; end: number; record: number; every: number };
  referenceChordMm: number; station: number; pose: PoseName; poseAngleDeg: number; geometryHash: string; shapeHash: string; gapsMm: number[];
}
const root = text('case');
if (!root) throw new Error('Give the case with --case');
const read = (dir: string): Case => JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8')) as Case;
const c = read(root);
const L = c.referenceChordMm;

/* ---------------------------------------------------------------- geometry */
const doc = installedSeedDocument();
const ev = evaluateDocument(doc);
const cut = cutStation(ev, c.station, c.pose, RUN_CUT_POINTS);
if (!cut.ok) throw new Error(cut.reason);
const contours = cut.elements.map((e) => e.contour);
if (cutHash(cut.elements) !== c.geometryHash) throw new Error('The design no longer evaluates to the shape that was solved.');

/* The same 16:9 window as the steady plane. 6 mm outside, 3 mm in the near wake, 1.5 mm at the wing. */
const b = boundsOf(contours);
const levels: LevelSpec[] = [
  gridOver({ x0: -114, x1: 1486, z0: 338, z1: 1238 }, 6),
  gridOver({ x0: b.x0 - 60, x1: b.x1 + 500, z0: b.z0 - 80, z1: b.z1 + 110 }, 3),
  gridOver({ x0: b.x0 - 24, x1: b.x1 + 24, z0: b.z0 - 24, z1: b.z1 + 24 }, 1.5),
];
const nodeCount = levels.reduce((a, l) => a + l.nx * l.nz, 0);

/* ------------------------------------------------------------ solver files */
/** A list of vectors as OpenFOAM writes it. */
function vectors(file: string): Float64Array {
  const s = readFileSync(file, 'utf8');
  const at = s.indexOf('nonuniform List<vector>');
  const from = s.indexOf('(', at) + 1;
  const n = Number(/(\d+)\s*\($/.exec(s.slice(at + 23, from))?.[1]);
  const out = new Float64Array(n * 3);
  const re = /[-+\d.eE]+/g;
  re.lastIndex = from;
  for (let i = 0; i < out.length; i++) out[i] = Number((re.exec(s) as RegExpExecArray)[0]);
  return out;
}
/** Integers of a list file, one array for each entry. */
const lists = (file: string): number[][] => { const s = readFileSync(file, 'utf8'); return s.slice(s.search(/\n\d+\s*\n\(/)).split('\n').slice(3).flatMap((l) => { const m = /^\d*\(([\d\s]+)\)/.exec(l); return m ? [m[1].trim().split(/\s+/).map(Number)] : []; }); };
const integers = (file: string): number[] => { const s = readFileSync(file, 'utf8'); return s.slice(s.search(/\n\d+\s*\n\(/)).split('\n').slice(3).filter((l) => /^\d+$/.test(l)).map(Number); };

/** The mesh seen from the side. One layer of cells, so each cell is one polygon of the front plane. */
function planeMesh(dir: string): { x: Float64Array; z: Float64Array; polygons: number[][]; cx: Float64Array; cz: Float64Array; wall: Uint8Array; vertices: number } {
  const at = join(dir, 'constant/polyMesh');
  const raw = readFileSync(join(at, 'points'), 'utf8');
  const p = [...raw.slice(raw.search(/\n\d+\s*\n\(/)).matchAll(/\(([-\d.e+]+) ([-\d.e+]+) ([-\d.e+]+)\)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  const faces = lists(join(at, 'faces'));
  const owner = integers(join(at, 'owner'));
  const boundary = readFileSync(join(at, 'boundary'), 'utf8');
  const polygons: number[][] = [];
  const wall = new Uint8Array(p.length);
  for (const m of boundary.matchAll(/(\w+)\s*\{([^}]*)\}/g)) {
    const get = (k: string) => new RegExp(`\\b${k}\\s+(\\w+);`).exec(m[2])?.[1];
    if (get('nFaces') === undefined) continue;
    const start = Number(get('startFace'));
    for (let i = start; i < start + Number(get('nFaces')); i++) {
      if (get('type') === 'empty' && faces[i].every((v) => p[v][2] < 0.05)) polygons[owner[i]] = faces[i];
      if (get('type') === 'wall') for (const v of faces[i]) wall[v] = 1;
    }
  }
  const [cx, cz] = [new Float64Array(polygons.length), new Float64Array(polygons.length)];
  polygons.forEach((q, i) => { // centroid
    let [a, sx, sz] = [0, 0, 0];
    const [ox, oz] = p[q[0]];
    q.forEach((v, k) => { const [x0, z0] = [p[v][0] - ox, p[v][1] - oz]; const w = q[(k + 1) % q.length]; const [x1, z1] = [p[w][0] - ox, p[w][1] - oz]; const c2 = x0 * z1 - x1 * z0; a += c2; sx += (x0 + x1) * c2; sz += (z0 + z1) * c2; });
    cx[i] = ox + sx / (3 * a); cz[i] = oz + sz / (3 * a);
  });
  return { x: Float64Array.from(p, (v) => v[0]), z: Float64Array.from(p, (v) => v[1]), polygons, cx, cz, wall, vertices: p.length };
}
const table = (file: string): number[][] => readFileSync(file, 'utf8').split('\n').filter((l) => l && l[0] !== '#').map((l) => l.trim().split(/\s+/).map(Number));
/** All start directories of a function object, joined. A later start replaces what it repeats. */
function history(dir: string, name: string, file: string): number[][] {
  const at = join(dir, 'postProcessing', name);
  const rows: number[][] = [];
  for (const t of readdirSync(at).sort((p, q) => Number(p) - Number(q))) { const part = table(join(at, t, file)); while (rows.length && part.length && rows[rows.length - 1][0] >= part[0][0]) rows.pop(); rows.push(...part); }
  return rows;
}
const cells = (dir: string): number => Number(/cells:\s+(\d+)/.exec(readFileSync(join(dir, 'log.checkMesh'), 'utf8'))?.[1]);

const from = Number(text('from', '8'));
/** Frequency of the strongest tone in evenly spaced samples, or null when nothing repeats. */
function tone(t: number[], v: number[]): { frequency: number | null; share: number } {
  const n = v.length;
  const mean = v.reduce((a, q) => a + q, 0) / n;
  const w = v.map((q, i) => (q - mean) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))));
  const span = t[n - 1] - t[0];
  const power: number[] = [];
  const f = (k: number) => k / (4 * span); // four times finer than the record resolves, to find the top of a peak
  const top = Math.min(4 * 12 * span, 2 * n);
  for (let k = 0; k < top; k++) { let [re, im] = [0, 0]; for (let i = 0; i < n; i++) { const p = 2 * Math.PI * f(k) * (t[i] - t[0]); re += w[i] * Math.cos(p); im -= w[i] * Math.sin(p); } power.push(re * re + im * im); }
  let best = 8; // at least two periods inside the record
  for (let k = 8; k < power.length; k++) if (power[k] > power[best]) best = k;
  const sum = power.slice(8).reduce((a, q) => a + q, 0);
  const share = power.slice(Math.max(8, best - 6), best + 7).reduce((a, q) => a + q, 0) / sum;
  const swing = Math.sqrt(v.reduce((a, q) => a + (q - mean) ** 2, 0) / n);
  return { frequency: swing > 1e-4 * Math.abs(mean) ? f(best) : null, share };
}
function summary(dir: string, name: string, change: string, from: number): RunSensitivity & { share: number } {
  const q = read(dir);
  const rows = history(dir, 'forces', 'coefficient.dat').filter((r) => r[0] >= from - 1e-9);
  const mean = (k: number) => rows.reduce((a, r) => a + r[k], 0) / rows.length;
  const down = rows.map((r) => -r[4]);
  const m = -mean(4);
  const { frequency, share } = tone(rows.map((r) => r[0]), down);
  const last = rows[rows.length - 1][0];
  return {
    name, change: `${change}. Averaged over t* ${from} to ${last.toFixed(0)}`, cells: cells(dir), timeStep: q.options.dt, domain: `${q.options.upstream} / ${q.options.downstream} / ±${q.options.side} L`,
    downforce: m, drag: mean(1), swing: Math.sqrt(down.reduce((a, v) => a + (v - m) ** 2, 0) / down.length), frequency, share,
  };
}

/* ----------------------------------------------------------------- frames */
const id = text('id');
if (!/^[\w-]+$/.test(id)) throw new Error('Give a simple name with --id');
const out = join('public/fields', id);
mkdirSync(out, { recursive: true });
const times = readdirSync(root).filter((t) => /^\d+(\.\d+)?$/.test(t) && Number(t) >= from - 1e-9 && existsSync(join(root, t, 'U'))).sort((p, q) => Number(p) - Number(q));
const QUANTUM = 0.002;
const INVALID = -32768;
const mesh = planeMesh(root);
/* Values at the corners of the cells: distance-weighted from the cells around, and zero on a no-slip wall. */
const around: number[][] = Array.from({ length: mesh.vertices }, () => []);
mesh.polygons.forEach((q, i) => { for (const v of q) around[v].push(i); });
const corner = around.map((list, v) => { const w = list.map((i) => 1 / Math.hypot(mesh.cx[i] - mesh.x[v], mesh.cz[i] - mesh.z[v])); const s = w.reduce((a, q) => a + q, 0); return w.map((q) => q / s); });
/* Each grid point lies in one triangle: the centre of a cell and one of its edges. */
const place = levels.map((l) => {
  const cell = new Int32Array(l.nx * l.nz).fill(-1);
  const [va, vb] = [new Int32Array(cell.length), new Int32Array(cell.length)];
  const [wa, wb] = [new Float64Array(cell.length), new Float64Array(cell.length)];
  mesh.polygons.forEach((q, i) => q.forEach((a, k) => {
    const b2 = q[(k + 1) % q.length];
    const [x0, z0] = [mesh.cx[i] * L, mesh.cz[i] * L];
    const [ax, az, bx, bz] = [mesh.x[a] * L - x0, mesh.z[a] * L - z0, mesh.x[b2] * L - x0, mesh.z[b2] * L - z0];
    const area = ax * bz - bx * az;
    const i0 = Math.max(0, Math.ceil((x0 + Math.min(0, ax, bx) - l.x0) / l.step - 1e-6));
    const i1 = Math.min(l.nx - 1, Math.floor((x0 + Math.max(0, ax, bx) - l.x0) / l.step + 1e-6));
    const j0 = Math.max(0, Math.ceil((z0 + Math.min(0, az, bz) - l.z0) / l.step - 1e-6));
    const j1 = Math.min(l.nz - 1, Math.floor((z0 + Math.max(0, az, bz) - l.z0) / l.step + 1e-6));
    for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) {
      const [x, z] = [l.x0 + ii * l.step - x0, l.z0 + j * l.step - z0];
      const [s, t] = [(x * bz - bx * z) / area, (ax * z - x * az) / area];
      if (s < -1e-9 || t < -1e-9 || s + t > 1 + 1e-9) continue;
      const n = j * l.nx + ii;
      cell[n] = i; va[n] = a; vb[n] = b2; wa[n] = s; wb[n] = t;
    }
  }));
  return { cell, va, vb, wa, wb };
});
const solids = levels.map((l) => markSolids(l, contours));
let missing = 0;
solids.forEach((s, i) => { for (let k = 0; k < s.length; k++) if (!s[k] && place[i].cell[k] < 0) missing++; });
const frames = times.map((t) => {
  const U = vectors(join(root, t, 'U'));
  if (U.length !== mesh.polygons.length * 3) throw new Error(`Time ${t} does not fit the mesh.`);
  const V = new Float64Array(mesh.vertices * 2);
  around.forEach((list, v) => { if (!mesh.wall[v]) list.forEach((i, k) => { V[2 * v] += corner[v][k] * U[3 * i]; V[2 * v + 1] += corner[v][k] * U[3 * i + 1]; }); });
  const q = new Int16Array(nodeCount * 2).fill(INVALID);
  let o = 0;
  levels.forEach((l, i) => {
    const n = l.nx * l.nz;
    const { cell, va, vb, wa, wb } = place[i];
    for (let k = 0; k < n; k++) {
      if (cell[k] < 0 || solids[i][k]) continue;
      const w0 = 1 - wa[k] - wb[k];
      for (let part = 0; part < 2; part++) q[o + part * n + k] = Math.round((w0 * U[3 * cell[k] + part] + wa[k] * V[2 * va[k] + part] + wb[k] * V[2 * vb[k] + part]) / QUANTUM);
    }
    o += 2 * n;
  });
  return q;
});
const chunks: [number, number][] = [];
const parts: Buffer[] = [];
let at = 0;
for (const q of frames) { const d = delta(q.slice(), levels); const z = gzipSync(Buffer.from(d.buffer, d.byteOffset, d.byteLength), { level: 9 }); chunks.push([at, z.length]); parts.push(z); at += z.length; }
const data = Buffer.concat(parts);

/* ------------------------------------------------------------ diagnostics */
const forces = history(root, 'forces', 'coefficient.dat');
const [fin, fout] = ['flux_inlet', 'flux_outlet'].map((n) => history(root, n, 'surfaceFieldValue.dat'));
const log = readFileSync(join(root, 'log.icoFoam'), 'utf8');
const continuity: [number, number][] = [];
let courantMax = 0;
{
  let now = 0;
  let c0 = 0;
  for (const line of log.split('\n')) {
    if (line.startsWith('Time = ')) now = Number(line.slice(7));
    else if (line.startsWith('Courant')) c0 = Number(/max: ([\d.e+-]+)/.exec(line)?.[1]);
    else if (line.startsWith('time step continuity')) { const v = Number(/sum local = ([\d.e+-]+)/.exec(line)?.[1]); if (continuity.length && continuity[continuity.length - 1][0] === now) continuity[continuity.length - 1][1] = v; else continuity.push([now, v]); if (now >= from) courantMax = Math.max(courantMax, c0); }
  }
}
const thin = <T,>(a: T[], n = 360): T[] => { const k = Math.max(1, Math.floor(a.length / n)); return a.filter((_, i) => i % k === 0); };
const round = (v: number, d = 5) => Number(v.toPrecision(d));
const flux = thin(fin.map((r, i) => [r[0], (r[1] + fout[i][1]) / Math.abs(r[1])] as const).filter((r) => r[0] > 0));
const cont = new Map(continuity.map(([t, v]) => [t.toFixed(6), v]));
const check = readFileSync(join(root, 'log.checkMesh'), 'utf8');
const base = summary(root, 'Used here', 'Reference', Number(text('average-from', String(from))));
const others = ([['fine', 'Finer grid', 'All cells 0.71 times as large, time step 0.7 times'], ['step', 'Half time step', 'Same grid'], ['domain', 'Larger domain', 'Boundaries 1.6 times as far away'], ['start', 'Other start', 'Same grid, step and boundaries, started from the state of the larger domain']] as const)
  .flatMap(([k, n, w]) => (text(k) ? [summary(text(k), n, w, Number(text('others-from', '4')))] : []));
const bare = ({ share: _, ...s }: RunSensitivity & { share: number }): RunSensitivity => ({ ...s, downforce: round(s.downforce), drag: round(s.drag), swing: round(s.swing, 3), frequency: s.frequency === null ? null : round(s.frequency, 3) });
const shown = forces.filter((r) => r[0] >= 0.2);
const f = thin(shown, 420);
/** Cells of the mesh across the narrowest place of each slot, counted from the size field of the mesh. */
const across = slotGaps(ev, c.station, c.pose).map((g) => { let n = 0; let s = 0; const h = g.gap / L; while (s < h) { s += c.options.wall + 0.085 * Math.min(s, h - s); n++; } return n; });

const manifest: RunManifest = {
  schema: RUN_SCHEMA, id, title: `RW-01 at Reynolds number ${c.options.re.toLocaleString('en')}`, scope: 'section-2d-unsteady', created: new Date().toISOString().slice(0, 10),
  geometry: { designName: doc.name, shapeHash: c.shapeHash, cutHash: c.geometryHash, pose: c.pose, poseAngleDeg: poseAngle(doc.assembly.motion, c.pose), stationY: c.station, gapsMm: c.gapsMm.map((g) => round(g, 5)), design: doc },
  plane: { origin: 'design frame', axes: 'XR aft, Z up', units: 'mm', y: c.station, levels },
  velocity: { components: ['vx', 'vz'], dividedBy: 'inlet speed', encoding: 'gzip int16, difference to the left', quantum: QUANTUM, invalid: INVALID },
  inlet: { speed: 1, direction: '+X', reynolds: c.options.re, referenceLengthMm: L, viscosity: 1 / c.options.re },
  time: { unit: 'chord lengths of free-stream travel', values: times.map(Number), steps: times.map((t) => Math.round(Number(t) / c.options.dt)), excludedBefore: from, timeStep: c.options.dt, computedTo: Math.max(...forces.map((r) => r[0])) },
  solver: { name: 'OpenFOAM icoFoam', version: 'v2412', algorithm: 'PISO, 2 pressure corrections and 1 for non-orthogonality', schemes: 'Second order: backward in time, linear-upwind convection, linear diffusion', tolerances: 'Pressure 1e-6, velocity 1e-7' },
  mesh: { cells: base.cells, wallCellMm: round(c.options.wall * L, 3), wakeCellMm: round(c.options.wake * L, 3), cellsAcrossSlots: across, maxNonOrthogonality: round(Number(/non-orthogonality Max: ([\d.]+)/.exec(check)?.[1]), 3), maxSkewness: round(Number(/Max skewness = ([\d.]+)/.exec(check)?.[1]), 3) },
  boundaries: { upstream: c.options.upstream, downstream: c.options.downstream, side: c.options.side, inlet: 'Uniform speed 1 along +X, no turbulence', outlet: 'Zero pressure, no backflow', sides: 'Slip', walls: 'No slip on every element' },
  diagnostics: {
    time: flux.map((r) => round(r[0])), continuity: flux.map((r) => round(cont.get(r[0].toFixed(6)) ?? 0, 3)), netFlow: flux.map((r) => round(r[1], 3)), courantMax: round(courantMax, 3),
    forceTime: f.map((r) => round(r[0])), downforce: f.map((r) => round(-r[4], 4)), drag: f.map((r) => round(r[1], 4)),
    frequency: bare(base).frequency, meanDownforce: round(base.downforce), meanDrag: round(base.drag), sensitivity: [base, ...others].map(bare),
    rawCheck: { frames: 0, points: 0, maxError: 0, meanError: 0 },
  },
  limits: [
    `A teaching case at Reynolds number ${c.options.re.toLocaleString('en')}. The wing at 180 km/h is near 1.5 million, where the flow is turbulent.`,
    'Two-dimensional and laminar. Real wakes at this Reynolds number break up along the span, so the vortices here are too regular and too strong.',
    'One fixed position. The flaps do not move during the run.',
    'Time is counted in chord lengths of inlet flow. There are no seconds and no road speed.',
    ...(text('start') ? ['This flow has two patterns. From another start, the same case shed more slowly and gave more downforce for as long as it was computed. The run shows one of the two.'] : []),
  ],
  files: { frames: 'frames.bin', bytes: data.length, chunks, sha256: createHash('sha256').update(data).digest('hex') },
};

/* ------------------------------------------- stored grid against raw cells */
const run: LoadedRun = { manifest, geometry: ev, contours, frames, peak: 0 };
const field = runField(run);
const window = { x0: levels[0].x0, x1: levels[0].x0 + (levels[0].nx - 1) * 6, z0: levels[0].z0, z1: levels[0].z0 + (levels[0].nz - 1) * 6 };
const usable: number[] = [];
for (let i = 0; i < mesh.cx.length; i++) { const [x, z] = [mesh.cx[i] * L, mesh.cz[i] * L]; if (x > window.x0 && x < window.x1 && z > window.z0 && z < window.z1) usable.push(i); }
let worst = { e: 0, x: 0, z: 0 };
const picked = [0, 0.27, 0.51, 0.76, 1].map((s) => Math.round(s * (times.length - 1)));
const fixture: { frame: number; step: number; time: number; cells: number[][] }[] = [];
let seed = 12345;
const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const errors: number[] = [];
for (const k of picked) {
  const raw = vectors(join(root, times[k], 'U'));
  showFrame(run, field, k);
  const sample: number[][] = [];
  for (const i of usable) {
    const [x, z] = [mesh.cx[i] * L, mesh.cz[i] * L];
    const v = velocityIn(field, x, z);
    if (!v) continue;
    const e = Math.hypot(v[0] - raw[3 * i], v[1] - raw[3 * i + 1]);
    errors.push(e);
    if (e > worst.e) worst = { e, x, z };
  }
  while (sample.length < 120) { const i = usable[Math.floor(random() * usable.length)]; sample.push([mesh.cx[i] * L, mesh.cz[i] * L, raw[3 * i], raw[3 * i + 1]].map((v) => Number(v.toFixed(5)))); }
  fixture.push({ frame: k, step: manifest.time.steps[k], time: manifest.time.values[k], cells: sample });
}
const toWall = (x: number, z: number): number => Math.min(...contours.flatMap((c) => { const d: number[] = []; for (let i = 0; i + 3 < c.length; i += 2) { const [ax, az, bx, bz] = [c[i], c[i + 1], c[i + 2], c[i + 3]]; const s = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2 || 1))); d.push(Math.hypot(ax + s * (bx - ax) - x, az + s * (bz - az) - z)); } return d; }));
const sorted = Float64Array.from(errors).sort();
const mean = errors.reduce((a, v) => a + v, 0) / errors.length;
manifest.diagnostics.rawCheck = { frames: picked.length, points: errors.length, maxError: round(sorted[sorted.length - 1], 3), meanError: round(mean, 3) };
readManifest(JSON.parse(JSON.stringify(manifest)));

writeFileSync(join(out, 'frames.bin'), data);
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest));
writeFileSync('public/fields/index.json', JSON.stringify({ runs: [id] }) + '\n');
mkdirSync('tests/fixtures', { recursive: true });
writeFileSync(`tests/fixtures/${id}-raw.json`, JSON.stringify({ source: 'Cell-centre velocities copied from the OpenFOAM time directories', frames: fixture }));
console.log(`${times.length} snapshots, t* ${times[0]} to ${times[times.length - 1]}, ${(data.length / 1e6).toFixed(2)} MB. ${missing} open grid points were in no cell.`);
console.log(`Stored grid against ${errors.length} raw cell values in ${picked.length} snapshots: mean ${mean.toFixed(4)}, 99% below ${sorted[Math.floor(sorted.length * 0.99)].toFixed(3)}, max ${sorted[sorted.length - 1].toFixed(3)} of the inlet speed, at XR ${worst.x.toFixed(1)}, Z ${worst.z.toFixed(1)}, ${toWall(worst.x, worst.z).toFixed(2)} mm from the wing`);
for (const s of [base, ...others]) console.log(`${s.name.padEnd(16)} ${String(s.cells).padStart(7)} cells  dt ${s.timeStep}  downforce ${s.downforce.toFixed(4)}  drag ${s.drag.toFixed(4)}  rms ${s.swing.toFixed(4)}  f ${s.frequency?.toFixed(3) ?? 'none'} (${(s.share * 100).toFixed(0)}% of the fluctuation)`);
if (!existsSync(join(out, 'manifest.json'))) throw new Error('Nothing was written.');
