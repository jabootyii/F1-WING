import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { evaluateDocument } from '../src/geometry/evaluate';
import { installedSeedDocument } from '../src/model/seed';
import { insidePolygon } from '../src/geometry/planar';
import { velocityIn, type VelocityField } from '../src/field/levels';
import { sameGeometry } from '../src/field/manifest';
import { findRun, loadRun, runField, showFrame, type LoadedRun } from '../src/field/run';

/** The files that ship with the application, read the way the browser reads them. */
const get = async (path: string): Promise<Response> => {
  const file = join('public', path);
  return existsSync(file) ? new Response(readFileSync(file), { headers: { 'content-type': file.endsWith('.json') ? 'application/json' : 'application/octet-stream' } }) : new Response('', { status: 404 });
};

describe('Shipped time history', () => {
  let run: LoadedRun;
  let field: VelocityField;
  let raw: { frames: { frame: number; step: number; time: number; cells: [number, number, number, number][] }[] };
  beforeAll(async () => {
    const found = await findRun(get);
    if (!found) throw new Error('No run is installed in public/fields.');
    run = await loadRun(found, get, () => undefined);
    field = runField(run);
    raw = JSON.parse(readFileSync(`tests/fixtures/${run.manifest.id}-raw.json`, 'utf8'));
  });

  it('belongs to RW-01 in the stated position, and its file is the one that was checked', () => {
    const { manifest: m } = run;
    expect(sameGeometry(m, evaluateDocument(installedSeedDocument()))).toBe(true);
    expect(m.geometry.gapsMm.map((g) => Number(g.toFixed(2)))).toEqual(m.geometry.pose === 'corner' ? [10, 10] : [34.15, 10]);
    expect(createHash('sha256').update(readFileSync(`public/fields/${m.id}/${m.files.frames}`)).digest('hex')).toBe(m.files.sha256);
    expect(m.inlet).toMatchObject({ speed: 1, direction: '+X', referenceLengthMm: 451 });
    expect(m.inlet.viscosity * m.inlet.reynolds).toBeCloseTo(1, 12);
    // No physical seconds or road speed anywhere.
    expect(m.time.unit).toContain('chord');
    expect(JSON.stringify(m.time)).not.toMatch(/second|km\/h/);
    expect(Math.min(...m.time.values)).toBeGreaterThanOrEqual(m.time.excludedBefore - 1e-9);
    m.time.values.forEach((t, i) => expect(m.time.steps[i] * m.time.timeStep).toBeCloseTo(t, 6));
  });

  it('shows the raw solver values of several time steps', () => {
    for (const f of raw.frames) {
      expect(run.manifest.time.steps[f.frame]).toBe(f.step);
      showFrame(run, field, f.frame);
      const error: number[] = [];
      for (const [x, z, u, w] of f.cells) {
        const v = velocityIn(field, x, z);
        if (!v) { expect(run.contours.some((c) => insidePolygon(c, x, z))).toBe(true); continue; }
        error.push(Math.hypot(v[0] - u, v[1] - w));
      }
      error.sort((a, b) => a - b);
      const mean = error.reduce((a, b) => a + b, 0) / error.length;
      console.log(`step ${f.step}: ${error.length} raw cells, mean difference ${mean.toFixed(4)}, median ${error[error.length >> 1].toFixed(4)}, max ${error[error.length - 1].toFixed(3)} of inlet speed`);
      expect(error.length).toBeGreaterThan(100);
      expect(error[error.length >> 1]).toBeLessThan(0.01);
      expect(mean).toBeLessThan(0.02);
    }
  });

  it('really changes with time, and only in the snapshots that were stored', () => {
    const at: [number, number] = [780, 850];
    const seen = run.frames.map((_, i) => { showFrame(run, field, i); return velocityIn(field, ...at)?.[1] ?? NaN; });
    const spread = Math.max(...seen) - Math.min(...seen);
    console.log(`vertical speed behind the wing varies by ${spread.toFixed(3)} of the inlet speed over ${seen.length} snapshots`);
    expect(spread).toBeGreaterThan(0.02);
    showFrame(run, field, 0);
    expect(velocityIn(field, ...at)?.[1]).toBe(seen[0]);
  });

  it('conserves mass and stays inside its stability limit', () => {
    const d = run.manifest.diagnostics;
    expect(Math.max(...d.netFlow.map(Math.abs))).toBeLessThan(1e-5);
    expect(d.courantMax).toBeLessThan(1);
    expect(d.sensitivity.map((s) => s.name)).toEqual(['Used here', 'Finer grid', 'Half time step', 'Larger domain', 'Other start']);
    // Grid and time step move the mean downforce by less than one per cent. The wake pattern depends on the start.
    const [used, fine, step] = d.sensitivity;
    for (const q of [fine, step]) expect(Math.abs(q.downforce / used.downforce - 1)).toBeLessThan(0.01);
  });

  it('is refused when its bytes are changed or cut short', async () => {
    const found = await findRun(get);
    const short = async (path: string) => { const r = await get(path); return path.endsWith('.bin') ? new Response((await r.arrayBuffer()).slice(0, 5000)) : r; };
    await expect(loadRun(found!, short, () => undefined)).rejects.toThrow(/incomplete/);
    const changed = async (path: string) => { const r = await get(path); if (!path.endsWith('.bin')) return r; const b = new Uint8Array(await r.arrayBuffer()); b[b.length >> 1] ^= 1; return new Response(b); };
    await expect(loadRun(found!, changed, () => undefined)).rejects.toThrow(/do not match/);
  });
});
