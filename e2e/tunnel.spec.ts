import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, identity, inspect, loaded, number, open, saved, still, test, type } from './app';
import { evaluateDocument } from '../src/geometry/evaluate';
import { planSection } from '../src/solver/section';
import { solvePanels, velocityAt } from '../src/solver/panel';
import { speedPaint } from '../src/field/scale';
import type { DesignDocument, PoseName } from '../src/model/document';

const tunnel = async (app: Page) => { await app.getByRole('radio', { name: 'Tunnel', exact: true }).click(); await plane(app); };
/** The complete plane on screen belongs to the section on screen, and drawing has finished. */
const plane = async (app: Page) => {
  await loaded(app);
  await app.waitForFunction(() => { const s = window.__strata.get().section; return s.planeDone && s.plane.contours === s.result.solution.contours; }, null, { timeout: 30_000 });
  await still(app);
};
const view = async (app: Page, name: 'Side' | 'Oblique') => { await app.getByRole('group', { name: 'View' }).getByRole('button', { name }).click(); await still(app); };
const stats = (app: Page) => app.evaluate(() => ({ ...window.__strata.client.stats }));
const limits = async (app: Page) => { const l = app.getByTestId('tunnel-legend'); return [await l.getAttribute('data-lo'), await l.getAttribute('data-hi')]; };
/** Colours of screen points, read from a screenshot. */
async function pixels(app: Page, at: [number, number][]): Promise<number[][]> {
  const shot = (await app.screenshot()).toString('base64');
  return app.evaluate(async ([b64, points]) => {
    const bytes = Uint8Array.from(atob(b64 as string), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = new OffscreenCanvas(image.width, image.height);
    const g = c.getContext('2d')!;
    g.drawImage(image, 0, 0);
    return (points as [number, number][]).map(([x, y]) => [...g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)]);
  }, [shot, at] as const);
}
/** Screen position of points on the plane, in page pixels. */
const onScreen = (app: Page, points: number[][], y = 0) => app.evaluate(([q, yy]) => {
  const a = window.__strata; const b = a.vp.canvas.getBoundingClientRect();
  return (q as number[][]).map(([x, z]) => { const p = a.vp.project([x, yy, z]); return [p[0] + b.left, p[1] + b.top]; });
}, [points, y] as const) as Promise<[number, number][]>;

/** The section on screen solved again here, outside the browser. */
const solve = async (app: Page, pose: PoseName, y = 0) => {
  const doc = await app.evaluate(() => window.__strata.get().doc) as DesignDocument;
  const p = planSection(evaluateDocument(doc), y, pose, 192);
  if (!p.ok) throw new Error(p.reason);
  return solvePanels(p.request.elements.map((e) => ({ id: e.elementId, xz: e.contour, lifting: true })));
};

