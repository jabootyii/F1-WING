import { afterAll, describe, expect, it, vi } from 'vitest';
import { installedSeedDocument } from '../src/model/seed';
import { setElementParam } from '../src/model/commands';
import { cutStation, evaluateDocument } from '../src/geometry/evaluate';
import { slotGaps } from '../src/geometry/checks';
import { poseAngle } from '../src/geometry/motion';
import { insidePolygon } from '../src/geometry/planar';
import { designToScene } from '../src/core/frames';
import { solvePanels, velocityAt, type PanelSolution } from '../src/solver/panel';
import { planSection, type SectionRequest } from '../src/solver/section';
import { SectionClient, StaleResponse, type WorkerLike } from '../src/solver/client';
import type { WorkerRequest, WorkerResponse } from '../src/solver/protocol';
import { boundsOf, divide, emptyLevel, markSolids, planLevels, speedOf, velocityIn, velocityOn, type Level, type VelocityField } from '../src/field/levels';
import { convertScale, DEFAULT_SCALE, DEFAULT_STEADY, mapColor, mapPosition, OVER, ratioScale, speedPaint, ticks, UNDER } from '../src/field/scale';
import { cutHash, frozenCut, readManifest, RUN_CUT_POINTS, RUN_SCHEMA, sameGeometry, type RunManifest } from '../src/field/manifest';
import { delta, undelta } from '../src/field/run';
import type { PoseName } from '../src/model/document';

const doc = installedSeedDocument();
const ev = evaluateDocument(doc);
const window2d = { x0: -140, x1: 1530, z0: 290, z1: 1230 };
const request = (pose: PoseName, y = 0): SectionRequest => { const p = planSection(ev, y, pose, 192); if (!p.ok) throw new Error(p.reason); return p.request; };
const solution = (r: SectionRequest): PanelSolution => solvePanels(r.elements.map((e) => ({ id: e.elementId, xz: e.contour, lifting: true })));
/** The same steps as the worker, without the pauses. */
function sample(sol: PanelSolution, minGap: number): VelocityField {
  const levels = planLevels(sol.contours, window2d, minGap).map(emptyLevel);
  const dividers = divide(levels, sol.contours);
  const v: [number, number] = [0, 0];
  for (const L of levels) {
    const solid = markSolids(L, sol.contours);
    for (let k = 0; k < solid.length; k++) {
      if (solid[k]) continue;
      velocityAt(sol, L.x0 + (k % L.nx) * L.step, L.z0 + Math.floor(k / L.nx) * L.step, v);
      L.data[k * 4] = v[0]; L.data[k * 4 + 1] = v[1]; L.data[k * 4 + 2] = 1;
    }
  }
  return { levels, contours: sol.contours, dividers };
}
const poses = (['corner', 'straight'] as const).map((pose) => {
  const r = request(pose);
  const cut = cutStation(ev, 0, pose, 96);
  if (!cut.ok) throw new Error(cut.reason);
  const gaps = slotGaps(ev, 0, pose);
  const sol = solution(r);
  return { pose, r, sol, gaps, cut, field: sample(sol, Math.min(...gaps.map((g) => g.gap))) };
});

/** Repeatable pseudo-random numbers. */
const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const clearance = (contours: readonly Float64Array[], x: number, z: number): number => {
  let best = Infinity;
  for (const c of contours) for (let i = 0; i + 3 < c.length; i += 2) {
    const [ax, az, dx, dz] = [c[i], c[i + 1], c[i + 2] - c[i], c[i + 3] - c[i + 1]];
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
  }
  return best;
};

