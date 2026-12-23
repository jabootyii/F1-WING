/// <reference lib="webworker" />
import { PanelError, solvePanels, velocityAt, type PanelSolution } from './panel';
import { planGrid, sampleField, traceStreamline } from './field';
import { unitLoads } from './loads';
import { divide, emptyLevel, markSolids } from '../field/levels';
import type { WorkerRequest, WorkerResponse } from './protocol';

const solutions = new Map<string, PanelSolution>();
const LIMIT = 12;
const scope = self as unknown as DedicatedWorkerGlobalScope;

const recall = (key: string): PanelSolution => {
  const s = solutions.get(key);
  if (!s) throw new PanelError('degenerate', 'The solution is no longer in memory. Solve the section again.');
  return s;
};

/** Requests for a plane that may still answer. Removing one stops it at the next pause. */
const running = new Set<number>();
/** Longest stretch of work before waiting messages are read, ms. */
const SLICE = 30;
const pause = () => new Promise<void>((r) => { setTimeout(r, 0); });

async function plane(req: Extract<WorkerRequest, { type: 'plane' }>, t0: number): Promise<void> {
  const sol = recall(req.key);
  const levels = req.levels.map(emptyLevel);
  const dividers = divide(levels, sol.contours);
  const v: [number, number] = [0, 0];
  running.add(req.id);
  let since = performance.now();
  for (const [index, L] of levels.entries()) {
    const solid = markSolids(L, sol.contours);
    for (let j = 0; j < L.nz; j++) {
      for (let i = 0; i < L.nx; i++) {
        const k = j * L.nx + i;
        if (solid[k]) continue;
        velocityAt(sol, L.x0 + i * L.step, L.z0 + j * L.step, v);
        L.data[k * 4] = v[0]; L.data[k * 4 + 1] = v[1]; L.data[k * 4 + 2] = 1;
      }
      if (performance.now() - since < SLICE) continue;
      await pause();
      if (!running.has(req.id)) return;
      since = performance.now();
    }
    scope.postMessage({ type: 'plane', id: req.id, key: req.key, index, level: L, dividers, done: index === levels.length - 1, ms: performance.now() - t0 } satisfies WorkerResponse, [L.data.buffer]);
  }
  running.delete(req.id);
}

scope.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  const t0 = performance.now();
  const reply = (r: WorkerResponse, transfer: Transferable[] = []) => scope.postMessage(r, transfer);
  const failed = (err: unknown) => reply({
    type: 'error', id: req.id, key: req.key, request: req.type,
    code: err instanceof PanelError ? err.code : 'internal',
    message: err instanceof Error ? err.message : String(err),
  });
  try {
    if (req.type === 'cancel') running.delete(req.id);
    else if (req.type === 'plane') void plane(req, t0).catch(failed);
    else if (req.type === 'solve') {
      const lifting = (c: { id: string; xz: Float64Array }) => ({ ...c, lifting: true });
      const solution = solvePanels(req.contours.map(lifting));
      const half = unitLoads(solvePanels(req.coarse.map(lifting)));
      solutions.delete(req.key);
      solutions.set(req.key, solution);
      if (solutions.size > LIMIT) solutions.delete(solutions.keys().next().value as string);
      reply({
        type: 'solve', id: req.id, key: req.key, solution,
        coarse: { downforce: half.reduce((a, u) => a + u.downforce, 0), perElement: half.map((u) => u.downforce) },
        ms: performance.now() - t0,
      });
    } else if (req.type === 'field') {
      const sol = recall(req.key);
      const field = sampleField(sol, req.grid ?? planGrid(sol, req.window));
      reply({ type: 'field', id: req.id, key: req.key, field, ms: performance.now() - t0 }, [field.cp.buffer, field.mask.buffer]);
    } else {
      const sol = recall(req.key);
      const lines = req.seeds.map(([x, z]) => traceStreamline(sol, x, z, req.window));
      reply({ type: 'lines', id: req.id, key: req.key, lines, ms: performance.now() - t0 }, lines.map((l) => l.data.buffer));
    }
  } catch (err) { failed(err); }
};
