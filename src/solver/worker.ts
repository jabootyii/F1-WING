/// <reference lib="webworker" />
import { PanelError, solvePanels, type PanelSolution } from './panel';
import { planGrid, sampleField, traceStreamline } from './field';
import { unitLoads } from './loads';
import type { WorkerRequest, WorkerResponse } from './protocol';

const solutions = new Map<string, PanelSolution>();
const LIMIT = 12;
const scope = self as unknown as DedicatedWorkerGlobalScope;

const recall = (key: string): PanelSolution => {
  const s = solutions.get(key);
  if (!s) throw new PanelError('degenerate', 'The solution is no longer in memory. Solve the section again.');
  return s;
};

scope.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  const t0 = performance.now();
  const reply = (r: WorkerResponse, transfer: Transferable[] = []) => scope.postMessage(r, transfer);
  try {
    if (req.type === 'solve') {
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
  } catch (err) {
    reply({
      type: 'error', id: req.id, key: req.key, request: req.type,
      code: err instanceof PanelError ? err.code : 'internal',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
