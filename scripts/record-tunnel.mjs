// npm run record: docs/evidence/tunnel-history.mp4. Every stored snapshot is drawn once, first at an angle, then from the side.
// The frames are drawn one by one because software rendering is slower than playback. Needs ffmpeg.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, openApp, settle, withServer } from './lib.mjs';

const work = join(tmpdir(), `strata-record-${process.pid}`);
mkdirSync(work, { recursive: true });
await withServer(async () => {
  // Two browsers, one for each view. A browser draws all its pages on one thread.
  const views = await Promise.all(['Oblique', 'Side'].map(async (view, v) => {
    const browser = await launch();
    const page = await openApp(browser, { width: 1600, height: 900, samples: 4 });
    await page.getByRole('radio', { name: 'Tunnel', exact: true }).click();
    await page.getByRole('radio', { name: 'Time history' }).click();
    await page.waitForFunction(() => window.__strata.get().tunnel.run.status === 'ready', null, { timeout: 60_000 });
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: view }).click();
    await page.waitForTimeout(400);
    await settle(page);
    const n = await page.evaluate(() => window.__strata.get().tunnel.run.loaded.frames.length);
    for (let i = 0; i < n; i++) {
      await page.evaluate((k) => window.__strata.tunnel.setFrame(k), i);
      await settle(page);
      await page.screenshot({ path: join(work, `${v}-${String(i).padStart(3, '0')}.png`) });
    }
    await browser.close();
    return n;
  }));
  // Ten snapshots a second, which is normal speed in the application.
  views.forEach((_, v) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', '10', '-i', join(work, `${v}-%03d.png`), '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30', join(work, `${v}.mp4`)]));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(work, '0.mp4'), '-i', join(work, '1.mp4'), '-filter_complex', '[0][1]concat=n=2:v=1', '-c:v', 'libx264', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', 'docs/evidence/tunnel-history.mp4']);
  console.log(`docs/evidence/tunnel-history.mp4, ${views[0]} snapshots in each view`);
});
rmSync(work, { recursive: true });
