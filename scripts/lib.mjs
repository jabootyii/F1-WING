import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

export const URL_BASE = 'http://localhost:4173';
const up = async () => { try { return (await fetch(URL_BASE)).ok; } catch { return false; } };

/** Use the preview server that is already running, or start one from the current build. */
export async function withServer(run) {
  let child = null;
  if (!(await up())) {
    child = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { stdio: 'ignore', detached: true });
    for (let i = 0; i < 60 && !(await up()); i++) await new Promise((r) => setTimeout(r, 250));
    if (!(await up())) throw new Error('No server on port 4173. Run "npm run build" first.');
  }
  try { return await run(); } finally { if (child) process.kill(-child.pid); }
}

/** STRATA_GPU=1 opens a window on the real graphics device. The default is headless software rendering. */
export const launch = () => (process.env.STRATA_GPU === '1'
  ? chromium.launch({ headless: false })
  : chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }));

export async function openApp(browser, { width = 1440, height = 900, dpr = 1, samples = 24 } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
  page.problems = [];
  page.on('console', (m) => { if (m.type() === 'error') page.problems.push(m.text()); });
  page.on('pageerror', (e) => page.problems.push(e.message));
  await page.goto(`${URL_BASE}/?instrument&samples=${samples}`);
  await settle(page);
  return page;
}
export const settle = (page) => page.waitForFunction(() => {
  const a = window.__strata;
  if (!a) return false;
  const s = a.get();
  const v = a.vp;
  return s.saveStatus !== 'loading' && v.stats.settled && !v.moving_ && v.cutTween === null
    && s.section.status !== 'solving' && (s.mode !== 'section' || s.section.status !== 'ready' || (s.section.field && s.section.lines))
    && (s.mode !== 'tunnel' || (s.tunnel.source === 'run' ? ['ready', 'absent', 'error'].includes(s.tunnel.run.status) : s.section.status !== 'ready' || s.section.planeDone || s.speedKmh === 0))
    && (s.mode !== 'compare' || !s.compare || s.compare.cases.every((c) => c.problem || (c.result && c.field && c.lines)));
}, null, { timeout: 120_000, polling: 100 });
