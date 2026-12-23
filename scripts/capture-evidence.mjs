// npm run evidence: writes the Stage 01 screenshots to docs/evidence.
import { mkdirSync } from 'node:fs';
import { launch, openApp, settle, withServer } from './lib.mjs';

const dir = 'docs/evidence';
mkdirSync(dir, { recursive: true });
// Software rendering takes about a second per sample at 2×, so only saved frames are refined.
const refine = async (page, samples) => { await page.evaluate((n) => { const v = window.__strata.vp; v.samples = n; v.touch(); }, samples); await settle(page); };
const shot = async (page, name, samples = 16) => { await refine(page, samples); await page.screenshot({ path: `${dir}/${name}.png` }); console.log(`${dir}/${name}.png`); await page.evaluate(() => { window.__strata.vp.samples = 1; }); };
const choose = async (page, id) => { await page.evaluate((i) => window.__strata.set({ selectedId: i, inspectorOpen: true }), id); await page.waitForTimeout(450); await settle(page); };
const enter = async (page, label, v) => { const f = page.getByRole('textbox', { name: label, exact: true }); await f.fill(String(v)); await f.press('Enter'); await page.waitForTimeout(200); await settle(page); };

const scenes = {
  async design(page) {
    await shot(page, '01-hero');
    await page.keyboard.press('3'); await page.waitForTimeout(300); await settle(page);
    await shot(page, '02-rear');
    await page.keyboard.press('4'); await page.waitForTimeout(300); await settle(page);
    await page.getByRole('radio', { name: 'Straight' }).click(); await page.waitForTimeout(200); await settle(page);
    await shot(page, '03-straight');
  },
  async drag(page) {
    await choose(page, 'main');
    const b = await page.locator('[data-handle=dip]').boundingBox();
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 15, { steps: 5 });
    await page.waitForTimeout(300); await settle(page);
    await shot(page, '04-drag-centre-dip');
    await page.keyboard.press('Escape');
    await page.mouse.up();
  },
  async section(page) {
    await page.getByRole('button', { name: 'Solve section' }).click(); await page.waitForTimeout(300); await settle(page);
    const plot = await page.locator('.cp-plot').boundingBox();
    const x = await page.evaluate(() => window.__strata.vp.project([330, 0, 790])[0]);
    await page.mouse.move(plot.x + x - 44, plot.y + plot.height * 0.62);
    await page.mouse.move(plot.x + x - 43, plot.y + plot.height * 0.62);
    await page.waitForTimeout(200);
    await shot(page, '05-section-probe', 8);
    await page.mouse.move(10, 500);
    await page.getByRole('button', { name: 'Pin as A' }).click();
    await page.locator('.part-list').getByRole('button', { name: 'Flap 2' }).click();
    await enter(page, 'Incidence', 18);
    await shot(page, '06-section-flap2-edited', 8);
    await page.getByRole('button', { name: 'Pin as B' }).click();
    await page.getByRole('button', { name: 'Compare A and B' }).click(); await page.waitForTimeout(300); await settle(page);
    await page.waitForTimeout(4600);
    await shot(page, '07-compare-ab', 8);
  },
};

await withServer(async () => {
  const browser = await launch();
  // Separate contexts, so the scenes do not share saved designs or pins.
  const only = process.argv.slice(2);
  await Promise.all(Object.entries(scenes).filter(([k]) => !only.length || only.includes(k)).map(async ([, run]) => {
    const page = await openApp(browser, { dpr: 2, samples: 1 });
    await run(page);
    if (page.problems.length) { console.error(page.problems); process.exitCode = 1; }
    await page.context().close();
  }));
  await browser.close();
});
