// Dev helper: node scripts/shot.mjs out.png [w] [h] [dpr] ["js to run with app = window.__strata"]
import { chromium } from '@playwright/test';
const [out, w = '1440', h = '900', dpr = '1', js = '', samples = '32'] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: +dpr });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text().slice(0, 600)); });
page.on('pageerror', (e) => errors.push(`pageerror ${e.message}`));
await page.goto(`http://localhost:4173/?instrument&samples=${samples}`);
await page.waitForFunction(() => window.__strata, null, { timeout: 60000 });
if (js) await page.evaluate(js);
await page.waitForTimeout(1500);
const t0 = Date.now();
await page.waitForFunction(() => { const a = window.__strata; return (a.vp.stats.settled) && ['idle', 'ready', 'rejected', 'error'].includes(a.get().section.status) && (a.get().mode !== 'section' || a.get().section.field || a.get().section.status !== 'ready'); }, null, { timeout: 180000, polling: 200 });
await page.screenshot({ path: out });
console.log('settled after', Date.now() - t0, JSON.stringify(await page.evaluate(() => ({ ...window.__strata.vp.stats, client: window.__strata.client.stats }))));
if (errors.length) console.log([...new Set(errors)].slice(0, 8).join('\n'));
await browser.close();
