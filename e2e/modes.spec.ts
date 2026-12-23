import { addPart, clickSurface, downforce, expect, field, identity, inspect, loaded, number, start, still, test, type } from './app';
import type { Page } from '@playwright/test';

const position = (app: Page, name: 'Corner' | 'Straight') => app.getByRole('radio', { name, exact: true }).first();

/** Everything between the drawn geometry and the number on screen, recomputed here from the raw arrays. */
const trace = (app: Page) => app.evaluate(() => {
  const a = window.__strata;
  const s = a.get();
  const r = s.section.result;
  const m = s.doc.assembly.motion;
  const angle = ((s.pose === 'straight' ? m.straightAngle : m.cornerAngle) * Math.PI) / 180;
  const ev = a.evaluatedOf(s.doc);
  // 1. Contours: draw each section, turn the moving ones about the hinge, compare with what was solved.
  let worst = 0;
  const moved: number[] = [];
  r.elements.forEach((e: any) => {
    const n = e.contour.length / 2 - 1;
    const own = ev.bodies.map((b: any) => b.cut(s.stationY)).find((c: any) => c?.kind === 'lifting' && c.elementId === e.elementId);
    const drawn = own.contour(n / 2) as Float64Array;
    let shift = 0;
    for (let i = 0; i < drawn.length; i += 2) {
      const [x, z] = [drawn[i] - m.axisX, drawn[i + 1] - m.axisZ];
      const t = own.group === 'moving' ? angle : 0;
      const [px, pz] = [m.axisX + x * Math.cos(t) - z * Math.sin(t), m.axisZ + x * Math.sin(t) + z * Math.cos(t)];
      worst = Math.max(worst, Math.hypot(px - e.contour[i], pz - e.contour[i + 1]));
      shift = Math.max(shift, Math.hypot(drawn[i] - e.contour[i], drawn[i + 1] - e.contour[i + 1]));
    }
    moved.push(shift);
  });
  // 2. Load: integrate the returned pressure over the solved contours, with no help from the app.
  const q = 0.5 * 1.225 * (180 / 3.6) ** 2;
  let z = 0;
  let k = 0;
  let speedError = 0;
  const { cp, vt } = r.solution;
  for (const e of r.elements) for (let i = 0; i + 3 < e.contour.length; i += 2, k++) {
    // Contours run from the trailing edge over the upper surface, so dx points forward on top.
    z += -cp[k] * q * ((e.contour[i + 2] - e.contour[i]) / 1000);
    speedError = Math.max(speedError, Math.abs(1 - vt[k] * vt[k] - cp[k]));
  }
  const f = s.section.field;
  return { key: r.key as string, pose: r.manifest.pose as string, cp: Array.from(cp as Float64Array), total: Math.abs(z), worst, moved, speedError, cpMin: Math.min(...cp), solid: f ? (Array.from(f.mask) as number[]).filter(Boolean).length : 0, finite: f ? Array.from(f.cp as Float32Array).every(Number.isFinite) : true, hits: a.client.stats.cacheHits as number };
});

