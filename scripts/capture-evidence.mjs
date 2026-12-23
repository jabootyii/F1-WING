// npm run evidence [scene...]: writes the review screenshots to docs/evidence. Each scene starts from an empty browser profile.
import { mkdirSync } from 'node:fs';
import { launch, openApp, settle, withServer } from './lib.mjs';

const dir = 'docs/evidence';
mkdirSync(dir, { recursive: true });
// Software rendering takes about a second per sample at 2×, so only saved frames are refined.
const refine = async (page, samples) => { await page.evaluate((n) => { const v = window.__strata.vp; v.samples = n; v.touch(); }, samples); await settle(page); };
const shot = async (page, name, samples = 8) => { if (!name.includes('draw')) await page.mouse.move(640, 792); await refine(page, samples); await page.screenshot({ path: `${dir}/${name}.png` }); console.log(`${dir}/${name}.png`); await page.evaluate(() => { window.__strata.vp.samples = 1; }); };
const choose = async (page, id) => { await page.evaluate((i) => window.__strata.set({ selectedId: i, inspectorOpen: true }), id); await page.waitForTimeout(450); await settle(page); };
const enter = async (page, label, v) => { const f = page.getByRole('textbox', { name: label, exact: true }); await f.fill(String(v)); await f.press('Enter'); await page.waitForTimeout(200); await settle(page); };

const press = async (page, role, name) => { await page.getByRole(role, { name, exact: typeof name === 'string' }).first().click(); await page.waitForTimeout(450); await settle(page); };
const start = async (page, id) => { await press(page, 'button', 'New wing'); await page.locator(`[data-template=${id}]`).click(); await page.waitForTimeout(600); await settle(page); };
const part = async (page, name) => { await press(page, 'button', 'Add a part'); await press(page, 'menuitem', new RegExp(`^${name}`)); };

const scenes = {
  async compare(page) {
    await shot(page, '02-design-corner');
    await press(page, 'radio', 'Straight');
    await shot(page, '03-design-straight');
    await press(page, 'button', 'Compare modes');
    await shot(page, '04-compare-speed', 1);
    await press(page, 'radio', 'First slot');
    await press(page, 'radio', 'Pressure');
    await shot(page, '05-compare-slot-pressure', 1);
  },
  async build(page) {
    await press(page, 'button', 'New wing');
    await shot(page, '06-build-1-new-wing', 4);
    await page.locator('[data-template=blank]').click(); await page.waitForTimeout(600); await settle(page);
    // The sheet appears while the camera is still turning to the side view.
    await page.waitForFunction(() => { const [p, q] = [[210, 0, 800], [450, 0, 800]].map((k) => window.__strata.vp.project(k)); const still = window.__at === `${p}|${q}`; window.__at = `${p}|${q}`; return still && Math.abs(p[1] - q[1]) < 0.5; }, null, { polling: 400 });
    const [a, b] = await page.evaluate(() => { const v = window.__strata.vp; const r = v.canvas.getBoundingClientRect(); return [[210, 800], [450, 812]].map(([x, z]) => { const p = v.project([x, 0, z]); return [p[0] + r.left, p[1] + r.top]; }); });
    await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move(...b, { steps: 6 });
    await shot(page, '06-build-2-draw-chord', 4);
    await page.mouse.up(); await page.waitForTimeout(700); await settle(page);
    const h = await page.locator('[data-point=lo-node]').boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down(); await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2 + 16, { steps: 6 }); await page.mouse.up(); await settle(page);
    await shot(page, '06-build-3-shape-section', 6);
    await press(page, 'button', 'Close the section editor');
    await part(page, 'Flap'); await part(page, 'Flap');
    await shot(page, '06-build-4-flaps', 6);
    await part(page, 'Endplates'); await part(page, 'Mounts'); await part(page, 'Hinge');
    await page.evaluate(() => window.__strata.select(null)); await settle(page);
    await shot(page, '06-build-5-assembled', 6);
    await press(page, 'button', 'Compare modes');
    await shot(page, '06-build-6-compared', 1);
  },
  async shape(page) {
    await start(page, 'spoon');
    await choose(page, 'main');
    await press(page, 'button', 'Section curves');
    await shot(page, '07-section-editor', 6);
    await press(page, 'button', 'Span stations');
    await shot(page, '08-span-stations', 6);
  },
  async spoon(page) { await start(page, 'spoon'); await shot(page, '09-spoon-corner'); await press(page, 'radio', 'Straight'); await shot(page, '10-spoon-straight'); },
  async high(page) { await start(page, 'high-downforce'); await shot(page, '11-high-downforce-corner'); await press(page, 'radio', 'Straight'); await shot(page, '12-high-downforce-straight'); },
  async mechanism(page) {
    await press(page, 'button', 'Mechanism');
    await enter(page, 'Straight angle', 30);
    await shot(page, '13-first-contact', 6);
    await press(page, 'button', /^Stop before/);
    await press(page, 'button', /^High rotation/);
    await page.waitForTimeout(800); await settle(page);
    await press(page, 'radio', 'Straight');
    await shot(page, '14-high-rotation', 6);
  },
  async tunnel(page) {
    await press(page, 'radio', 'Tunnel');
    await shot(page, '20-tunnel-corner');
    await press(page, 'radio', 'Straight');
    await shot(page, '21-tunnel-straight');
    await press(page, 'button', 'Side');
    await shot(page, '23-tunnel-side-straight');
    await press(page, 'radio', 'Corner');
    await shot(page, '22-tunnel-side-corner');
    await page.evaluate(() => window.__strata.tunnel.setProbe([330, 716]));
    await press(page, 'button', 'Open inspector');
    await shot(page, '24-tunnel-probe');
    await press(page, 'button', 'Compare modes');
    await shot(page, '25-compare-locked-scale', 1);
  },
  async history(page) {
    await press(page, 'radio', 'Tunnel');
    await press(page, 'radio', 'Time history');
    await page.waitForFunction(() => window.__strata.get().tunnel.run.status !== 'loading');
    if (await page.evaluate(() => window.__strata.get().tunnel.run.status) !== 'ready') { console.log('No time history is installed. Its images are left out.'); return; }
    const go = async (i) => { await page.evaluate((k) => window.__strata.tunnel.setFrame(k), i); await settle(page); };
    await go(24);
    await shot(page, '26-history-oblique');
    await press(page, 'button', 'Open inspector');
    await shot(page, '27-history-record');
    await press(page, 'button', 'Fold inspector');
    await press(page, 'button', 'Side');
    await shot(page, '28-history-side');
  },
};

await withServer(async () => {
  const only = process.argv.slice(2);
  const queue = Object.entries(scenes).filter(([k]) => !only.length || only.includes(k));
  // One browser per scene: a browser renders all its pages on one thread. The scenes also share no saved designs this way.
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const browser = await launch();
      const page = await openApp(browser, { width: 1280, height: 800, dpr: 2, samples: 1 });
      await next[1](page);
      if (page.problems.length) { console.error(next[0], page.problems); process.exitCode = 1; }
      await browser.close();
    }
  };
  await Promise.all([work(), work(), work()]);
});
