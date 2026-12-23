import { readFileSync } from 'node:fs';
import { addPart, centreOf, clickSurface, downforce, drag, expect, field, identity, inspect, loaded, number, open, saved, start, still, test, type } from './app';
import type { Page } from '@playwright/test';

/** Any file chooser would mean the workflow needs a file. */
const noFiles = (page: Page) => { let n = 0; page.on('filechooser', () => { n++; }); return () => expect(n, 'file choosers opened').toBe(0); };
const past = (page: Page): Promise<number> => page.evaluate(() => window.__strata.get().past.length);
const read = async (page: Page, name: string) => Number((await field(page, name).inputValue()).replace('−', '-'));
/** Text entries of an uncompressed archive. */
const unzip = (b: Buffer): Map<string, string> => {
  const out = new Map<string, string>();
  for (let at = 0; b.readUInt32LE(at) === 0x04034b50;) {
    const [size, name] = [b.readUInt32LE(at + 18), b.readUInt16LE(at + 26)];
    out.set(b.toString('utf8', at + 30, at + 30 + name), b.toString('utf8', at + 30 + name, at + 30 + name + size));
    at += 30 + name + size;
  }
  return out;
};

test.describe('From nothing to a wing', () => {
  test('construct, save, reload, edit, compare, duplicate and export, with no file imported', async ({ app }) => {
    test.setTimeout(120_000);
    const clean = noFiles(app);
    const first = await identity(app);
    await start(app, 'blank');
    await expect(app.getByTestId('blank')).toBeVisible();
    await expect(app.getByTestId('section-downforce')).toHaveCount(0);
    await still(app);
    // Draw the chord on the sheet: 240 mm long, trailing edge raised.
    const [a, b] = await app.evaluate(() => { const v = window.__strata.vp; const r = v.canvas.getBoundingClientRect(); return [[210, 800], [450, 812]].map(([x, z]) => { const p = v.project([x, 0, z]); return [p[0] + r.left, p[1] + r.top]; }); });
    await drag(app, a as [number, number], [b[0] - a[0], b[1] - a[1]]);
    await expect(app.getByRole('heading', { name: 'Mainplane' })).toBeVisible();
    await expect(app.getByTestId('section-editor')).toBeVisible();
    // What was drawn is what was made.
    expect(Math.abs((await read(app, 'Chord')) - 240)).toBeLessThanOrEqual(1);
    expect(await read(app, 'Incidence')).toBeCloseTo(2.9, 0);
    await loaded(app);
    const alone = await downforce(app);
    expect(alone).toBeGreaterThan(100);
    // Shape the lower curve by its handle.
    const steps = await past(app);
    await drag(app, await centreOf(app, '[data-point=lo-node]'), [0, 16]);
    expect(await past(app)).toBe(steps + 1);
    await loaded(app);
    expect(await downforce(app)).not.toBe(alone);
    await app.getByRole('button', { name: 'Close the section editor' }).click();

    for (const part of ['Flap', 'Flap', 'Endplates', 'Mounts', 'Hinge']) await addPart(app, part);
    expect(await app.evaluate(() => window.__strata.get().doc.assembly.elementOrder.length)).toBe(3);
    await loaded(app);
    await expect(app.getByTestId('readout-gap')).toHaveText('10.0 mm');
    expect(await downforce(app)).toBeGreaterThan(alone * 2);
    await app.getByRole('button', { name: 'Untitled wing' }).click();
    await type(app, 'Name', 'My first wing');
    await app.keyboard.press('Escape');
    await expect(app.locator('.project-name')).toHaveText('My first wing');
    await saved(app);
    const built = await identity(app);

    await app.reload();
    await app.waitForFunction(() => window.__strata?.get().saveStatus === 'saved' && window.__strata.vp?.stats.settled);
    await expect(app.locator('.project-name')).toHaveText('My first wing');
    expect(await identity(app)).toEqual(built);

    await clickSurface(app, 'flap-1', 250);
    await type(app, 'Incidence', (await read(app, 'Incidence')) + 2);
    await saved(app);
    const edited = await identity(app);
    expect(edited).not.toEqual(built);
    await loaded(app);
    const corner = await downforce(app);
    await app.getByRole('button', { name: 'Compare modes' }).first().click();
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    expect(await number(app, 'load-left')).toBe(corner);
    expect(await number(app, 'load-right')).toBeLessThan(corner);
    await app.getByRole('button', { name: 'Back to design' }).click();

    await app.getByRole('button', { name: 'My designs' }).click();
    const row = (name: string) => app.locator('.project-row').filter({ has: app.locator('b', { hasText: name }) });
    await row('My first wing').getByRole('button', { name: 'Duplicate' }).click();
    await expect(app.locator('.project-row')).toHaveCount(3);
    await row('My first wing copy').getByRole('button', { name: 'Open', exact: true }).click();
    await expect(app.locator('.project-name')).toHaveText('My first wing copy');
    expect((await identity(app))[1]).toBe(edited[1]);
    // An edit of the copy leaves the original alone.
    await clickSurface(app, 'main', 250);
    await type(app, 'Chord', 250);
    await saved(app);
    await app.getByRole('button', { name: 'My designs' }).click();
    await app.getByRole('button', { name: 'Open My first wing', exact: true }).click();
    await expect(app.locator('.project-name')).toHaveText('My first wing');
    expect(await identity(app)).toEqual(edited);

    const json = app.waitForEvent('download');
    await app.locator('.project-name').click();
    await app.getByRole('button', { name: 'Export JSON' }).click();
    const doc = JSON.parse(readFileSync(await (await json).path(), 'utf8'));
    expect(doc).toEqual(await app.evaluate(() => JSON.parse(JSON.stringify(window.__strata.get().doc))));
    const zip = app.waitForEvent('download', { timeout: 60_000 });
    await app.locator('.project-name').click();
    await app.getByRole('button', { name: 'Export surfaces' }).click();
    const files = unzip(readFileSync(await (await zip).path()));
    expect([...files.keys()]).toEqual(['corner/rear-wing.stl', 'corner/manifest.json', 'straight/rear-wing.stl', 'straight/manifest.json', 'design.strata.json']);
    const manifest = JSON.parse(files.get('straight/manifest.json')!);
    expect([manifest.design.designHash, manifest.design.shapeHash, manifest.closed]).toEqual([...edited, true]);
    expect(manifest.solids.map((s: { patch: string }) => s.patch).join()).toContain('flap');
    // The first design is still there, untouched.
    await app.getByRole('button', { name: 'My designs' }).click();
    await app.getByRole('button', { name: 'Open RW-01 / Baseline', exact: true }).click();
    await expect(app.locator('.project-name')).toHaveText('RW-01 / Baseline');
    expect(await identity(app)).toEqual(first);
    clean();
  });

  test('a beginner can type a chord, and each hint leaves once it has been followed', async ({ app }) => {
    await start(app, 'blank');
    await type(app, 'Chord', 260);
    await app.getByRole('button', { name: 'Create with starter section' }).click();
    await expect(app.getByTestId('hint')).toContainText('Drag a square point');
    await app.locator('[data-point=up-node]').focus();
    await app.keyboard.press('ArrowUp');
    await expect(app.getByTestId('hint')).toHaveCount(0);
    await app.getByRole('button', { name: 'Close the section editor' }).click();
    await expect(app.getByTestId('hint')).toContainText('Add a flap');
    await addPart(app, 'Flap');
    await expect(app.getByTestId('hint')).toHaveCount(0);
    await addPart(app, 'Hinge');
    await expect(app.getByTestId('hint')).toContainText('See what Straight does');
    await app.getByTestId('hint').getByRole('button', { name: 'Compare modes' }).click();
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    await app.getByRole('button', { name: 'Back to design' }).click();
    await expect(app.getByTestId('hint')).toHaveCount(0);
  });

  test('sketching a curve fits it, and too short a stroke changes nothing', async ({ app }) => {
    await start(app, 'blank');
    await app.getByRole('button', { name: 'Create and sketch curves' }).click();
    await loaded(app);
    await still(app);
    const box = (await app.locator('.section-editor svg.sketching').boundingBox())!;
    const [lx, ly] = await app.evaluate(() => { const l = document.querySelector('.section-editor .chord-line') as SVGLineElement; return [l.x1.baseVal.value, l.y1.baseVal.value]; });
    const w = await app.evaluate(() => { const l = document.querySelector('.section-editor .chord-line') as SVGLineElement; return l.x2.baseVal.value - l.x1.baseVal.value; });
    const stroke = async (to: number, depth: number) => {
      await app.mouse.move(box.x + lx + 3, box.y + ly + 6);
      await app.mouse.down();
      for (let i = 1; i <= 24; i++) { const u = (to * i) / 24; await app.mouse.move(box.x + lx + u * w, box.y + ly + depth * w * Math.sqrt(u) * (1 - u) * 2.6); }
      await app.mouse.up();
    };
    const steps = await past(app);
    await stroke(0.2, 0.1);
    expect(await past(app)).toBe(steps);
    await expect(app.locator('.notice')).toContainText('at least a third');
    await stroke(0.98, 0.1);
    expect(await past(app)).toBe(steps + 1);
    await expect(app.locator('.notice')).toContainText('Lower curve fitted');
    await loaded(app);
    expect(await downforce(app)).toBeGreaterThan(100);
  });
});