describe('Velocity plane', () => {
  it('has the solved velocity at every grid point', () => {
    for (const { sol, field } of poses) {
      const rnd = random(7);
      const v: [number, number] = [0, 0];
      for (const L of field.levels) for (let n = 0; n < 300; n++) {
        const k = Math.floor(rnd() * L.nx * L.nz);
        if (!L.data[k * 4 + 2]) continue;
        velocityAt(sol, L.x0 + (k % L.nx) * L.step, L.z0 + Math.floor(k / L.nx) * L.step, v);
        expect(L.data[k * 4]).toBe(Math.fround(v[0]));
        expect(L.data[k * 4 + 1]).toBe(Math.fround(v[1]));
      }
    }
  });

  it('stays close to the solver between grid points', () => {
    for (const { sol, field, pose } of poses) {
      const rnd = random(11);
      const v: [number, number] = [0, 0];
      const near: number[] = [];
      const far: number[] = [];
      const b = boundsOf(sol.contours);
      for (let n = 0; n < 6000; n++) {
        const close = n % 2 === 0;
        const box = close ? { x0: b.x0 - 20, x1: b.x1 + 20, z0: b.z0 - 20, z1: b.z1 + 20 } : window2d;
        const [x, z] = [box.x0 + rnd() * (box.x1 - box.x0), box.z0 + rnd() * (box.z1 - box.z0)];
        const s = velocityIn(field, x, z);
        if (!s) { expect(sol.contours.some((c) => insidePolygon(c, x, z))).toBe(true); continue; }
        if (clearance(sol.contours, x, z) < 1.5) continue;
        velocityAt(sol, x, z, v);
        (close ? near : far).push(Math.abs(speedOf(s) - speedOf(v)));
      }
      const stat = (a: number[]) => ({ mean: a.reduce((p, q) => p + q, 0) / a.length, max: Math.max(...a) });
      const [n, f] = [stat(near), stat(far)];
      console.log(`${pose}: |sampled − solved| V/U near the wing mean ${n.mean.toExponential(1)} max ${n.max.toFixed(4)}, whole plane mean ${f.mean.toExponential(1)} max ${f.max.toFixed(4)}`);
      expect(n.mean).toBeLessThan(0.001);
      expect(n.max).toBeLessThan(0.05);
      expect(f.mean).toBeLessThan(0.001);
    }
  });

  it('keeps both baseline clearances and samples the slots through their full width', () => {
    const [corner, straight] = poses;
    expect(corner.gaps[0].gap).toBeCloseTo(10, 2);
    expect(straight.gaps[0].gap).toBeCloseTo(34.15, 1);
    expect(corner.gaps[1].gap).toBeCloseTo(10, 2);
    expect(straight.gaps[1].gap).toBeCloseTo(10, 2);
    for (const { field, gaps, pose } of poses) for (const g of gaps) {
      // Walk across the narrowest place. Everything between the walls is air, everything past them is solid.
      const at = (t: number): [number, number] => [g.a[0] + (g.b[0] - g.a[0]) * t, g.a[1] + (g.b[1] - g.a[1]) * t];
      const open = Array.from({ length: 41 }, (_, i) => velocityIn(field, ...at(0.02 + (i / 40) * 0.96)));
      expect(open.every(Boolean), `${pose} ${g.to}`).toBe(true);
      const fine = field.levels[field.levels.length - 1];
      expect(g.gap / fine.step).toBeGreaterThan(7.9);
    }
  });

  it('gives no value inside a solid or off the plane', () => {
    for (const { field, sol } of poses) {
      for (const c of sol.contours) {
        const n = c.length / 2 - 1;
        for (const i of [Math.round(n * 0.2), Math.round(n * 0.35)]) {
          expect(velocityIn(field, (c[2 * i] + c[2 * (n - i)]) / 2, (c[2 * i + 1] + c[2 * (n - i) + 1]) / 2)).toBeNull();
        }
      }
      expect(velocityIn(field, window2d.x0 - 30, 700)).toBeNull();
      expect(velocityIn(field, 500, window2d.z1 + 30)).toBeNull();
    }
  });

  it('never averages the air above a thin edge with the air below it', () => {
    // Every open node gets the number of the side it lies on. A sample may only return its own side.
    for (const { sol, field, pose } of poses) sol.contours.forEach((c, e) => {
      const n = c.length / 2 - 1;
      const b = boundsOf([c]);
      const middle = (x: number): number => { // height of the mid-line at x
        for (let i = 0; i < n / 2; i++) {
          const [xa, xb] = [(c[2 * i] + c[2 * (n - i)]) / 2, (c[2 * i + 2] + c[2 * (n - i - 1)]) / 2];
          if ((xa - x) * (xb - x) <= 0) { const t = (x - xa) / (xb - xa || 1); const h = (k: number) => (c[2 * k + 1] + c[2 * (n - k) + 1]) / 2; return h(i) + (h(i + 1) - h(i)) * t; }
        }
        return NaN;
      };
      const marked: Level[] = field.levels.map((L) => ({ ...L, data: L.data.slice() }));
      for (const L of marked) for (let k = 0; k < L.nx * L.nz; k++) {
        const [x, z] = [L.x0 + (k % L.nx) * L.step, L.z0 + Math.floor(k / L.nx) * L.step];
        const side = z > middle(Math.min(b.x1 - 1e-6, Math.max(b.x0 + 1e-6, x))) ? 1 : 3;
        L.data[k * 4] = side; L.data[k * 4 + 1] = 0;
      }
      let checked = 0;
      const fine = marked[marked.length - 1];
      for (let i = 1; i < n / 2 - 4; i++) for (const [q, side] of [[i, 1], [n - i, 3]] as const) {
        const [x, z] = [c[2 * q], c[2 * q + 1] + (side === 1 ? 0.12 : -0.12)];
        if (x > b.x1 - 0.8 || x < b.x0 + 6 || sol.contours.some((o) => insidePolygon(o, x, z))) continue;
        const v: [number, number] = [0, 0];
        expect(velocityOn(fine, field.dividers, x, z, v)).toBe(true);
        expect(v[0], `${pose} element ${e} at x ${x.toFixed(1)}`).toBeCloseTo(side, 4);
        checked++;
      }
      expect(checked).toBeGreaterThan(60);
    });
  });

  it('stands exactly where the clipped wing is cut', () => {
    // Three known points, each found three ways: panel outline, evaluated surface at the station, scene transform.
    for (const { r, cut } of poses) {
      const known = [
        { e: 0, name: 'mainplane nose', pick: (c: Float64Array) => { let k = 0; for (let i = 0; i < c.length; i += 2) if (c[i] < c[k]) k = i; return k; } },
        { e: 1, name: 'flap 1 trailing edge', pick: () => 0 },
        { e: 2, name: 'flap 2 trailing edge', pick: () => 0 },
      ];
      for (const { e, pick } of known) {
        const panel = r.elements[e].contour;
        const fine = cut.elements[e].contour;
        const [p, q] = [pick(panel), pick(fine)];
        expect(Math.hypot(panel[p] - fine[q], panel[p + 1] - fine[q + 1])).toBeLessThan(0.02);
        const s = designToScene([panel[p], 0, panel[p + 1]]);
        expect(s[0]).toBeCloseTo(panel[p] / 1000, 12);
        expect(s[1]).toBeCloseTo(panel[p + 1] / 1000, 12);
        expect(Math.abs(s[2])).toBe(0);
      }
    }
  });
});

