import type { FieldGrid, FieldSample, FieldWindow, Streamline } from './field';
import type { Level, LevelSpec } from '../field/levels';
import type { PanelSolution } from './panel';

export const SOLVER = { method: 'Hess–Smith coupled panel method', version: 'section-1.0.0' } as const;

export type WorkerRequest =
  | { type: 'solve'; id: number; key: string; contours: { id: string; xz: Float64Array }[]; coarse: { id: string; xz: Float64Array }[] }
  | { type: 'field'; id: number; key: string; window: FieldWindow; grid?: FieldGrid }
  | { type: 'lines'; id: number; key: string; window: FieldWindow; seeds: [number, number][] }
  /** Velocity on regular grids. Answered once for each grid, in order. */
  | { type: 'plane'; id: number; key: string; levels: LevelSpec[] }
  /** Stops a plane request that is still being computed. It gets no further answers. */
  | { type: 'cancel'; id: number; key: string };

export type WorkerResponse =
  | { type: 'solve'; id: number; key: string; solution: PanelSolution; coarse: { downforce: number; perElement: number[] }; ms: number }
  | { type: 'field'; id: number; key: string; field: FieldSample; ms: number }
  | { type: 'lines'; id: number; key: string; lines: Streamline[]; ms: number }
  | { type: 'plane'; id: number; key: string; index: number; level: Level; dividers: Float32Array; done: boolean; ms: number }
  | { type: 'error'; id: number; key: string; request: WorkerRequest['type']; code: string; message: string };