test.describe('Corner and Straight', () => {
  test('Corner, Straight and Corner again, traced from the coordinates to the number on screen', async ({ app }) => {
    await loaded(app);
    const design = await identity(app);
    const corner = await trace(app);
    const shown = await downforce(app);
    await expect(app.getByTestId('readout-gap')).toHaveText('10.0 mm');
    await expect(app.getByTestId('readout-flap')).toHaveText('7.0°');
    expect(shown).toBeCloseTo(corner.total, 1);
    const arrow = async () => Number(await app.getByTestId('load-arrow').getAttribute('data-mm'));
    expect(await arrow()).toBeCloseTo(shown / 10, 1);

    await position(app, 'Straight').click();
    // The Corner number must not stay on screen next to the word Straight.
    await expect(app.getByTestId('readout')).toContainText('Straight');
    expect(await app.evaluate(() => { const n = document.querySelector('[data-testid=section-downforce]'); const s = window.__strata.get(); return !n || s.section.result?.manifest.pose === s.pose; })).toBe(true);
    await loaded(app);
    const straight = await trace(app);
    const less = await downforce(app);
    await expect(app.getByTestId('readout-gap')).toHaveText('34.2 mm');
    await expect(app.getByTestId('readout-flap')).toHaveText('−3.0°');
    expect(less).toBeCloseTo(straight.total, 1);
    expect(await arrow()).toBeCloseTo(less / 10, 1);
    await expect(app.getByTestId('readout')).toContainText(`${((1 - less / shown) * 100).toFixed(1)}% less in Straight`);

    for (const t of [corner, straight]) { expect(t.worst).toBeLessThan(1e-9); expect(t.speedError).toBeLessThan(1e-9); expect(t.finite).toBe(true); }
    expect(corner.moved).toEqual([0, 0, 0]);
    expect(straight.moved[0]).toBe(0);
    expect(Math.min(...straight.moved.slice(1))).toBeGreaterThan(5);
    expect(straight.key).not.toBe(corner.key);
    expect(less).toBeLessThan(shown * 0.5);

    await position(app, 'Corner').click();
    await loaded(app);
    const again = await trace(app);
    expect(again.key).toBe(corner.key);
    expect(again.cp).toEqual(corner.cp);
    expect(again.hits).toBeGreaterThan(corner.hits);
    expect(await downforce(app)).toBe(shown);
    expect(await identity(app)).toEqual(design);
    console.log(`Y 0, 180 km/h, 192 panels: Corner ${shown} N/m, Cp min ${corner.cpMin.toFixed(2)}; Straight ${less} N/m, Cp min ${straight.cpMin.toFixed(2)}`);
  });

  test('rapid toggles end on the position shown, with its own result', async ({ app }) => {
    await loaded(app);
    const corner = await downforce(app);
    for (let i = 0; i < 9; i++) await position(app, i % 2 ? 'Corner' : 'Straight').click({ delay: 0 });
    await loaded(app);
    await still(app);
    const straight = await downforce(app);
    expect(await app.evaluate(() => { const s = window.__strata.get(); return [s.pose, s.section.result.manifest.pose, window.__strata.vp.poseAngle]; })).toEqual(['straight', 'straight', -10]);
    expect(straight).toBeLessThan(corner * 0.5);
    for (let i = 0; i < 7; i++) await position(app, i % 2 ? 'Straight' : 'Corner').click({ delay: 0 });
    await loaded(app);
    expect(await downforce(app)).toBe(corner);
  });

  test('answers to superseded edits are dropped, and the last edit is the one shown', async ({ app }) => {
    await clickSurface(app, 'flap-2', 250);
    const stale = await app.evaluate(() => {
      const a = window.__strata;
      // Ask for five shapes in a row, each before the worker can answer the one before.
      const orig = a.client.solve.bind(a.client);
      const out: Promise<unknown>[] = [];
      const plan = (v: number) => a.edit((d: any) => ({ ...d, assembly: { ...d.assembly, parts: d.assembly.parts.map((p: any) => (p.id === 'flap-2' ? { ...p, stations: p.stations.map((s: any) => ({ ...s, v: { ...s.v, incidence: v } })) } : p)) } }));
      a.client.solve = (...q: unknown[]) => { const r = orig(...q); out.push(r.catch(() => 'stale')); return r; };
      return new Promise<string[]>((done) => {
        let i = 0;
        const next = () => { if (i < 5) { plan(14 + i++); setTimeout(next, 190); } else setTimeout(() => { a.client.solve = orig; void Promise.all(out).then((r) => done(r.map((v) => (v === 'stale' ? 'stale' : 'kept')))); }, 1500); };
        next();
      });
    });
    await loaded(app);
    expect(stale.at(-1)).toBe('kept');
    await expect(field(app, 'Incidence')).toHaveValue('18.00');
    expect(await downforce(app)).toBeCloseTo(1043.7, 0);
  });

  test('an unsupported cut says why, offers a valid one and leaves the design alone', async ({ app }) => {
    const design = await identity(app);
    await app.getByRole('button', { name: 'Details' }).click();
    await type(app, 'Station Y', 112);
    await expect(app.getByTestId('readout')).toContainText('passes through the right pylon');
    await expect(app.getByTestId('section-downforce')).toHaveCount(0);
    await expect(app.getByTestId('load-arrow')).toHaveCount(0);
    await app.getByRole('button', { name: /^Go to Y/ }).click();
    await loaded(app);
    expect(await downforce(app)).toBeGreaterThan(500);
    expect(await identity(app)).toEqual(design);
    // Shapes that cross are refused by the solver in the names the person sees.
    await clickSurface(app, 'flap-1', -250);
    await type(app, 'Offset Z', -14);
    await expect(app.getByTestId('readout')).toContainText(/Mainplane and Flap 1/);
    await expect(app.getByTestId('section-downforce')).toHaveCount(0);
  });

  test('a lifting element keeps its sign in every readout', async ({ app }) => {
    await clickSurface(app, 'flap-2', 250);
    await type(app, 'Incidence', -18);
    await loaded(app);
    await app.getByRole('button', { name: 'Details' }).click();
    const loads = await app.evaluate(() => window.__strata.get().section.result.unit.map((u: any) => u.downforce * 1531.25));
    expect(loads[2]).toBeLessThan(0);
    await expect(app.getByTestId('load-flap-2').locator('.num')).toHaveText(`−${Math.abs(loads[2]).toFixed(1)}`);
    await expect(app.getByTestId('load-flap-2').locator('b.neg')).toHaveCount(1);
    expect(await downforce(app)).toBeCloseTo(loads.reduce((a: number, b: number) => a + b, 0), 1);
  });
});