describe('Speed scale', () => {
  it('puts the free stream at green and keeps the order blue, cyan, green, yellow, red', () => {
    expect(mapPosition('speed', 1, 0, 2)).toBe(0.5);
    expect(mapPosition('speed', 1, 0.2, 3)).toBe(0.5);
    const hue = ([r, g, b]: number[]) => { const [M, m] = [Math.max(r, g, b), Math.min(r, g, b)]; const d = M - m; return (60 * (M === r ? ((g - b) / d + 6) % 6 : M === g ? (b - r) / d + 2 : (r - g) / d + 4)); };
    const hues = [0.3, 0.8, 1, 1.38, 1.95].map((v) => hue(speedPaint('speed', v, 0, 2)));
    console.log('hues at V/U 0.3, 0.8, 1, 1.38, 1.95:', hues.map((h) => h.toFixed(0)).join(', '));
    expect(hues[0]).toBeGreaterThan(200);
    expect(hues[1]).toBeGreaterThan(165); expect(hues[1]).toBeLessThan(200);
    expect(hues[2]).toBeGreaterThan(120); expect(hues[2]).toBeLessThan(155);
    expect(hues[3]).toBeGreaterThan(45); expect(hues[3]).toBeLessThan(65);
    expect(hues[4] < 12 || hues[4] > 350).toBe(true);
  });
  it('has steadily rising lightness in the uniform map', () => {
    const light = (c: number[]) => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b; return 116 * Math.cbrt(Y) - 16; };
    const l = Array.from({ length: 33 }, (_, i) => light(mapColor('uniform', i / 32)));
    const d = l.slice(1).map((v, i) => v - l[i]);
    expect(Math.min(...d)).toBeGreaterThan(1);
    expect(Math.max(...d) / Math.min(...d)).toBeLessThan(2);
  });
  it('shows clipping in its own colours', () => {
    const hex = (c: number[]) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    expect(hex(speedPaint('speed', 2.01, 0, 2))).toBe(OVER);
    expect(hex(speedPaint('speed', 0.1, 0.2, 2))).toBe(UNDER);
    expect(hex(speedPaint('speed', 2, 0, 2))).not.toBe(OVER);
  });
  it('converts between m/s and the free stream without changing the picture', () => {
    expect(ratioScale(DEFAULT_STEADY, 50)).toEqual({ lo: 0, hi: 2 });
    expect(convertScale(DEFAULT_SCALE, 'ms', 50)).toEqual({ unit: 'ms', lo: 0, hi: 100 });
    // A scale in m/s keeps its limits when the air speed changes. The picture then follows the physics.
    expect(ratioScale(DEFAULT_STEADY, 25)).toEqual({ lo: 0, hi: 4 });
    expect(ticks(0, 100, 5)).toEqual([0, 20, 40, 60, 80, 100]);
  });
});

