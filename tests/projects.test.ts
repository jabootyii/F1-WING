import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startFrom } from '../src/model/templates';
import { setElementParam } from '../src/model/commands';
import { serialiseDesign } from '../src/model/schema';

const old = JSON.parse(readFileSync(new URL('./fixtures/stage01-design.json', import.meta.url), 'utf8')).design;
/** Each test gets an empty browser profile. */
let P: typeof import('../src/persistence/projects');
let db: typeof import('../src/persistence/db').db;
beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  vi.resetModules();
  P = await import('../src/persistence/projects');
  ({ db } = await import('../src/persistence/db'));
});
const wing = () => startFrom('spoon');

describe('Named projects', () => {
  it('a new profile starts with the RW-01 template and remembers what was open', async () => {
    const a = await P.openLast(() => startFrom('rw-01'));
    expect(a.project.name).toBe('RW-01 / Baseline');
    const b = await P.createProject(wing(), 'spoon');
    await P.setCurrent(b.id);
    expect((await P.openLast(() => startFrom('rw-01'))).project.id).toBe(b.id);
    expect((await P.listProjects()).length).toBe(2);
  });
  it('saves the exact document and refuses to overwrite a newer copy from another tab', async () => {
    const p = await P.createProject(wing(), 'spoon');
    const next = setElementParam(p.doc!, 'flap-1', 'chord', 120, { scope: 'span', keepSlots: true });
    expect(await P.saveProject(p.id, p.rev, next, { stationY: 40 })).toMatchObject({ state: 'saved', rev: 2 });
    expect(serialiseDesign((await P.loadProject(p.id))!.doc!)).toBe(serialiseDesign(next));
    expect(await P.saveProject(p.id, p.rev, wing(), {})).toEqual({ state: 'conflict' });
    expect(serialiseDesign((await P.loadProject(p.id))!.doc!)).toBe(serialiseDesign(next));
    expect(await P.saveProject('gone', 1, wing(), {})).toEqual({ state: 'missing' });
  });
  it('two saves that race write once', async () => {
    const p = await P.createProject(wing(), 'spoon');
    const r = await Promise.all([1, 2, 3].map(() => P.saveProject(p.id, 1, wing(), {})));
    expect(r.filter((q) => q.state === 'saved').length).toBe(1);
  });
  it('keeps manual versions and the newest recovery points', async () => {
    const p = await P.createProject(wing(), 'spoon');
    await P.addVersion(p.id, 'manual', 'Before', wing(), 1);
    for (let i = 0; i < P.AUTO_KEEP + 6; i++) await P.addVersion(p.id, 'auto', 'Recovery', wing(), 10 + i);
    const v = await P.listVersions(p.id, false);
    expect(v.filter((q) => q.kind === 'auto').length).toBe(P.AUTO_KEEP);
    expect(v.filter((q) => q.kind === 'manual').map((q) => q.name)).toEqual(['Before']);
    expect(Math.min(...v.filter((q) => q.kind === 'auto').map((q) => q.savedAt))).toBe(16);
  });
  it('turns a Stage 01 working copy into a project and leaves its record and versions in place', async () => {
    await db.put('kv', 'current', { doc: old, session: { stationY: 120, pose: 'straight', savedAt: 5 } });
    await db.put('versions', 'v1', { id: 'v1', name: 'Mine', savedAt: 3, designHash: 'x', doc: old });
    const o = await P.openLast(() => startFrom('rw-01'));
    expect(o.project.name).toBe(old.name);
    expect(o.project.session).toMatchObject({ stationY: 120, pose: 'straight' });
    expect(o.note).toMatch(/My designs/);
    expect((await P.listVersions(o.project.id, o.legacyOwner)).map((v) => v.name)).toEqual(['Mine']);
    expect((await db.get<{ doc: unknown }>('kv', 'current'))!.doc).toEqual(old);
    // The second start must not import it again.
    expect((await P.openLast(() => startFrom('rw-01'))).project.id).toBe(o.project.id);
    expect((await P.listProjects()).length).toBe(1);
  });
  it('opens the newest recovery point when a project is damaged, and keeps the damaged record', async () => {
    const p = await P.createProject(wing(), 'spoon');
    await P.setCurrent(p.id);
    await P.addVersion(p.id, 'auto', 'Recovery', wing(), 9);
    await db.put('projects', p.id, { ...(await db.get<object>('projects', p.id)), doc: { schema: 'strata.design.v2', broken: true } });
    const o = await P.openLast(() => startFrom('rw-01'));
    expect(o.project.name).toMatch(/recovered/);
    expect(o.note).toMatch(/could not be read/);
    const list = await P.listProjects();
    expect(list.find((q) => q.id === p.id)).toMatchObject({ doc: null });
    expect(list.find((q) => q.id === p.id)!.problem).toBeTruthy();
  });
  it('a deleted project can be put back', async () => {
    const p = await P.createProject(wing(), 'spoon');
    const r = (await P.removeProject(p.id))!;
    expect(await P.loadProject(p.id)).toBeNull();
    await P.restoreProject(r);
    expect((await P.loadProject(p.id))!.doc).toEqual(p.doc);
  });
});
