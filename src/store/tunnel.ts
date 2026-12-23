import { findRun, loadRun, runField, showFrame, type Fetcher } from '../field/run';
import { convertScale, DEFAULT_SCALE, type SpeedMap, type SpeedScale } from '../field/scale';
import { kmhToMs } from '../core/units';
import { get, set, type RunState, type TunnelSource, type TunnelState } from './store';

const patch = (p: Partial<TunnelState>): void => set((s) => ({ tunnel: { ...s.tunnel, ...p } }));
const patchRun = (p: Partial<RunState>): void => set((s) => ({ tunnel: { ...s.tunnel, run: { ...s.tunnel.run, ...p } } }));

/* ------------------------------------------------------------------- view */

export const tunnelView = (view: 'oblique' | 'side'): void => patch({ view, viewNonce: get().tunnel.viewNonce + 1 });
export const setProbe = (probe: [number, number] | null): void => patch({ probe });

/* ------------------------------------------------------------------ scale */

export const setMap = (map: SpeedMap): void => patch({ map });
/** Change the scale of the source on screen. Nothing else in the application calls this. */
export function setScale(change: Partial<Pick<SpeedScale, 'lo' | 'hi'>>): void {
  const { source, scale } = get().tunnel;
  const next = { ...scale[source], ...change };
  if (![next.lo, next.hi].every(Number.isFinite) || next.lo < 0 || next.hi - next.lo < 1e-3) return;
  patch({ scale: { ...scale, [source]: next } });
}
export const setUnit = (unit: SpeedScale['unit']): void => {
  const { source, scale } = get().tunnel;
  if (source === 'run') return;
  patch({ scale: { ...scale, steady: convertScale(scale.steady, unit, kmhToMs(get().speedKmh)) } });
};
export function resetScale(): void {
  const { source, scale } = get().tunnel;
  patch({ scale: { ...scale, [source]: source === 'steady' ? convertScale(DEFAULT_SCALE, scale.steady.unit, kmhToMs(get().speedKmh)) : DEFAULT_SCALE } });
}

/* ------------------------------------------------------------ stored runs */

const fetcher: Fetcher = (path, signal) => fetch(new URL(path, document.baseURI), { signal });
let loading: AbortController | null = null;

/** Look for a stored run once. Absence is a normal state: the steady plane does not need one. */
export async function searchRun(): Promise<void> {
  if (get().tunnel.run.status !== 'unknown') return;
  patchRun({ status: 'searching' });
  try {
    const found = await findRun(fetcher);
    patchRun(found ? { status: 'found', manifest: found.manifest } : { status: 'absent' });
  } catch (e) { patchRun({ status: 'error', message: e instanceof Error ? e.message : String(e) }); }
}

async function load(): Promise<void> {
  loading?.abort();
  const mine = loading = new AbortController();
  patchRun({ status: 'loading', progress: 0, message: '' });
  try {
    const found = await findRun(fetcher, mine.signal);
    if (!found) { patchRun({ status: 'absent' }); return; }
    const loaded = await loadRun(found, fetcher, (progress) => { if (!mine.signal.aborted) patchRun({ progress }); }, mine.signal);
    if (mine.signal.aborted) return;
    const field = runField(loaded);
    showFrame(loaded, field, 0);
    set((s) => ({ tunnel: { ...s.tunnel, frame: 0, run: { status: 'ready', manifest: loaded.manifest, loaded, field, progress: 1, message: '' } } }));
  } catch (e) {
    if (mine.signal.aborted) { if (loading === mine) patchRun({ status: 'found', progress: 0 }); return; }
    patchRun({ status: 'error', message: e instanceof Error ? e.message : String(e) });
  }
}

export function setSource(source: TunnelSource): void {
  const { tunnel } = get();
  if (source === tunnel.source) return;
  stop();
  patch({ source, probe: null });
  if (source === 'steady') loading?.abort();
  else if (tunnel.run.status !== 'ready') void load();
}
export const retryRun = (): void => void load();

/* --------------------------------------------------------------- playback */

/** Stored snapshots shown each second at normal speed. A display rate. The run itself has no seconds. */
export const SNAPSHOTS_PER_SECOND = 10;
let timer = 0;

export function setFrame(index: number): void {
  const { run } = get().tunnel;
  if (!run.loaded || !run.field) return;
  const n = run.loaded.frames.length;
  const frame = ((Math.round(index) % n) + n) % n;
  if (frame === get().tunnel.frame) return;
  showFrame(run.loaded, run.field, frame);
  patch({ frame });
}
export const step = (by: number): void => { stop(); setFrame(get().tunnel.frame + by); };
export function stop(): void {
  cancelAnimationFrame(timer);
  if (get().tunnel.playing) patch({ playing: false });
}
export function play(): void {
  const { run, playing } = get().tunnel;
  if (playing || run.status !== 'ready') return;
  patch({ playing: true });
  let due = performance.now();
  const tick = (now: number) => {
    const { tunnel, mode } = get();
    if (!tunnel.playing) return;
    if (mode !== 'tunnel' || tunnel.source !== 'run') { stop(); return; }
    const gap = 1000 / (SNAPSHOTS_PER_SECOND * tunnel.rate);
    // Every snapshot is shown, also when drawing is slower than the display rate.
    if (now >= due) { setFrame(tunnel.frame + 1); due = Math.max(due + gap, now); }
    timer = requestAnimationFrame(tick);
  };
  timer = requestAnimationFrame(tick);
}
export const togglePlay = (): void => (get().tunnel.playing ? stop() : play());
export const setRate = (rate: number): void => patch({ rate });
