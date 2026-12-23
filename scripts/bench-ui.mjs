// npm run bench: UI timings from a real browser. Run it alone; other load changes the numbers.
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { launch, openApp, settle, withServer } from './lib.mjs';

const stat = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { n: s.length, median: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1) }; };
const out = {};
await withServer(async () => {
  const browser = await launch();
  const t0 = Date.now();
  const lap = (l) => console.error(`${((Date.now() - t0) / 1000).toFixed(0)} s ${l}`);
  const page = await openApp(browser, { width: 1440, height: 900, samples: 8 });
  out.startToSettledMs = Date.now() - t0;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metric = async (name) => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === name).value;
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return +((await metric('JSHeapUsedSize')) / 1e6).toFixed(1); };

  out.device = await page.evaluate(() => ({ renderer: window.__strata.vp.stats.renderer, software: window.__strata.vp.stats.software, triangles: window.__strata.vp.stats.triangles }));

  const orbit = await page.evaluate(() => new Promise((done) => {
    const v = window.__strata.vp;
    const gaps = [];
    let last = 0;
    let frames = v.stats.frames;
    const t0 = performance.now();
    v.moveTo({ ...v.rig.state, yaw: v.rig.state.yaw + 60 }, 5000);
    const tick = (now) => {
      if (v.stats.frames !== frames) { if (last) gaps.push(now - last); last = now; frames = v.stats.frames; }
      if (performance.now() - t0 < 5000) requestAnimationFrame(tick); else done(gaps);
    };
    requestAnimationFrame(tick);
  }));
  out.orbitFrameMs = stat(orbit);
  lap('orbit');
  await page.keyboard.press('4'); await page.waitForTimeout(200); await settle(page);

  // A real pointer drag on the centre-dip handle.
  await page.evaluate(() => window.__strata.set({ selectedId: 'main', inspectorOpen: true })); await page.waitForTimeout(450); await settle(page);
  const b = await page.locator('[data-handle=dip]').boundingBox();
  await page.evaluate(() => {
    const v = window.__strata.vp;
    const rec = (window.__rec = { gaps: [], rebuild: [], on: true });
    const set = v.setGeometry.bind(v);
    v.setGeometry = (e, q) => { set(e, q); if (q === 'drag') rec.rebuild.push(v.stats.geometryMs); };
    let last = 0;
    let frames = v.stats.frames;
    const tick = (now) => { if (v.stats.frames !== frames) { if (last) rec.gaps.push(now - last); last = now; frames = v.stats.frames; } if (rec.on) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 0; i < 14; i++) { await page.mouse.move(x, y + 12 + 12 * Math.sin(i / 3)); await page.waitForTimeout(16); }
  const rec = await page.evaluate(() => { window.__rec.on = false; return { gaps: window.__rec.gaps, rebuild: window.__rec.rebuild }; });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  out.dragFrameMs = stat(rec.gaps);
  out.dragRebuildMs = stat(rec.rebuild);

  lap('drag');
  out.renderRebuildMs = stat(await page.evaluate(() => {
    const a = window.__strata;
    const doc = a.get().doc;
    const t = [];
    for (let i = 0; i < 6; i++) {
      const d = structuredClone(doc);
      d.assembly.spine.stations[1].dz = -i / 10;
      const t0 = performance.now();
      a.vp.setGeometry(a.evaluatedOf(d), 'render');
      t.push(performance.now() - t0);
    }
    a.vp.setGeometry(a.evaluatedOf(doc), 'render');
    return t;
  }));

  lap('rebuild');
  await page.evaluate(() => window.__strata.set({ selectedId: null, playing: false }));
  await page.getByRole('radio', { name: 'Section', exact: true }).click(); await page.waitForTimeout(200); await settle(page);
  const solver = { solve: [], field: [], lines: [], total: [] };
  for (let i = 0; i < 6; i++) {
    const r = await page.evaluate(async (k) => {
      const a = window.__strata;
      const doc = structuredClone(a.get().doc);
      for (const s of doc.assembly.parts.find((p) => p.id === 'flap-2').stations) s.v.incidence = 13 + (k + 1) * 0.31;
      const t0 = performance.now();
      a.commit(doc);
      await new Promise((done) => { const w = () => { const s = a.get().section; if (s.status === 'ready' && s.result.manifest.designHash === a.evaluatedOf(doc).designHash && s.field && s.lines) done(); else setTimeout(w, 2); }; setTimeout(w, 0); });
      return { total: performance.now() - t0, ...a.client.stats };
    }, i);
    solver.solve.push(r.lastSolveMs); solver.field.push(r.lastFieldMs); solver.lines.push(r.lastLinesMs); solver.total.push(r.total);
  }
  out.solver = { panels: 576, solveMs: stat(solver.solve), linesMs: stat(solver.lines), fieldMs: stat(solver.field), editToFlowMs: stat(solver.total) };
  await page.getByRole('radio', { name: 'Design', exact: true }).click(); await page.waitForTimeout(200); await settle(page);

  lap('solver');
  // Position switch in Design, from the click to the new load on screen. The first Straight solve is new, later ones come from the cache.
  const toggle = [];
  for (const name of ['Straight', 'Corner', 'Straight', 'Corner']) {
    toggle.push(await page.evaluate((n) => new Promise((done) => {
      const a = window.__strata;
      const t = performance.now();
      [...document.querySelectorAll('[role=radio]')].find((b) => b.textContent === n).click();
      const look = () => { const q = a.get().section; if (q.status === 'ready' && q.result.manifest.pose === n.toLowerCase() && document.querySelector('[data-testid=section-downforce]')) done(Math.round(performance.now() - t)); else setTimeout(look, 4); };
      look();
    }), name));
    await settle(page);
  }
  out.modeSwitchToLoadMs = { firstStraight: toggle[0], cached: toggle.slice(1) };
  const edits = (n) => page.evaluate(async (count) => {
    const a = window.__strata;
    for (let i = 0; i < count; i++) {
      const d = structuredClone(a.get().doc);
      d.assembly.spine.stations[1].dz = -((i % 40) + 1) / 4;
      a.set({ draft: d });
      await new Promise(requestAnimationFrame);
    }
    a.set({ draft: null });
  }, n);
  await edits(8); await page.waitForTimeout(300); await settle(page);
  const before = { heapMB: await heap(), ...(await page.evaluate(() => ({ geometries: window.__strata.vp.stats.geometries, textures: window.__strata.vp.stats.textures }))) };
  await edits(40); await page.waitForTimeout(300); await settle(page);
  const after = { heapMB: await heap(), ...(await page.evaluate(() => ({ geometries: window.__strata.vp.stats.geometries, textures: window.__strata.vp.stats.textures }))) };
  out.memoryOver40Edits = { before, after };

  lap('memory');
  // Tunnel: from a committed edit to the first coarse plane and to the finished one, then playback of the stored run.
  await page.getByRole('radio', { name: 'Tunnel', exact: true }).click(); await page.waitForTimeout(200); await settle(page);
  const plane = { first: [], done: [] };
  for (let i = 0; i < 5; i++) {
    const r = await page.evaluate(async (k) => {
      const a = window.__strata;
      const doc = structuredClone(a.get().doc);
      for (const q of doc.assembly.parts.find((p) => p.id === 'flap-2').stations) q.v.incidence = 11 - k * 0.27;
      const t = performance.now();
      a.commit(doc);
      const hash = a.evaluatedOf(doc).designHash;
      const until = (test) => new Promise((done) => { const w = () => { const q = a.get().section; if (q.status === 'ready' && q.result.manifest.designHash === hash && test(q)) done(performance.now() - t); else setTimeout(w, 2); }; w(); });
      const first = await until((q) => q.plane);
      return { first, done: await until((q) => q.planeDone) };
    }, i);
    plane.first.push(r.first); plane.done.push(r.done);
    await settle(page);
  }
  out.tunnel = { editToFirstPlaneMs: stat(plane.first), editToFullPlaneMs: stat(plane.done) };
  await page.getByRole('radio', { name: 'Time history' }).click();
  await page.waitForFunction(() => window.__strata.get().tunnel.run.status !== 'loading');
  if (await page.evaluate(() => window.__strata.get().tunnel.run.status) === 'ready') {
    await settle(page);
    // Counted where the field is handed to the renderer. A timer would miss snapshots while a frame is drawn.
    out.tunnel.playback = await page.evaluate(() => new Promise((done) => {
      const a = window.__strata;
      const v = a.vp;
      const n = a.get().tunnel.run.loaded.frames.length;
      const log = [];
      const show = v.setTunnelField;
      v.setTunnelField = (f) => { log.push([a.get().tunnel.frame, v.stats.frames, performance.now()]); show.call(v, f); };
      a.tunnel.play();
      setTimeout(() => {
        a.tunnel.stop();
        v.setTunnelField = show;
        const pairs = log.slice(1).map((q, i) => [log[i], q]);
        done({ asked: 10, snapshotsPerSecond: +(pairs.length / ((log[log.length - 1][2] - log[0][2]) / 1000)).toFixed(1), leftOut: pairs.filter(([p, q]) => q[0] !== (p[0] + 1) % n).length, notDrawn: pairs.filter(([p, q]) => q[1] === p[1]).length });
      }, 6000);
    }));
  }
  await page.getByRole('radio', { name: 'Design', exact: true }).click(); await page.waitForTimeout(200); await settle(page);
  lap('tunnel');
  const f0 = await page.evaluate(() => window.__strata.vp.stats.frames);
  const c0 = await metric('TaskDuration');
  await page.waitForTimeout(4000);
  out.idle = { seconds: 4, frames: (await page.evaluate(() => window.__strata.vp.stats.frames)) - f0, mainThreadPercent: +(((await metric('TaskDuration')) - c0) / 4 * 100).toFixed(2) };
  if (page.problems.length) out.errors = page.problems;
  await browser.close();
});
out.machine = { cpu: os.cpus()[0].model, cores: os.cpus().length, memoryGB: Math.round(os.totalmem() / 2 ** 30), node: process.version };
out.viewport = '1440×900 at 1×';
mkdirSync('docs/evidence', { recursive: true });
writeFileSync('docs/evidence/bench.json', `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out, null, 2));