describe('Plane requests', () => {
  class Fake implements WorkerLike {
    sent: WorkerRequest[] = [];
    onmessage: ((e: MessageEvent<WorkerResponse>) => void) | null = null;
    postMessage(m: WorkerRequest): void { this.sent.push(m); }
    say(r: WorkerResponse): void { this.onmessage?.({ data: r } as MessageEvent<WorkerResponse>); }
  }
  const { r, sol, field } = poses[0];
  const specs = field.levels.map(({ data: _, ...s }) => s);
  const ready = async () => {
    const w = new Fake();
    const c = new SectionClient(w);
    const p = c.solve(r);
    w.say({ type: 'solve', id: w.sent[0].id, key: r.key, solution: sol, coarse: { downforce: 1, perElement: [1, 0, 0] }, ms: 1 });
    await p;
    return { w, c };
  };
  const level = (id: number, index: number): WorkerResponse => ({ type: 'plane', id, key: r.key, index, level: field.levels[index], dividers: field.dividers, done: index === 2, ms: 1 });

  it('arrive coarse to fine, and repeats come from memory', async () => {
    const { w, c } = await ready();
    const seen: [number, boolean][] = [];
    const p = c.plane(r.key, 'a', specs, (f, done) => seen.push([f.levels.length, done]));
    const id = w.sent[1].id;
    for (const i of [0, 1, 2]) w.say(level(id, i));
    await p;
    expect(seen).toEqual([[2, false], [3, true]]);
    await c.plane(r.key, 'a', specs, (_, done) => expect(done).toBe(true));
    expect(w.sent).toHaveLength(2);
  });
  it('stop when the geometry changes, and late answers are dropped', async () => {
    const { w, c } = await ready();
    const seen: number[] = [];
    const p = c.plane(r.key, 'a', specs, (f) => seen.push(f.levels.length)).catch((e) => e);
    const id = w.sent[1].id;
    w.say(level(id, 0));
    c.invalidate();
    expect(w.sent[2]).toMatchObject({ type: 'cancel', id });
    w.say(level(id, 1));
    w.say(level(id, 2));
    expect(await p).toBeInstanceOf(StaleResponse);
    expect(seen).toEqual([]);
    expect(c.cachedPlane('a')).toBeUndefined();
    expect(c.stats.cancelled).toBe(1);
  });
  it('are replaced by a newer request', async () => {
    const { w, c } = await ready();
    const old = c.plane(r.key, 'a', specs, () => expect.unreachable()).catch((e) => e);
    const first = w.sent[1].id;
    const fresh = c.plane(r.key, 'b', specs, () => undefined);
    expect(w.sent[2]).toMatchObject({ type: 'cancel', id: first });
    const id = w.sent[3].id;
    for (const i of [0, 1, 2]) { w.say(level(first, i)); w.say(level(id, i)); }
    expect(await old).toBeInstanceOf(StaleResponse);
    expect((await fresh).levels).toHaveLength(3);
  });

  it('the real worker stops within one slice of work', async () => {
    const out: WorkerResponse[] = [];
    const scope = { postMessage: (m: WorkerResponse) => out.push(m), onmessage: null as ((e: { data: WorkerRequest }) => void) | null };
    vi.stubGlobal('self', scope);
    await import('../src/solver/worker');
    const strip = (l: SectionRequest['elements']) => l.map((e) => ({ id: e.elementId, xz: e.contour }));
    scope.onmessage?.({ data: { type: 'solve', id: 1, key: r.key, contours: strip(r.elements), coarse: strip(r.coarse) } });
    expect(out.map((m) => m.type)).toEqual(['solve']);
    scope.onmessage?.({ data: { type: 'plane', id: 2, key: r.key, levels: specs } });
    await new Promise((q) => setTimeout(q, 40));
    scope.onmessage?.({ data: { type: 'cancel', id: 2, key: r.key } });
    await new Promise((q) => setTimeout(q, 80));
    const before = out.length;
    await new Promise((q) => setTimeout(q, 200));
    expect(out.length).toBe(before);
    expect(out.some((m) => m.type === 'plane' && m.done)).toBe(false);
  });
  afterAll(() => vi.unstubAllGlobals());
});