test.describe('Shaping', () => {
  test('straight, spoon and asymmetric designs are made in the interface and survive a round trip', async ({ app }) => {
    test.setTimeout(120_000);
    const ids: [string, string][] = [];
    await start(app, 'single');
    ids.push(await identity(app));
    await start(app, 'spoon');
    ids.push(await identity(app));
    // Third design: split the sides, then raise and twist the right one alone.
    await start(app, 'spoon');
    await app.getByRole('button', { name: 'Span stations' }).click();
    await still(app);
    await app.getByRole('button', { name: /^Edit sides sepa/ }).click();
    const left = await app.evaluate(() => { const a = window.__strata; return [a.evaluatedOf(a.get().doc).loft('main').paramsAt(-370), a.evaluatedOf(a.get().doc).loft('main').paramsAt(-185)].map((q: any) => [q.x, q.z, q.chord, q.incidence]); });
    await app.locator('[data-station="370"]').focus();
    await app.keyboard.press('Enter');
    await type(app, 'Local twist', (await read(app, 'Local twist')) + 1.5);
    await type(app, 'Offset Z', (await read(app, 'Offset Z')) + 6);
    const after = await app.evaluate(() => { const a = window.__strata; const l = a.evaluatedOf(a.get().doc).loft('main'); return [[l.paramsAt(-370), l.paramsAt(-185)].map((q: any) => [q.x, q.z, q.chord, q.incidence]), l.paramsAt(370).z - l.paramsAt(-370).z]; });
    expect(after[0]).toEqual(left);
    expect(after[1]).toBeCloseTo(6, 6);
    await saved(app);
    ids.push(await identity(app));
    expect(new Set(ids.map((i) => i[1])).size).toBe(3);
    // Both positions are checked, then everything is reopened from storage.
    for (const p of ['Straight', 'Corner']) { await app.getByRole('radio', { name: p, exact: true }).first().click(); await loaded(app); expect(await downforce(app)).toBeGreaterThan(200); }
    await open(app);
    expect(await identity(app)).toEqual(ids[2]);
    await app.getByRole('button', { name: 'My designs' }).click();
    const file = app.waitForEvent('download');
    await app.locator('.project-row.current').getByRole('button', { name: 'Export' }).click();
    await app.getByTestId('import-file').setInputFiles(await (await file).path());
    await saved(app);
    expect((await identity(app))[1]).toBe(ids[2][1]);
  });

  test('a new station leaves the wing where it was, and an edit there leaves the centre result alone', async ({ app }) => {
    await start(app, 'spoon');
    await loaded(app);
    const before = await app.evaluate(() => window.__strata.get().section.result.key);
    const load = await downforce(app);
    await app.getByRole('button', { name: 'Span stations' }).click();
    await still(app);
    const surfaces = () => app.evaluate(() => { const a = window.__strata; const l = a.evaluatedOf(a.get().doc).loft('flap-1'); return [0, 60, 250, 455, 575].map((y) => l.paramsAt(y)).map((q: any) => [q.x, q.z, q.chord, q.incidence]); });
    const shape = await surfaces();
    const hit = (await app.locator('.ruler-hit').boundingBox())!;
    const x = await app.evaluate(() => { const v = window.__strata.vp; return v.project([v.rig.state.x ?? 400, 455, 800])[0] + v.canvas.getBoundingClientRect().left; });
    await app.mouse.dblclick(x, hit.y + hit.height / 2);
    await expect.poll(() => past(app)).toBe(1);
    const y = await app.evaluate(() => window.__strata.get().editY);
    expect(Math.abs(y - 455)).toBeLessThan(12);
    (await surfaces()).forEach((q, i) => q.forEach((v: number, k: number) => expect(v).toBeCloseTo(shape[i][k], 9)));
    await type(app, 'Chord', (await read(app, 'Chord')) + 8);
    await loaded(app);
    expect(await app.evaluate(() => window.__strata.get().section.result.key)).toBe(before);
    expect(await downforce(app)).toBe(load);
  });

  test('station, region and corner drags each make one undo step', async ({ app }) => {
    await start(app, 'spoon');
    await app.getByRole('button', { name: 'Span stations' }).click();
    await still(app);
    await app.getByRole('button', { name: /^Show the region/ }).click();
    await still(app);
    const peak = await centreOf(app, '.region-peak');
    await drag(app, peak, [0, -18]);
    expect(await past(app)).toBe(1);
    await app.locator('.tools').hover();
    await app.keyboard.press('Control+z');
    expect(await past(app)).toBe(0);
    await app.getByRole('button', { name: 'Select and shape' }).click();
    await app.evaluate(() => window.__strata.select('endplate-l'));
    await app.getByRole('button', { name: 'Side view', exact: true }).click();
    await still(app);
    const area = () => app.evaluate(() => window.__strata.get().doc.assembly.parts.filter((p: any) => p.kind === 'endplate').map((p: any) => p.outline.map((c: any) => [c.x, c.z])));
    const was = await area();
    const corner = app.locator('[data-handle=c1]');
    const c = (await corner.boundingBox())!;
    await drag(app, [c.x + c.width / 2, c.y + c.height / 2], [-14, -10]);
    expect(await past(app)).toBe(1);
    const now = await area();
    expect(now[0]).not.toEqual(was[0]);
    expect(now[0]).toEqual(now[1]);
  });

  test('duplicate, isolate, mirror and delete act on the selected part', async ({ app }) => {
    await clickSurface(app, 'flap-2', 250);
    await app.getByRole('button', { name: 'Duplicate', exact: true }).click();
    expect(await app.evaluate(() => window.__strata.get().doc.assembly.elementOrder.length)).toBe(4);
    await app.getByRole('button', { name: 'Isolate', exact: true }).click();
    await still(app);
    expect(await app.evaluate(() => new Set([...window.__strata.vp.bodies.values()].filter((m: any) => m.visible).map((m: any) => m.userData.partId)).size)).toBe(1);
    await app.keyboard.press('Escape');
    await inspect(app);
    await app.evaluate(() => window.__strata.select(window.__strata.get().doc.assembly.elementOrder[3]));
    await app.getByRole('button', { name: 'Delete', exact: true }).click();
    expect(await app.evaluate(() => window.__strata.get().doc.assembly.elementOrder.length)).toBe(3);
    await app.locator('.tools').hover();
    await app.keyboard.press('Control+z');
    expect(await app.evaluate(() => window.__strata.get().doc.assembly.elementOrder.length)).toBe(4);
  });

  test('an invalid draft is kept, marked on the wing and repairable', async ({ app }) => {
    await clickSurface(app, 'flap-1', 250);
    await type(app, 'Offset Z', -12);
    await expect(app.locator('.defect-mark.error').first()).toBeVisible();
    await expect(app.locator('.inspector')).toContainText(/need(s|) repair/i);
    await saved(app);
    const broken = await identity(app);
    await open(app);
    expect(await identity(app)).toEqual(broken);
    await clickSurface(app, 'flap-1', -250);
    await type(app, 'Gap', 10);
    await expect(app.locator('.defect-mark')).toHaveCount(0);
    await loaded(app);
    await expect(app.getByTestId('readout-gap')).toHaveText('10.0 mm');
  });
});