test.describe('Tunnel, steady section', () => {
  test('opens on the current wing with one plane, a numbered scale and an honest label', async ({ app }) => {
    await loaded(app);
    const before = await number(app, 'section-downforce');
    await tunnel(app);
    expect(await number(app, 'tunnel-downforce')).toBe(before);
    await expect(app.getByTestId('tunnel')).toContainText('Steady inviscid section');
    await expect(app.getByTestId('tunnel')).toContainText('no viscous wake');
    await expect(app.getByTestId('tunnel')).toContainText('N/m');
    await expect(app.getByTestId('tunnel-legend')).toHaveText('020406080100');
    await expect(app.getByTestId('tunnel-clip')).toContainText('Above scale');
    // A steady field has nothing to play.
    await expect(app.getByRole('button', { name: /^Play/ })).toHaveCount(0);
    await expect(app.getByRole('slider', { name: 'Snapshot' })).toHaveCount(0);
    expect(await app.evaluate(() => window.__strata.vp.foreground)).toBe(1);
  });

  test('solver outline, clipped mesh, drawn plane and probe share one place at three known points', async ({ app }) => {
    await tunnel(app);
    for (const pose of ['corner', 'straight'] as const) {
      await app.getByRole('radio', { name: pose === 'corner' ? 'Corner' : 'Straight', exact: true }).click();
      await view(app, 'Side');
      await plane(app);
      const sol = await solve(app, pose);
      const nose = (c: Float64Array) => { let k = 0; for (let i = 0; i < c.length; i += 2) if (c[i] < c[k]) k = i; return [c[k], c[k + 1]]; };
      const known = [nose(sol.contours[0]), [sol.contours[1][0], sol.contours[1][1]], [sol.contours[2][0], sol.contours[2][1]]];
      // The mesh as the graphics card gets it, cut at the station by hand.
      const mesh = await app.evaluate((points) => {
        const vp = window.__strata.vp;
        vp.scene.updateMatrixWorld(true);
        const best = points.map(() => Infinity);
        for (const m of vp.bodies.values()) {
          if (m.userData.mount) continue;
          const p = m.geometry.attributes.position; const idx = m.geometry.index; const e = m.matrixWorld.elements;
          const w = (i: number) => { const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)]; return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]]; };
          for (let t = 0; t < idx.count; t += 3) {
            const q = [w(idx.getX(t)), w(idx.getX(t + 1)), w(idx.getX(t + 2))];
            const hit: number[][] = [];
            for (let s = 0; s < 3; s++) { const [a, b] = [q[s], q[(s + 1) % 3]]; if ((a[2] > 0) !== (b[2] > 0)) { const f = a[2] / (a[2] - b[2]); hit.push([(a[0] + (b[0] - a[0]) * f) * 1000, (a[1] + (b[1] - a[1]) * f) * 1000]); } }
            if (hit.length < 2) continue;
            points.forEach(([x, z], k) => { const [a, b] = hit; const [dx, dz] = [b[0] - a[0], b[1] - a[1]]; const f = Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1))); best[k] = Math.min(best[k], Math.hypot(a[0] + dx * f - x, a[1] + dz * f - z)); });
          }
        }
        return best;
      }, known);
      console.log(`${pose}: mesh to solver outline ${mesh.map((v) => v.toFixed(3)).join(', ')} mm`);
      for (const d of mesh) expect(d).toBeLessThan(0.15);
      const at = await onScreen(app, known);
      const back = await app.evaluate((p) => p.map(([x, y]) => window.__strata.vp.planePoint(x, y)), at);
      back.forEach((p, i) => { expect(p[0]).toBeCloseTo(known[i][0], 3); expect(p[1]).toBeCloseTo(known[i][1], 3); });
      // The light outline passes through each point, within a pixel and a half.
      for (const [x, y] of at) {
        const near = await pixels(app, Array.from({ length: 25 }, (_, i) => [x + (i % 5) - 2, y + Math.floor(i / 5) - 2]));
        expect(Math.max(...near.map((c) => Math.min(...c)))).toBeGreaterThan(150);
      }
    }
  });

  test('colours are the solved speeds on the numbered scale, also inside both slots', async ({ app }) => {
    await tunnel(app);
    for (const pose of ['corner', 'straight'] as const) {
      await app.getByRole('radio', { name: pose === 'corner' ? 'Corner' : 'Straight', exact: true }).click();
      await view(app, 'Side');
      await plane(app);
      const sol = await solve(app, pose);
      const gaps = await app.evaluate(() => window.__strata.get().section.result.gaps.map((g: { a: number[]; b: number[]; gap: number }) => [g.a, g.b, g.gap]));
      expect(gaps[0][2]).toBeCloseTo(pose === 'corner' ? 10 : 34.15, 1);
      expect(gaps[1][2]).toBeCloseTo(10, 1);
      const middle = gaps.map(([a, b]: number[][]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      const points = [...middle, [300, 720], [300, 800], [60, 760], [900, 700], [1200, 900], [500, 560], [250, 1000]];
      const seen = await pixels(app, await onScreen(app, points));
      const v: [number, number] = [0, 0];
      points.forEach(([x, z], i) => {
        velocityAt(sol, x, z, v);
        const want = speedPaint('speed', Math.hypot(...v), 0, 2);
        want.forEach((c, k) => expect(Math.abs(c - seen[i][k]), `${pose} at ${x.toFixed(0)}, ${z.toFixed(0)}: ${want} drawn as ${seen[i]}`).toBeLessThanOrEqual(8));
      });
      // Solids are dark in the cut, never coloured.
      const c = sol.contours[0];
      const n = c.length / 2 - 1;
      const inside = [0.25, 0.4].map((f) => { const i = Math.round(n / 2 * f * 1.6); return [(c[2 * i] + c[2 * (n - i)]) / 2, (c[2 * i + 1] + c[2 * (n - i) + 1]) / 2]; });
      for (const p of await pixels(app, await onScreen(app, inside))) expect(Math.max(...p)).toBeLessThan(60);
    }
  });

  test('the probe reads the solver, moves by hand and by key, and reports solids', async ({ app }) => {
    await tunnel(app);
    await view(app, 'Side');
    const sol = await solve(app, 'corner');
    const tip = app.getByTestId('field-probe');
    const read = async () => { const [x, z, r] = await Promise.all(['data-x', 'data-z', 'data-ratio'].map(async (k) => Number(await tip.getAttribute(k)))); const v: [number, number] = [0, 0]; velocityAt(sol, x, z, v); return { x, z, r, want: Math.hypot(...v) }; };
    const [p] = await onScreen(app, [[330, 715]]);
    await app.mouse.click(p[0], p[1]);
    let q = await read();
    expect(q.x).toBeCloseTo(330, 0); expect(q.z).toBeCloseTo(715, 0);
    expect(Math.abs(q.r - q.want)).toBeLessThan(0.004);
    await expect(tip).toContainText(`${(q.r * 50).toFixed(1)} m/s`);
    const mark = app.getByRole('button', { name: /^Velocity probe/ });
    await mark.focus();
    await app.keyboard.press('ArrowRight');
    expect((await read()).x).toBeCloseTo(q.x + 5, 2);
    const [to] = await onScreen(app, [[760, 830]]);
    const box = (await mark.boundingBox())!;
    await app.mouse.move(box.x + 16, box.y + 16); await app.mouse.down(); await app.mouse.move(to[0], to[1], { steps: 5 }); await app.mouse.up();
    q = await read();
    expect(q.x).toBeCloseTo(760, 0); expect(Math.abs(q.r - q.want)).toBeLessThan(0.004);
    const [solid] = await onScreen(app, [[300, 756]]);
    await app.mouse.click(solid[0], solid[1]);
    await expect(tip).toContainText('No data here');
    await app.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);
  });

  test('the side view removes the foreground, and moving the camera never solves', async ({ app }) => {
    await tunnel(app);
    const before = await stats(app);
    await view(app, 'Side');
    expect(await app.evaluate(() => window.__strata.vp.foreground)).toBe(0);
    await expect(app.getByRole('slider', { name: 'Plane position along the span' })).toHaveCount(0);
    await view(app, 'Oblique');
    expect(await app.evaluate(() => window.__strata.vp.foreground)).toBe(1);
    await app.mouse.move(1100, 300); await app.mouse.down(); await app.mouse.move(1000, 260, { steps: 5 }); await app.mouse.up();
    await app.mouse.wheel(0, -300);
    await still(app);
    await expect(app.getByRole('button', { name: 'Oblique', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await app.keyboard.press('f');
    await still(app);
    const after = await stats(app);
    expect([after.solves, after.planes, after.cancelled]).toEqual([before.solves, before.planes, before.cancelled]);
  });

  test('the scale changes only when asked', async ({ app }) => {
    await tunnel(app);
    expect(await limits(app)).toEqual(['0.0000', '2.0000']);
    await app.getByRole('radio', { name: 'Straight', exact: true }).click(); await plane(app);
    expect(await limits(app)).toEqual(['0.0000', '2.0000']);
    await app.getByRole('slider', { name: 'Station along the span' }).press('ArrowRight'); await plane(app);
    expect(await limits(app)).toEqual(['0.0000', '2.0000']);
    await app.getByRole('radio', { name: 'V/U∞' }).click();
    await expect(app.getByTestId('tunnel-legend')).toHaveText('00.511.52');
    await inspect(app);
    await type(app, 'To', 1.6);
    expect(await limits(app)).toEqual(['0.0000', '1.6000']);
    await app.getByRole('radio', { name: 'Corner', exact: true }).click(); await plane(app);
    expect(await limits(app)).toEqual(['0.0000', '1.6000']);
    // Both sides of the comparison use this scale, this camera and the same conditions.
    await app.getByRole('button', { name: 'Compare modes' }).first().click();
    await expect(app.getByTestId('compare')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    await expect(app.locator('.pane-legend')).toHaveAttribute('data-hi', '1.6');
    const cases = await app.evaluate(() => window.__strata.get().compare.cases.map((c: Record<string, unknown>) => [c.stationY, c.speedKmh, c.rho, c.panels]));
    expect(cases[0]).toEqual(cases[1]);
  });

  test('a scale in m/s keeps its limits when the air speed changes, and zero speed has no field', async ({ app }) => {
    await tunnel(app);
    await inspect(app);
    await type(app, 'Speed', 90);
    await plane(app);
    await expect(app.getByTestId('tunnel-legend')).toHaveText('020406080100');
    expect(await limits(app)).toEqual(['0.0000', '4.0000']);
    await type(app, 'Speed', 0);
    await expect(app.getByTestId('tunnel')).toContainText('No flow at 0 km/h');
    await expect(app.getByTestId('tunnel-clip')).toHaveText('');
  });

  test('fast changes leave only the last field, and earlier work is stopped', async ({ app }) => {
    await tunnel(app);
    const before = await stats(app);
    await app.evaluate(async () => {
      const a = window.__strata;
      for (let i = 1; i <= 8; i++) { a.setStation(i * 8); a.setPose(i % 2 ? 'straight' : 'corner'); await new Promise((r) => setTimeout(r, i % 3 ? 60 : 420)); }
    });
    await plane(app);
    const now = await app.evaluate(() => { const s = window.__strata.get(); return { y: s.stationY, pose: s.pose, m: s.section.result.manifest, x: s.section.plane.contours[1][0] }; });
    expect([now.y, now.pose, now.m.stationY, now.m.pose]).toEqual([64, 'corner', 64, 'corner']);
    expect(now.x).toBeCloseTo((await solve(app, 'corner', 64)).contours[1][0], 9);
    const after = await stats(app);
    expect(after.cancelled).toBeGreaterThan(before.cancelled);
  });

  test('dragging the handle moves the cut along the span', async ({ app }) => {
    await tunnel(app);
    const grip = app.getByRole('slider', { name: 'Plane position along the span' });
    const b = (await grip.boundingBox())!;
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    const [p, q] = await app.evaluate(() => [window.__strata.vp.project([110, 0, 750]), window.__strata.vp.project([110, -220, 750])]);
    await app.mouse.move(x, y); await app.mouse.down(); await app.mouse.move(x + q[0] - p[0], y + q[1] - p[1], { steps: 6 }); await app.mouse.up();
    await plane(app);
    const at = await app.evaluate(() => window.__strata.get().stationY);
    expect(Math.abs(at + 220)).toBeLessThan(12);
    await grip.focus(); await app.keyboard.press('ArrowRight');
    expect(await app.evaluate(() => window.__strata.get().stationY)).toBe(at + 10);
  });

  test('a cut through hardware opens at the nearest clean station', async ({ app }) => {
    await app.evaluate(() => { window.__strata.setStation(112); });
    await app.getByRole('radio', { name: 'Tunnel', exact: true }).click();
    // The notice stays for five seconds, which can be shorter than the field takes on a busy machine.
    await expect(app.locator('.strip')).toContainText('nearest clean cut');
    await plane(app);
    expect(await app.evaluate(() => window.__strata.get().stationY)).not.toBe(112);
  });

  test('a position the method cannot describe gets no field and no load', async ({ app }) => {
    await app.getByRole('button', { name: 'Mechanism', exact: true }).click();
    await app.getByRole('button', { name: /^High rotation/ }).click();
    await expect(app.getByTestId('kutta-status')).toContainText('trailing edge points', { timeout: 30_000 });
    await tunnel(app);
    await app.getByRole('radio', { name: 'Straight', exact: true }).click();
    await expect(app.getByTestId('tunnel')).toContainText('No 2D load is calculated', { timeout: 30_000 });
    await expect(app.getByTestId('tunnel-waiting')).toHaveText('No 2D load');
    await expect(app.getByTestId('tunnel-downforce')).toHaveCount(0);
    expect(await app.evaluate(() => window.__strata.get().section.plane)).toBeNull();
    await app.getByRole('radio', { name: 'Corner', exact: true }).click();
    await plane(app);
    await expect(app.getByTestId('tunnel-downforce')).toBeVisible();
  });

  test('looking does not change the design, and saved work opens as before', async ({ page }) => {
    await open(page);
    await page.evaluate(() => { const a = window.__strata; a.select('flap-2'); });
    await type(page, 'Incidence', 15);
    await saved(page);
    const id = await identity(page);
    await tunnel(page);
    await view(page, 'Side');
    await page.getByRole('slider', { name: 'Station along the span' }).press('ArrowRight');
    await plane(page);
    expect(await identity(page)).toEqual(id);
    await open(page);
    expect(await identity(page)).toEqual(id);
    await tunnel(page);
    expect(await identity(page)).toEqual(id);
  });
});

test.describe('Tunnel, time history', () => {
  const history = async (app: Page) => {
    await app.getByRole('radio', { name: 'Tunnel', exact: true }).click();
    await app.getByRole('radio', { name: 'Time history' }).click();
    await app.waitForFunction(() => window.__strata.get().tunnel.run.status === 'ready', null, { timeout: 30_000 });
    await still(app);
  };
  const time = async (app: Page) => { const t = app.getByTestId('run-time'); return [Number(await t.getAttribute('data-frame')), Number(await t.getAttribute('data-step'))]; };

  test('steps, scrubs and plays stored snapshots on a constant scale', async ({ app }) => {
    await history(app);
    await expect(app.getByTestId('tunnel')).toContainText('low Reynolds number');
    await expect(app.getByTestId('tunnel')).not.toContainText('km/h');
    await expect(app.getByTestId('tunnel-downforce')).toHaveCount(0);
    // The run has one position and one station.
    await expect(app.getByRole('radio', { name: 'Straight', exact: true })).toHaveCount(0);
    await expect(app.getByRole('slider', { name: 'Station along the span' })).toHaveCount(0);
    const steps = await app.evaluate(() => window.__strata.get().tunnel.run.manifest.time.steps);
    const scale = await limits(app);
    expect(await time(app)).toEqual([0, steps[0]]);
    await app.getByRole('button', { name: 'Next snapshot' }).click();
    expect(await time(app)).toEqual([1, steps[1]]);
    await app.getByRole('slider', { name: 'Snapshot' }).fill('30');
    expect(await time(app)).toEqual([30, steps[30]]);
    await app.evaluate(() => (document.activeElement as HTMLElement).blur());
    await app.keyboard.press('ArrowLeft');
    expect(await time(app)).toEqual([29, steps[29]]);
    await app.getByRole('radio', { name: '½×' }).click();
    await app.evaluate(() => (document.activeElement as HTMLElement).blur());
    await app.keyboard.press('Space');
    await expect.poll(async () => (await time(app))[0]).toBeGreaterThan(32);
    await app.keyboard.press('Space');
    const paused = await time(app);
    await app.waitForTimeout(400);
    expect(await time(app)).toEqual(paused);
    expect(steps[paused[0]]).toBe(paused[1]);
    expect(await limits(app)).toEqual(scale);
    const before = await stats(app);
    expect(before.planes).toBeLessThanOrEqual(1);
  });

  test('draws the raw values of the snapshot on screen', async ({ app }) => {
    await history(app);
    await view(app, 'Side');
    const { frames } = JSON.parse(readFileSync(`tests/fixtures/${await app.evaluate(() => window.__strata.get().tunnel.run.manifest.id)}-raw.json`, 'utf8')) as { frames: { frame: number; cells: number[][] }[] };
    for (const f of frames.slice(0, 3)) {
      await app.getByRole('slider', { name: 'Snapshot' }).fill(String(f.frame));
      await still(app);
      // Cells downstream, away from walls, where one pixel is smaller than a cell.
      const cells = f.cells.filter(([x, z]) => x > 640 && x < 1450 && z > 380 && z < 1180).slice(0, 25);
      const seen = await pixels(app, await onScreen(app, cells));
      let close = 0;
      cells.forEach(([, , u, w], i) => { const want = speedPaint('speed', Math.hypot(u, w), 0, 2); if (want.every((c, k) => Math.abs(c - seen[i][k]) <= 14)) close++; });
      console.log(`snapshot ${f.frame}: ${close} of ${cells.length} raw cells have the drawn colour`);
      expect(close / cells.length).toBeGreaterThan(0.9);
    }
  });

  test('stays on its own frozen design when the working wing changes', async ({ app }) => {
    await history(app);
    await inspect(app);
    await expect(app.getByTestId('run-match')).toHaveAttribute('data-same', 'true');
    const own = await app.evaluate(() => window.__strata.get().tunnel.run.manifest.geometry.cutHash);
    await app.getByRole('radio', { name: 'Design', exact: true }).click();
    await app.evaluate(() => window.__strata.select('flap-2'));
    await type(app, 'Incidence', 22);
    await saved(app);
    const id = await identity(app);
    await app.getByRole('radio', { name: 'Tunnel', exact: true }).click();
    await still(app);
    // Said on the stage, and in the panel when it is open.
    await expect(app.getByTestId('run-design')).toHaveAttribute('data-own', 'false');
    await expect(app.getByTestId('run-design')).toContainText('not your wing');
    await inspect(app);
    await expect(app.getByTestId('run-match')).toHaveAttribute('data-same', 'false');
    await expect(app.getByTestId('run-match')).toContainText('not your working design');
    expect(await app.evaluate(() => window.__strata.get().tunnel.run.manifest.geometry.cutHash)).toBe(own);
    // The wing on the stage is the solved one, and the working design is untouched.
    const incidence = await app.evaluate(() => window.__strata.vp.ev.loft('flap-2').paramsAt(0).incidence);
    expect(incidence).toBe(13);
    expect(await identity(app)).toEqual(id);
    await app.getByRole('radio', { name: 'Steady section' }).click();
    await plane(app);
    await expect(app.getByRole('button', { name: /^Play/ })).toHaveCount(0);
  });

  test('says so when no run is installed, and the steady view keeps working', async ({ page }) => {
    await page.route('**/fields/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' }));
    await open(page);
    await page.getByRole('radio', { name: 'Tunnel', exact: true }).click();
    await page.getByRole('radio', { name: 'Time history' }).click();
    await expect(page.getByTestId('tunnel')).toContainText('No time history is installed');
    await expect(page.getByRole('button', { name: /^Play/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Show the steady section' }).click();
    await plane(page);
    await expect(page.getByTestId('tunnel-downforce')).toBeVisible();
  });
});
