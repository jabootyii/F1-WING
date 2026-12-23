import { centreOf, downforce, expect, field, open, section, solved, still, test, type } from './app';

const edit = async (app: Parameters<typeof section>[0], name: string, key: string, value: number) => {
  await app.locator('.part-list').getByRole('button', { name }).click();
  await type(app, key, value);
};
const loads = (app: Parameters<typeof section>[0]) => app.evaluate(() => {
  const s = window.__strata.get(); const r = s.section.result;
  const q = 0.5 * s.rho * (s.speedKmh / 3.6) ** 2;
  return { key: r.key as string, cp: Array.from(r.solution.cp as Float64Array), offsets: Array.from(r.solution.offsets as number[]), total: r.unit.reduce((a: number, u: any) => a + u.downforce * q, 0) as number, each: r.unit.map((u: any) => u.downforce * q) as number[] };
});

test.describe('Section', () => {
  test('solves the actual section, and the number shown is the number solved', async ({ app }) => {
    // Design solves on its own, and Section shows the same result.
    await expect(app.getByTestId('solve-state')).toHaveAttribute('data-status', 'ready');
    const inDesign = await downforce(app);
    await section(app);
    expect(await downforce(app)).toBe(inDesign);
    const l = await loads(app);
    expect(await downforce(app)).toBeCloseTo(l.total, 1);
    expect(l.total).toBeGreaterThan(850);
    expect(l.total).toBeLessThan(900);
    await expect(app.getByText('Inviscid 2D flow through this one cut')).toBeVisible();
    await expect(app.getByText('SECTION DOWNFORCE')).toBeVisible();
    await expect(app.getByTestId('load-main').locator('.num')).toHaveText(`+${l.each[0].toFixed(1)}`);
  });

  test('a flap 2 edit changes flap 1 and the mainplane, and undo restores the result exactly', async ({ app }) => {
    await section(app);
    const a = await loads(app);
    await edit(app, 'Flap 2', 'Incidence', 18);
    await app.waitForFunction((k) => { const r = window.__strata.get().section.result; return !!r && r.key !== k; }, a.key);
    await solved(app);
    const b = await loads(app);
    for (const e of [0, 1]) {
      const change = Math.max(...a.cp.slice(a.offsets[e], a.offsets[e + 1]).map((v, i) => Math.abs(v - b.cp[a.offsets[e] + i])));
      console.log(`element ${e}: max |ΔCp| ${change.toFixed(3)}, ${a.each[e].toFixed(1)} → ${b.each[e].toFixed(1)} N/m`);
      expect(change).toBeGreaterThan(0.1);
      expect(Math.abs(b.each[e] - a.each[e])).toBeGreaterThan(5);
    }
    await field(app, 'Incidence').blur();
    await app.keyboard.press('Control+z');
    await app.waitForFunction((k) => window.__strata.get().section.result?.key === k, a.key);
    await solved(app);
    expect(await loads(app)).toEqual(a);
    expect(await app.evaluate(() => window.__strata.client.stats.cacheHits)).toBeGreaterThan(0);
  });

  test('during a drag the old flow is withdrawn, then the released shape is solved', async ({ app }) => {
    await section(app);
    const first = await loads(app);
    await app.locator('.part-list').getByRole('button', { name: 'Flap 1' }).click();
    const [x, y] = await centreOf(app, '[data-handle=incidence]');
    await app.mouse.move(x, y);
    await app.mouse.down();
    await app.mouse.move(x, y - 12, { steps: 4 });
    await expect(app.getByTestId('section-downforce')).toHaveCount(0);
    await expect(app.getByTestId('section-result')).toHaveCount(0);
    expect(await app.evaluate(() => [window.__strata.get().section.field, window.__strata.get().section.lines])).toEqual([null, null]);
    await expect(app.getByTestId('readout-waiting')).toHaveText('Solves on release');
    await app.mouse.up();
    await solved(app);
    expect((await loads(app)).key).not.toBe(first.key);
  });

  test('the probe reads the solved pressure', async ({ app }) => {
    await section(app);
    const plot = (await app.locator('.cp-plot').boundingBox())!;
    const x = await app.evaluate(() => window.__strata.vp.project([300, 0, 790])[0]);
    await app.mouse.move(plot.x + x - 44, plot.y + 60);
    await app.mouse.move(plot.x + x - 44, plot.y + plot.height * 0.6);
    await expect(app.locator('.probe-tip')).toBeVisible();
    const want = await app.evaluate(() => { const s = window.__strata.get(); return s.section.result.solution.cp[s.probe]; });
    await expect(app.locator('.probe-tip strong')).toHaveText(`Cp ${want < 0 ? '−' : ''}${Math.abs(want).toFixed(3)}`);
    await expect(app.locator('.probe-tip')).toContainText('Mainplane');
  });

  test('pins A and B, compares them, and keeps both after reload', async ({ app }) => {
    await section(app);
    await app.getByRole('button', { name: 'Pin as A' }).click();
    const a = await downforce(app);
    await edit(app, 'Flap 2', 'Incidence', 17);
    await app.waitForFunction((v) => Math.abs(window.__strata.get().section.result.unit.reduce((q: number, u: any) => q + u.downforce, 0) * 1531.25 - v) > 1, a);
    await solved(app);
    const b = await downforce(app);
    await app.getByRole('button', { name: 'Pin as B' }).click();
    await app.getByRole('button', { name: 'Compare A and B' }).click();
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    const delta = Number((await app.getByTestId('compare-delta').textContent())!.replace('−', '-'));
    expect(Math.abs(delta - (b - a))).toBeLessThan(0.11);
    await expect(app.locator('.inspector')).toContainText('Flap 2 incidence');
    await expect(app.locator('.inspector')).toContainText('Same conditions');
    await app.waitForTimeout(500);
    await open(app);
    await app.getByRole('radio', { name: 'Compare', exact: true }).click();
    await app.getByRole('radio', { name: 'Pinned A and B' }).click();
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    expect(Number((await app.getByTestId('compare-delta').textContent())!.replace('−', '-'))).toBe(delta);
    await app.getByRole('button', { name: 'Edit A' }).click();
    await solved(app);
    expect(await downforce(app)).toBe(a);
  });

  test('Straight is a separate solve with a wider first slot', async ({ app }) => {
    await section(app);
    const corner = await downforce(app);
    await app.getByRole('radio', { name: 'Straight', exact: true }).click();
    await expect(app.locator('.gap text').first()).toHaveText('34.2 mm');
    await app.waitForFunction(() => window.__strata.get().section.result?.manifest.pose === 'straight');
    await solved(app);
    expect(await downforce(app)).toBeLessThan(corner * 0.5);
  });

  test('refuses a cut through a pylon and offers the nearest clean station', async ({ app }) => {
    await section(app);
    await type(app, 'Station Y', 112);
    await expect(app.getByTestId('readout')).toContainText('passes through the right pylon');
    await expect(app.getByTestId('section-downforce')).toHaveCount(0);
    await expect(app.getByTestId('section-result')).toHaveCount(0);
    await expect(app.getByRole('button', { name: 'Pin as A' })).toBeDisabled();
    await app.getByRole('button', { name: /Go to Y/ }).click();
    await solved(app);
    expect(await downforce(app)).toBeGreaterThan(0);
  });

  test('zero speed shows zero load and no flow', async ({ app }) => {
    await section(app);
    await type(app, 'Speed', 0);
    expect(await downforce(app)).toBe(0);
    await expect(app.getByText('No flow at 0 km/h')).toBeVisible();
    await expect(app.locator('.cp-legend')).toHaveCount(0);
    await expect(app.getByText('undefined', { exact: true })).toBeVisible();
    await type(app, 'Speed', 360);
    const s = await loads(app);
    expect(s.total / s.each.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(await downforce(app)).toBeGreaterThan(3400);
  });

  test('Space pauses the tracers, and a paused section draws nothing', async ({ app }) => {
    await section(app);
    await app.keyboard.press('Space');
    expect(await app.evaluate(() => window.__strata.get().playing)).toBe(false);
    await still(app);
    await app.waitForTimeout(300);
    const n = await app.evaluate(() => window.__strata.vp.stats.frames);
    await app.waitForTimeout(1200);
    expect(await app.evaluate(() => window.__strata.vp.stats.frames)).toBe(n);
  });

  test('exports the pressure with its conditions', async ({ app }) => {
    await section(app);
    const wait = app.waitForEvent('download');
    await app.getByRole('button', { name: 'Export CSV' }).click();
    const d = await wait;
    expect(d.suggestedFilename()).toBe('RW-01-Baseline-Y0-corner.cp.csv');
    const { readFileSync } = await import('node:fs');
    const text = readFileSync(await d.path(), 'utf8');
    expect(text).toContain('inviscid 2D section preview');
    expect(text.split('\n').filter((l) => /^(main|flap)/.test(l)).length).toBe(576);
  });
});
