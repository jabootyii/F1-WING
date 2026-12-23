import { centreOf, clickSurface, expect, field, inspect, open, saved, still, test, type } from './app';

test.describe('Design', () => {
  test('opens on the wing, unobstructed and filling 75–82% of the clear width', async ({ app }) => {
    await expect(app.getByRole('dialog')).toHaveCount(0);
    await expect(app.locator('.inspector')).toHaveCount(0);
    const fill = await app.evaluate(() => {
      const { vp } = window.__strata;
      const xs: number[] = [];
      for (const m of vp.bodies.values()) {
        const p = m.geometry.getAttribute('position');
        for (let i = 0; i < p.count; i += 7) xs.push(vp.project([p.getX(i), p.getY(i), p.getZ(i)])[0]);
      }
      return (Math.max(...xs) - Math.min(...xs)) / vp.rig.clear[0];
    });
    test.info().annotations.push({ type: 'hero fill', description: fill.toFixed(3) });
    console.log('hero fill', fill.toFixed(3));
    expect(fill).toBeGreaterThan(0.75);
    expect(fill).toBeLessThan(0.82);
  });

  test('stops drawing when nothing changes', async ({ app }) => {
    const n = () => app.evaluate(() => window.__strata.vp.stats.frames);
    await still(app);
    const a = await n();
    await app.waitForTimeout(1500);
    expect(await n()).toBe(a);
  });

  test('a click on the mainplane shows its handles only', async ({ app }) => {
    await expect(app.locator('[data-handle]')).toHaveCount(0);
    await clickSurface(app, 'main', 250);
    await expect(app.getByRole('heading', { name: 'Mainplane' })).toBeVisible();
    await expect(app.locator('[data-handle]')).toHaveCount(5);
    await clickSurface(app, 'flap-2', 250);
    await expect(app.getByRole('heading', { name: 'Flap 2' })).toBeVisible();
    await expect(app.locator('[data-handle=dip]')).toHaveCount(0);
  });

  test('dragging the centre dip follows the pointer, keeps the tips and makes one undo step', async ({ app }) => {
    await clickSurface(app, 'main', 250);
    await still(app);
    const rise = () => app.evaluate(() => {
      const a = window.__strata; const s = a.get(); const ev = a.evaluatedOf(s.draft ?? s.doc);
      return ['main', 'flap-1', 'flap-2'].map((id) => [0, 287.5, 575].map((y) => ev.loft(id).paramsAt(y).z));
    });
    const before = await rise();
    const camera = await app.evaluate(() => window.__strata.vp.rig.state.yaw);
    const [x, y] = await centreOf(app, '[data-handle=dip]');
    await app.mouse.move(x, y);
    await app.mouse.down();
    for (let i = 1; i <= 12; i++) await app.mouse.move(x + 1, y + i);
    await expect(app.locator('.dimension')).toHaveCount(1);
    await expect(app.locator('.ghost-line')).toHaveCount(3);
    await expect(app.locator('.handle.active .tag')).toContainText('mm');
    const [hx, hy] = await centreOf(app, '[data-handle=dip]');
    expect(Math.hypot(hx - x, hy - (y + 12))).toBeLessThan(2);
    const during = await rise();
    const drop = before.map((e, i) => e.map((z, k) => z - during[i][k]));
    expect(drop[0][0]).toBeGreaterThan(5);
    for (const d of drop) { expect(d[0]).toBeCloseTo(drop[0][0], 6); expect(d[1]).toBeCloseTo(drop[0][0] / 2, 6); expect(d[2]).toBeCloseTo(0, 9); }
    expect(await app.evaluate(() => window.__strata.get().past.length)).toBe(0);
    await app.mouse.up();
    expect(await app.evaluate(() => [window.__strata.get().past.length, window.__strata.vp.rig.state.yaw])).toEqual([1, camera]);
    await app.keyboard.press('Control+z');
    expect(await rise()).toEqual(before);
    await app.keyboard.press('Control+Shift+z');
    expect(await rise()).toEqual(during);
  });

  test('Escape reverts a drag and leaves no history', async ({ app }) => {
    await clickSurface(app, 'flap-1', 200);
    await still(app);
    const hash = () => app.evaluate(() => { const a = window.__strata; return a.evaluatedOf(a.get().draft ?? a.get().doc).shapeHash(); });
    const before = await hash();
    const [x, y] = await centreOf(app, '[data-handle=chord]');
    await app.mouse.move(x, y);
    await app.mouse.down();
    await app.mouse.move(x + 20, y + 12, { steps: 4 });
    expect(await hash()).not.toBe(before);
    await app.keyboard.press('Escape');
    await app.mouse.up();
    expect(await hash()).toBe(before);
    expect(await app.evaluate(() => [window.__strata.get().past.length, window.__strata.get().draft])).toEqual([0, null]);
  });

  test('every handle edits its parameter, and Shift is ten times finer', async ({ app }) => {
    await clickSurface(app, 'flap-2', 200);
    await app.keyboard.press('2');
    await still(app);
    for (const [h, label] of [['chord', 'Chord'], ['incidence', 'Incidence'], ['camber', 'Camber'], ['move', 'Offset Z']] as const) {
      const was = Number(await field(app, label).inputValue());
      const [x, y] = await centreOf(app, `[data-handle=${h}]`);
      await app.mouse.move(x, y);
      await app.mouse.down();
      await app.mouse.move(x + 16, y - 16, { steps: 4 });
      await app.mouse.up();
      const coarse = Math.abs(Number(await field(app, label).inputValue()) - was);
      expect(coarse, h).toBeGreaterThan(0);
      await app.keyboard.press('Control+z');
      await app.keyboard.down('Shift');
      await app.mouse.move(x, y);
      await app.mouse.down();
      await app.mouse.move(x + 16, y - 16, { steps: 4 });
      await app.mouse.up();
      await app.keyboard.up('Shift');
      const fine = Math.abs(Number(await field(app, label).inputValue()) - was);
      expect(fine, `${h} fine`).toBeLessThan(coarse * 0.3);
      await app.evaluate(() => { while (window.__strata.get().past.length) { const s = window.__strata.get(); window.__strata.set({ doc: s.past[0], past: [], future: [] }); } });
    }
  });

  test('handles work from the keyboard, and shortcuts stay quiet while typing', async ({ app }) => {
    await clickSurface(app, 'main', 250);
    await app.locator('[data-handle=dip]').focus();
    for (let i = 0; i < 5; i++) await app.keyboard.press('ArrowUp');
    await expect(field(app, 'Centre dip')).toHaveValue('5.0');
    const v = await app.evaluate(() => window.__strata.get().view);
    await field(app, 'Chord').fill('1');
    await app.keyboard.press('3');
    expect(await app.evaluate(() => window.__strata.get().view)).toBe(v);
    await app.keyboard.press('Escape');
    await expect(field(app, 'Chord')).toHaveValue('248.0');
  });

  test('numeric edits, reload and versions keep the design', async ({ app }) => {
    await clickSurface(app, 'main', 250);
    await type(app, 'Centre dip', 5);
    await clickSurface(app, 'flap-2', 250);
    await type(app, 'Incidence', 16.5);
    await saved(app);
    const id = () => app.evaluate(() => { const a = window.__strata; const e = a.evaluatedOf(a.get().doc); return [e.designHash, e.shapeHash()]; });
    const before = await id();
    await app.keyboard.press('Control+s');
    await expect(app.locator('.notice')).toContainText('Version saved');
    await clickSurface(app, 'flap-2', 250);
    await type(app, 'Incidence', 9);
    await saved(app);
    const later = await id();
    await open(app);
    expect(await id()).toEqual(later);
    await app.getByRole('button', { name: 'My designs' }).click();
    await expect(app.locator('.designs .versions').first().locator('li')).toHaveCount(1);
    await app.locator('.versions .version-open').first().click();
    await expect.poll(id).toEqual(before);
  });

  test('Corner and Straight run on a clock of at most 400 ms and return exactly', async ({ app }) => {
    await clickSurface(app, 'flap-2', 250);
    await expect(app.getByTestId('readout-gap')).toHaveText('10.0 mm');
    const travel = await app.evaluate(() => new Promise<{ between: number[]; angles: number[]; end: number }>((done) => {
      const { vp, set, get } = window.__strata;
      const target = get().doc.assembly.motion.straightAngle;
      const move = vp.setAngle.bind(vp);
      const between: number[] = [];
      const angles: number[] = [];
      const t0 = performance.now();
      vp.setAngle = (a: number) => {
        move(a);
        const t = performance.now() - t0;
        if (a === target) { delete vp.setAngle; done({ between, angles, end: t }); } else { between.push(t); angles.push(a); }
      };
      set({ pose: 'straight' });
    }));
    console.log('Corner to Straight', travel.end.toFixed(0), 'ms on screen');
    expect(await app.evaluate(() => window.__strata.get().doc.assembly.motion.durationMs)).toBeLessThanOrEqual(400);
    // The movement follows the clock, not the frame count: no position short of the end is drawn after 400 ms, however slow the frames are.
    expect(Math.max(0, ...travel.between)).toBeLessThan(400);
    expect([...travel.angles].sort((a, b) => b - a)).toEqual(travel.angles);
    await expect(app.getByTestId('readout-gap')).toHaveText('34.2 mm');
    // The slot between the two moving flaps is the same in both positions.
    await expect(field(app, 'Gap')).toHaveValue('10.00');
    await app.getByRole('radio', { name: 'Corner', exact: true }).click();
    await still(app);
    expect(await app.evaluate(() => [window.__strata.vp.poseAngle, ...window.__strata.vp.moving.matrix.elements])).toEqual([0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    await expect(app.getByTestId('readout-gap')).toHaveText('10.0 mm');
  });

  test('orbit, fit, views and isolate', async ({ app }) => {
    const state = () => app.evaluate(() => ({ ...window.__strata.vp.rig.state }));
    const a = await state();
    await app.mouse.move(1000, 700);
    await app.mouse.down();
    await app.mouse.move(1080, 720, { steps: 4 });
    await app.mouse.up();
    await still(app);
    expect((await state()).yaw).not.toBeCloseTo(a.yaw, 0);
    await app.keyboard.press('3');
    await still(app);
    expect(await state()).toMatchObject({ yaw: 0, pitch: 0 });
    await app.keyboard.press('4');
    await still(app);
    expect((await state()).yaw).toBeCloseTo(a.yaw, 6);
    await clickSurface(app, 'flap-1', 250, 0.4, true);
    await still(app);
    const visible = () => app.evaluate(() => [...window.__strata.vp.bodies.values()].filter((m: any) => m.visible).map((m: any) => m.userData.partId));
    expect(new Set(await visible())).toEqual(new Set(['flap-1']));
    await app.keyboard.press('Escape');
    expect(new Set(await visible()).size).toBeGreaterThan(5);
  });

  test('rejects a broken file and keeps the current design; a good file arrives as a new design', async ({ app }) => {
    const hash = () => app.evaluate(() => window.__strata.evaluatedOf(window.__strata.get().doc).designHash);
    const before = await hash();
    await app.getByRole('button', { name: 'My designs' }).click();
    await app.getByTestId('import-file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":"strata.design.v1","assembly":{}}') });
    await expect(app.locator('.notice')).toContainText('Not opened');
    expect(await hash()).toBe(before);
    const download = app.waitForEvent('download');
    await app.locator('.project-row').getByRole('button', { name: 'Export' }).click();
    const file = await (await download).path();
    await app.getByTestId('import-file').setInputFiles(file);
    await saved(app);
    expect(await hash()).toBe(before);
    await app.getByRole('button', { name: 'My designs' }).click();
    await expect(app.locator('.project-row')).toHaveCount(2);
  });

  test('Guide reports an envelope breach without blocking the edit', async ({ app }) => {
    await inspect(app);
    await app.getByRole('button', { name: '2026 Guide' }).click();
    await expect(app.locator('.check.pass')).toHaveCount(4);
    await expect(app.locator('.check.unchecked')).toHaveCount(2);
    await type(app, 'Centre dip', 30);
    await expect(app.locator('.check.violation').first()).toContainText('outside the underside');
    await expect(field(app, 'Centre dip')).toHaveValue('30.0');
  });

  for (const [w, h] of [[1440, 900], [1280, 800], [1024, 700]] as const)
    test(`layout holds at ${w}×${h}`, async ({ app }) => {
      await app.setViewportSize({ width: w, height: h });
      await clickSurface(app, 'main', 250);
      await still(app);
      const r = await app.evaluate(() => ({
        overflow: [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight],
        clipped: [...document.querySelectorAll('.rail button, .inspector h2, .inspector .field, .strip span')].filter((e) => {
          const b = e.getBoundingClientRect();
          return b.width > 0 && (b.left < -0.5 || b.right > innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' && !e.matches('.project-name'));
        }).map((e) => e.textContent),
      }));
      expect(r).toEqual({ overflow: [0, 0], clipped: [] });
      await expect(app.getByRole('button', { name: 'Compare modes' }).first()).toBeInViewport({ ratio: 1 });
      for (const handle of await app.locator('[data-handle]').all()) expect((await handle.boundingBox())!.x).toBeLessThan(w - 264);
    });
});

test('respects reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  expect(await page.evaluate(() => { const s = window.__strata; s.set({ pose: 'straight' }); return s.vp.poseAngle === s.get().doc.assembly.motion.straightAngle; })).toBe(true);
});
