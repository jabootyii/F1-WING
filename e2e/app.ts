import { expect, test as base, type Page } from '@playwright/test';

/* The instrument hook exposes the live store and viewport so that tests can compare what is on screen with the model. */
/* eslint-disable @typescript-eslint/no-explicit-any */
declare global { interface Window { __strata: any } }

export const test = base.extend<{ app: Page }>({
  app: async ({ page }, use) => {
    const problems: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push(`uncaught ${e.message}`));
    await open(page);
    await use(page);
    expect(problems, 'console errors').toEqual([]);
  },
});
export { expect };

export async function open(page: Page): Promise<void> {
  await page.goto('/?instrument&samples=2');
  await page.waitForFunction(() => window.__strata && window.__strata.get().saveStatus === 'saved' && window.__strata.vp?.stats.settled);
}
/** Rendering has finished and no camera, cut or pose animation is running. */
export const still = (page: Page) => page.waitForFunction(() => {
  const v = window.__strata.vp;
  return v.stats.settled && !v.moving_ && v.cutTween === null;
});
/** The result on screen belongs to the design, station and position on screen. */
export const loaded = (page: Page) => page.waitForFunction(() => {
  const a = window.__strata; const s = a.get(); const m = s.section.result?.manifest;
  return s.section.status === 'ready' && s.scrub === null && m.pose === s.pose && m.stationY === s.stationY && m.panelsPerContour === s.panels && m.designHash === a.evaluatedOf(s.doc).designHash;
}, null, { timeout: 30_000 });
export const solved = async (page: Page) => {
  await loaded(page);
  await page.waitForFunction(() => { const s = window.__strata.get().section; return s.field && s.lines; });
};
export const section = async (page: Page) => { await page.getByRole('radio', { name: 'Section', exact: true }).click(); await solved(page); await still(page); };
export const inspect = async (page: Page) => { const b = page.getByRole('button', { name: 'Open inspector' }); if (await b.count()) await b.click(); };
export const number = async (page: Page, id: string) => Number((await page.getByTestId(id).textContent())!.replace('−', '-').replace(/[^\d.+-]/g, ''));
/** Hash of the stored design, and of every surface it evaluates to. */
export const identity = (page: Page): Promise<[string, string]> => page.evaluate(() => { const a = window.__strata; const e = a.evaluatedOf(a.get().doc); return [e.designHash, e.shapeHash()]; });
export const saved = (page: Page) => expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved');
export const start = async (page: Page, template: string) => {
  await page.getByRole('button', { name: 'New wing', exact: true }).first().click();
  await page.locator(`[data-template=${template}]`).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await saved(page);
};
export const addPart = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Add a part' }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click();
};
/** Press, move in steps and release, as a hand would. */
export const drag = async (page: Page, from: readonly [number, number], by: readonly [number, number], steps = 6) => {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps });
  await page.mouse.up();
};
export const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
export const type = async (page: Page, name: string, value: string | number) => { const f = field(page, name); await f.fill(String(value)); await f.press('Enter'); };
export const downforce = async (page: Page) => Number((await page.getByTestId('section-downforce').textContent())!.replace('−', '-'));

/** Click a point of an element's upper surface on the canvas, given span position and chord fraction. */
export async function clickSurface(page: Page, id: string, y: number, u = 0.5, double = false): Promise<void> {
  await still(page);
  const p = await page.evaluate(([i, yy, uu]) => {
    const a = window.__strata;
    const q = a.evaluatedOf(a.get().doc).loft(i).paramsAt(yy);
    const r = (q.incidence * Math.PI) / 180;
    const lift = q.thickness * q.chord * 0.4 * Number(uu) * (1 - Number(uu)) * 4 - 4 * q.camber * q.chord * Number(uu) * (1 - Number(uu));
    const s = a.vp.project([q.x + q.chord * Number(uu) * Math.cos(r) - lift * Math.sin(r), yy, q.z + q.chord * Number(uu) * Math.sin(r) + lift * Math.cos(r)]);
    const b = a.vp.canvas.getBoundingClientRect();
    return [s[0] + b.left, s[1] + b.top];
  }, [id, y, u] as const);
  if (double) await page.mouse.dblclick(p[0], p[1]); else await page.mouse.click(p[0], p[1]);
}
export const centreOf = async (page: Page, selector: string): Promise<[number, number]> => {
  const b = (await page.locator(selector).boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
};
