import type { FieldGrid, FieldSample, FieldWindow, Streamline } from './field';
import type { PanelSolution } from './panel';

export const SOLVER = { method: 'Hess–Smith coupled panel method', version: 'section-1.0.0' } as const;

export type WorkerRequest =
  | { type: 'solve'; id: number; key: string; contours: { id: string; xz: Float64Array }[]; coarse: { id: string; xz: Float64Array }[] }
  | { type: 'field'; id: number; key: string; window: FieldWindow; grid?: FieldGrid }
  | { type: 'lines'; id: number; key: string; window: FieldWindow; seeds: [number, number][] };

export type WorkerResponse =
  | { type: 'solve'; id: number; key: string; solution: PanelSolution; coarse: { downforce: number; perElement: number[] }; ms: number }
  | { type: 'field'; id: number; key: string; field: FieldSample; ms: number }
  | { type: 'lines'; id: number; key: string; lines: Streamline[]; ms: number }
  | { type: 'error'; id: number; key: string; request: WorkerRequest['type']; code: string; message: string };