describe('Stored runs', () => {
  const cut = (() => { const c = cutStation(ev, 0, 'corner', RUN_CUT_POINTS); if (!c.ok) throw new Error(c.reason); return c.elements; })();
  const manifest = (): RunManifest => structuredClone({
    schema: RUN_SCHEMA, id: 'x', title: 'x', scope: 'section-2d-unsteady', created: '',
    geometry: { designName: doc.name, shapeHash: '', cutHash: cutHash(cut), pose: 'corner', poseAngleDeg: poseAngle(doc.assembly.motion, 'corner'), stationY: 0, gapsMm: [10, 10], design: doc },
    plane: { origin: 'design frame', axes: 'XR aft, Z up', units: 'mm', y: 0, levels: [{ x0: 0, z0: 0, step: 1, nx: 7, nz: 5 }, { x0: 0, z0: 0, step: 1, nx: 4, nz: 3 }] },
    velocity: { components: ['vx', 'vz'], dividedBy: 'inlet speed', encoding: 'gzip int16, difference to the left', quantum: 0.001, invalid: -32768 },
    inlet: { speed: 1, direction: '+X', reynolds: 1000, referenceLengthMm: 451, viscosity: 0.001 },
    time: { unit: 'chord lengths of free-stream travel', values: [1, 2], steps: [10, 20], excludedBefore: 0, timeStep: 0.1, computedTo: 2 },
    solver: { name: 'x', version: '1', algorithm: 'x', schemes: 'x', tolerances: 'x' },
    mesh: { cells: 10, wallCellMm: 1, wakeCellMm: 2, cellsAcrossSlots: [7, 7], maxNonOrthogonality: 1, maxSkewness: 1 },
    boundaries: { upstream: 8, downstream: 14, side: 8, inlet: 'x', outlet: 'x', sides: 'x', walls: 'x' },
    diagnostics: { time: [1, 2], continuity: [0, 0], netFlow: [0, 0], courantMax: 0.5, forceTime: [1, 2], downforce: [1, 1], drag: [0, 0], frequency: null, meanDownforce: 1, meanDrag: 0, sensitivity: [], rawCheck: { frames: 0, points: 0, maxError: 0, meanError: 0 } },
    limits: ['A test.'],
    files: { frames: 'frames.bin', bytes: 2, chunks: [[0, 1], [1, 1]], sha256: '' },
  }) as unknown as RunManifest;

  it('are refused when anything needed to place or read them is missing', () => {
    expect(readManifest(manifest()).id).toBe('x');
    const broken: [string, (m: RunManifest) => void][] = [
      ['schema', (m) => { (m as { schema: string }).schema = 'strata-field/2'; }],
      ['folder', (m) => { m.files.frames = '../../secret.bin'; }],
      ['station', (m) => { m.plane.y = 40; }],
      ['times', (m) => { m.time.values = [2, 1]; }],
      ['frames', (m) => { m.files.chunks.pop(); }],
      ['grid', (m) => { m.plane.levels[0].step = 0; }],
      ['Reynolds number', (m) => { (m.inlet as { reynolds?: number }).reynolds = undefined; }],
      ['pose', (m) => { (m.geometry as { pose: string }).pose = 'open'; }],
      ['solver', (m) => { m.solver.version = ''; }],
      ['boundaries', (m) => { (m.boundaries as { outlet?: string }).outlet = undefined; }],
      ['mass balance', (m) => { m.diagnostics.netFlow = []; }],
      ['limits', (m) => { m.limits = []; }],
    ];
    for (const [name, change] of broken) { const m = manifest(); change(m); expect(() => readManifest(m), name).toThrow(/cannot be used/); }
    expect(() => readManifest(null)).toThrow();
  });
  it('belong to one cut only', () => {
    const m = manifest();
    expect(frozenCut(m, ev)).toHaveLength(3);
    expect(sameGeometry(m, ev)).toBe(true);
    const edited = evaluateDocument(setElementParam(doc, 'flap-2', 'incidence', 14, { scope: 'span', keepSlots: true }));
    expect(sameGeometry(m, edited)).toBe(false);
    expect(() => frozenCut(m, edited)).toThrow(/does not evaluate/);
    expect(sameGeometry({ ...m, geometry: { ...m.geometry, pose: 'straight' } }, ev)).toBe(false);
    // A new name or a new save of the same shape still matches.
    expect(sameGeometry(m, evaluateDocument({ ...structuredClone(doc), id: 'other', name: 'Renamed' }))).toBe(true);
  });
  it('survive packing without loss', () => {
    const { levels } = manifest().plane;
    const n = levels.reduce((a, l) => a + l.nx * l.nz, 0) * 2;
    const rnd = random(3);
    const q = Int16Array.from({ length: n }, () => (rnd() < 0.2 ? -32768 : Math.round((rnd() - 0.5) * 60000)));
    expect([...undelta(delta(q.slice(), levels), levels)]).toEqual([...q]);
  });
});