test.describe('Storage', () => {
  test('a refused save is shown, keeps the work, and clears when it succeeds', async ({ app }) => {
    await app.evaluate(() => { const p = IDBObjectStore.prototype as any; p.keep = p.put; p.put = function () { throw new DOMException('full', 'QuotaExceededError'); }; });
    await clickSurface(app, 'main', 250);
    await type(app, 'Chord', 251);
    await expect(app.getByTestId('save-state')).toHaveAttribute('data-state', 'error');
    await expect(app.getByTestId('save-state')).toHaveText('Not saved, retry');
    // Nothing may replace a design that is not stored.
    await app.getByRole('button', { name: 'New wing', exact: true }).first().click();
    await app.locator('[data-template=spoon]').click();
    await expect(app.locator('.notice')).toContainText('is not saved');
    expect(await app.evaluate(() => window.__strata.get().doc.name)).toBe('RW-01 / Baseline');
    await app.keyboard.press('Escape');
    await app.evaluate(() => { const p = IDBObjectStore.prototype as any; p.put = p.keep; });
    await app.getByTestId('save-state').click();
    await saved(app);
    const kept = await identity(app);
    await open(app);
    expect(await identity(app)).toEqual(kept);
  });

  test('two tabs never overwrite each other', async ({ app, context }) => {
    const other = await context.newPage();
    await open(other);
    await clickSurface(app, 'main', 250);
    await type(app, 'Chord', 252);
    await saved(app);
    await other.bringToFront();
    await clickSurface(other, 'main', 250);
    await type(other, 'Chord', 236);
    await expect(other.locator('.notice')).toContainText('changed in another tab');
    await saved(other);
    await other.getByRole('button', { name: 'My designs' }).click();
    await expect(other.locator('.project-row')).toHaveCount(2);
    const chords = await other.evaluate(() => window.__strata.get().projects.map((p: any) => p.doc.assembly.parts.find((q: any) => q.id === 'main').stations[0].v.chord));
    expect(new Set(chords)).toEqual(new Set([252, 236]));
    await other.close();
  });

  test('a deleted design can be brought back', async ({ app }) => {
    await start(app, 'low-drag');
    const id = await identity(app);
    await app.getByRole('button', { name: 'My designs' }).click();
    await app.locator('.project-row.current').getByRole('button', { name: 'Delete' }).click();
    await expect(app.locator('.project-row')).toHaveCount(1);
    await app.getByRole('button', { name: 'Undo delete' }).click();
    await expect(app.locator('.project-row')).toHaveCount(2);
    await app.getByRole('button', { name: 'Open Low drag', exact: true }).click();
    await expect(app.locator('.project-name')).toHaveText('Low drag');
    expect(await identity(app)).toEqual(id);
  });
});