test.describe('Compare modes', () => {
  test('freezes one design, solves both ends and shows them on one scale', async ({ app }) => {
    await loaded(app);
    const corner = await downforce(app);
    await app.getByRole('button', { name: 'Compare modes' }).first().click();
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    const [l, r] = [await number(app, 'load-left'), await number(app, 'load-right')];
    expect(l).toBe(corner);
    expect(await number(app, 'compare-delta')).toBeCloseTo(r - l, 1);
    expect(await number(app, 'compare-percent')).toBeCloseTo(((r - l) / l) * 100, 1);
    await expect(app.getByTestId('gap-left')).toHaveText('10.0 mm');
    await expect(app.getByTestId('gap-right')).toHaveText('34.2 mm');
    // One camera: a point on the fixed mainplane is at the same place in both panes. One arrow scale.
    const at = await app.evaluate(() => ['left', 'right'].map((k) => {
      const p = document.querySelector(`[data-testid=pane-${k}]`)!;
      const a = p.querySelector('.load-arrow') as SVGGElement;
      return { fill: p.querySelector('canvas')!.width, mm: Number(a.dataset.mm), px: (a.querySelector('.shaft') as SVGPathElement).getBBox().height };
    }));
    expect(at[0].fill).toBe(at[1].fill);
    expect(at[0].mm / at[1].mm).toBeCloseTo(l / r, 2);
    const c = await app.evaluate(() => window.__strata.get().compare.cases.map((q: any) => [q.speedKmh, q.rho, q.panels, q.stationY, q.lines.length, q.lines[0].data[0], q.lines[0].data[1], q.field.xs[0], q.field.zs.at(-1), q.result.manifest.designHash, q.pose]));
    expect(c[0].slice(0, -1)).toEqual(c[1].slice(0, -1));
    expect([c[0].at(-1), c[1].at(-1)]).toEqual(['corner', 'straight']);
    await app.getByRole('radio', { name: 'Pressure', exact: true }).click();
    await expect(app.locator('.pane-legend')).toContainText('Pressure coefficient');
    await app.getByRole('radio', { name: 'First slot' }).click();
    await expect(app.getByTestId('gap-right')).toHaveText('34.2 mm');
    await expect(app.locator('.element-plots svg')).toHaveCount(3);
    const file = app.waitForEvent('download');
    await app.getByRole('button', { name: 'Export CSV' }).click();
    const { readFileSync } = await import('node:fs');
    const rows = readFileSync(await (await file).path(), 'utf8').split('\n').filter((q) => /^"(Corner|Straight)"/.test(q));
    expect(rows.length).toBe(2 * 576);
    // The comparison is frozen. An edit marks it out of date and does not change its numbers.
    await app.evaluate(() => window.__strata.edit((d: any) => ({ ...d, notes: 'x', assembly: { ...d.assembly, halfSpan: d.assembly.halfSpan, motion: { ...d.assembly.motion, straightAngle: -6 } } })));
    await expect(app.locator('.inspector')).toContainText('has changed since this comparison');
    expect(await number(app, 'load-right')).toBe(r);
    await app.getByRole('button', { name: 'Compare again' }).click();
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    expect(await number(app, 'load-right')).toBeGreaterThan(r);
  });

  test('gives no percentage at zero load, and one side only when the other cannot be solved', async ({ app }) => {
    await app.getByRole('button', { name: 'Details' }).click();
    await type(app, 'Speed', 0);
    await app.getByRole('button', { name: 'Compare modes' }).first().click();
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    await expect(app.getByTestId('compare-percent')).toHaveText('n/a');
    await app.getByRole('button', { name: 'Back to design' }).click();
    await type(app, 'Speed', 180);
    await app.getByRole('button', { name: 'Mechanism', exact: true }).click();
    await app.getByRole('button', { name: /^High rotation/ }).click();
    await expect(app.getByTestId('kutta-status')).toContainText('trailing edge points', { timeout: 30_000 });
    await expect(app.getByTestId('travel')).toHaveAttribute('data-clear', 'true');
    await app.getByRole('button', { name: 'Compare both endpoints' }).click();
    await expect(app.getByTestId('solve-state')).toHaveText('One side solved', { timeout: 30_000 });
    await expect(app.getByTestId('pane-right')).toContainText('No 2D load');
    await expect(app.getByTestId('load-right')).toHaveCount(0);
    await expect(app.getByTestId('compare-delta')).toHaveCount(0);
  });

  test('compares a saved version with the working design', async ({ app }) => {
    await loaded(app);
    const a = await downforce(app);
    await app.keyboard.press('Control+s');
    await clickSurface(app, 'flap-2', 250);
    await type(app, 'Incidence', 18);
    await loaded(app);
    const b = await downforce(app);
    await app.getByRole('radio', { name: 'Compare', exact: true }).click();
    await app.getByRole('radio', { name: 'Revisions' }).click();
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    expect([await number(app, 'load-left'), await number(app, 'load-right')]).toEqual([a, b]);
    await expect(app.locator('.inspector')).toContainText('Flap 2 incidence');
    await app.getByLabel('Left revision').selectOption({ index: 0 });
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    await expect(app.getByTestId('compare-delta')).toHaveText('0.0');
    await expect(app.locator('.inspector')).toContainText('The two shapes are identical');
  });
});

test.describe('Mechanism', () => {
  test('a blocked travel is shown, kept, and can be repaired in one step', async ({ app }) => {
    await app.getByRole('button', { name: 'Mechanism', exact: true }).click();
    await type(app, 'Straight angle', 30);
    await expect(app.getByTestId('travel')).toHaveAttribute('data-clear', 'false');
    await expect(app.getByTestId('travel').getByRole('alert')).toContainText(/touches mainplane after \d/);
    await expect(app.locator('.contact-mark')).toContainText('First contact');
    await expect(field(app, 'Straight angle')).toHaveValue('30.0');
    await app.getByRole('button', { name: 'Stop before the contact' }).click();
    await expect(app.getByTestId('travel')).toHaveAttribute('data-clear', 'true');
    expect(Number(await field(app, 'Straight angle').inputValue())).toBeLessThan(5);
    await app.locator('.tools').hover();
    await app.keyboard.press('Control+z');
    await expect(app.getByTestId('travel')).toHaveAttribute('data-clear', 'false');
  });

  test('scrubbing shows a position and never a load', async ({ app }) => {
    await loaded(app);
    await app.getByRole('button', { name: 'Mechanism', exact: true }).click();
    await still(app);
    const slider = app.getByRole('slider', { name: 'Travel from Corner to Straight' });
    await slider.fill('500');
    await expect(app.getByTestId('travel-angle')).toHaveText('−5.0°');
    await expect(app.getByTestId('readout-waiting')).toHaveText('Between positions');
    await expect(app.getByTestId('section-downforce')).toHaveCount(0);
    expect(await app.evaluate(() => window.__strata.vp.poseAngle)).toBeCloseTo(-5, 6);
    await slider.fill('1000');
    await loaded(app);
    expect(await app.evaluate(() => window.__strata.get().pose)).toBe('straight');
  });

  test('the larger opening widens the slot by turning, with the camera where it was', async ({ app }) => {
    await app.getByRole('button', { name: 'Mechanism', exact: true }).click();
    await still(app);
    const pose = () => app.evaluate(() => ({ ...window.__strata.vp.rig.state }));
    await app.getByRole('button', { name: /^Larger opening/ }).click();
    await expect(field(app, 'Straight angle')).not.toHaveValue('−10.0', { timeout: 20_000 });
    await still(app);
    const camera = await pose();
    await position(app, 'Straight').click();
    await loaded(app);
    await still(app);
    expect(await pose()).toEqual(camera);
    expect(await number(app, 'readout-gap')).toBeGreaterThan(55);
    await expect(app.getByTestId('travel')).toHaveAttribute('data-clear', 'true');
  });
});

test('a Gurney blocks the cut and shortening it brings the result back', async ({ app }) => {
  await start(app, 'spoon');
  await addPart(app, 'Gurney');
  await expect(app.getByTestId('readout')).toContainText('Gurney');
  await inspect(app);
  await type(app, 'From Y', 60);
  await loaded(app);
  expect(await downforce(app)).toBeGreaterThan(1000);
});

test('a load that attached flow could not produce carries a warning', async ({ app }) => {
  await loaded(app);
  await expect(app.getByTestId('readout-doubt')).toHaveCount(0);
  await app.getByRole('button', { name: 'Mechanism', exact: true }).click();
  await app.getByRole('button', { name: /^Larger opening/ }).click();
  await expect(field(app, 'Straight angle')).not.toHaveValue('−10.0', { timeout: 20_000 });
  await position(app, 'Straight').click();
  await loaded(app);
  expect(await downforce(app)).toBeLessThan(0);
  await expect(app.getByTestId('readout-doubt')).toContainText(/Cp −\d+\.\d on Flap 1.*unreliable/);
  await app.getByRole('button', { name: 'Compare both endpoints' }).click();
  await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
  await expect(app.getByTestId('compare-doubt')).toHaveCount(1);
  await expect(app.getByTestId('compare-doubt')).toContainText('Straight:');
});
