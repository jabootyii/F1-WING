import type { FieldSample, FieldWindow, Streamline } from './field';
import type { Level, LevelSpec, VelocityField } from '../field/levels';
import type { WorkerRequest, WorkerResponse } from './protocol';
import { solvedFrom, type SectionRequest, type SolvedSection } from './section';

export class StaleResponse extends Error { constructor() { super('Superseded by a newer request'); this.name = 'StaleResponse'; } }
export class SolveFailure extends Error { constructor(readonly code: string, message: string) { super(message); this.name = 'SolveFailure'; } }

export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  onmessage: ((e: MessageEvent<WorkerResponse>) => void) | null;
}

type Kind = Exclude<WorkerRequest['type'], 'cancel'>;
/** Independent streams of requests. A comparison never supersedes the live preview, or the reverse. */
export type Channel = 'live' | 'compare';
type Lane = `${Channel}:${Kind}`;
interface Pending { lane: Lane; part?: (r: WorkerResponse) => void; resolve: (r: WorkerResponse) => void; reject: (e: Error) => void }
type Body<T> = T extends { type: 'cancel' } ? never : T extends unknown ? Omit<T, 'id'> : never;

/**
 * Owns the section worker. Each kind of request in each channel has a sequence number; a response that
 * is not the latest of its lane is rejected, so an old solve can never land on a newer shape.
 * Solves are cached by the content of the cut.
 */
export class SectionClient {
  private seq = 0;
  private latest = new Map<Lane, number>();
  private pending = new Map<number, Pending>();
  private solved = new Map<string, SolvedSection>();
  private fields = new Map<string, FieldSample>();
  private planes = new Map<string, VelocityField>();
  /** Plane requests the worker may still be computing. */
  private planing = new Map<Channel, { id: number; key: string }>();
  /** Keys the worker still holds, mirroring its own bounded cache. */
  private resident: string[] = [];
  readonly stats = { solves: 0, cacheHits: 0, stale: 0, lastSolveMs: 0, lastFieldMs: 0, lastLinesMs: 0, planes: 0, cancelled: 0, lastPlaneMs: 0, firstPlaneMs: 0 };

  constructor(private readonly worker: WorkerLike, private readonly limit = 24) {
    worker.onmessage = (e) => this.receive(e.data);
  }

  private receive(r: WorkerResponse): void {
    const p = this.pending.get(r.id);
    if (!p) return;
    const more = r.type === 'plane' && !r.done;
    if (!more || this.latest.get(p.lane) !== r.id) this.pending.delete(r.id);
    if (this.latest.get(p.lane) !== r.id) { this.stats.stale++; p.reject(new StaleResponse()); return; }
    if (r.type === 'error') p.reject(new SolveFailure(r.code, r.message)); else { p.part?.(r); if (!more) p.resolve(r); }
  }

  private send(body: Body<WorkerRequest>, channel: Channel, part?: (r: WorkerResponse) => void): Promise<WorkerResponse> {
    const id = ++this.seq;
    const lane: Lane = `${channel}:${body.type}`;
    this.latest.set(lane, id);
    if (body.type === 'plane') this.planing.set(channel, { id, key: body.key });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { lane, part, resolve, reject });
      this.worker.postMessage({ ...body, id } as WorkerRequest);
    });
  }

  /** Marks every outstanding response as stale. Called as soon as the design changes. */
  invalidate(channel: Channel = 'live'): void {
    const id = ++this.seq;
    for (const k of ['solve', 'field', 'lines', 'plane'] as const) this.latest.set(`${channel}:${k}`, id);
    this.cancelPlane(channel);
  }

  /** Stops the plane that is being computed for a channel. Its promise is rejected at once. */
  cancelPlane(channel: Channel = 'live'): void {
    const job = this.planing.get(channel);
    if (!job) return;
    this.planing.delete(channel);
    const p = this.pending.get(job.id);
    if (!p) return;
    this.pending.delete(job.id);
    this.stats.cancelled++;
    this.worker.postMessage({ type: 'cancel', id: job.id, key: job.key });
    p.reject(new StaleResponse());
  }

  cached(key: string): SolvedSection | undefined { return this.solved.get(key); }
  cachedField(key: string): FieldSample | undefined { return this.fields.get(key); }

  async solve(req: SectionRequest, channel: Channel = 'live'): Promise<SolvedSection> {
    const hit = this.solved.get(req.key);
    if (hit && this.resident.includes(req.key)) { this.stats.cacheHits++; this.latest.set(`${channel}:solve`, ++this.seq); return hit; }
    const strip = (l: SectionRequest['elements']) => l.map((e) => ({ id: e.elementId, xz: e.contour }));
    const r = await this.send({ type: 'solve', key: req.key, contours: strip(req.elements), coarse: strip(req.coarse) }, channel);
    if (r.type !== 'solve') throw new Error('Unexpected worker response');
    this.stats.solves++;
    this.stats.lastSolveMs = r.ms;
    this.resident = [...this.resident.filter((k) => k !== req.key), req.key].slice(-12);
    const value = solvedFrom(r.key, r.solution, r.coarse, r.ms);
    this.solved.delete(req.key);
    this.solved.set(req.key, value);
    if (this.solved.size > this.limit) this.solved.delete(this.solved.keys().next().value as string);
    return value;
  }

  async field(key: string, window: FieldWindow, channel: Channel = 'live'): Promise<FieldSample> {
    const hit = this.fields.get(key);
    if (hit) return hit;
    const r = await this.send({ type: 'field', key, window }, channel);
    if (r.type !== 'field') throw new Error('Unexpected worker response');
    this.stats.lastFieldMs = r.ms;
    this.fields.set(key, r.field);
    if (this.fields.size > 12) this.fields.delete(this.fields.keys().next().value as string);
    return r.field;
  }

  async lines(key: string, window: FieldWindow, seeds: [number, number][], channel: Channel = 'live'): Promise<Streamline[]> {
    const r = await this.send({ type: 'lines', key, window, seeds }, channel);
    if (r.type !== 'lines') throw new Error('Unexpected worker response');
    this.stats.lastLinesMs = r.ms;
    return r.lines;
  }

  cachedPlane(key: string): VelocityField | undefined { return this.planes.get(key); }

  /**
   * Velocity on nested grids. `part` receives the field as soon as the grids around the wing exist and
   * again when it is complete. A newer request stops an older one.
   */
  async plane(key: string, planeKey: string, specs: LevelSpec[], part: (f: VelocityField, complete: boolean) => void, channel: Channel = 'live'): Promise<VelocityField> {
    const hit = this.planes.get(planeKey);
    this.cancelPlane(channel);
    if (hit) { part(hit, true); return hit; }
    const solved = this.solved.get(key);
    if (!solved) throw new Error('Solve the section before asking for its field.');
    const levels: Level[] = [];
    let field: VelocityField | null = null;
    const t0 = performance.now();
    const r = await this.send({ type: 'plane', key, levels: specs }, channel, (q) => {
      if (q.type !== 'plane') return;
      levels.push(q.level);
      if (q.index === 0 && !q.done) return;
      if (!field) this.stats.firstPlaneMs = performance.now() - t0;
      field = { levels: [...levels], contours: solved.solution.contours, dividers: q.dividers };
      part(field, q.done);
    });
    if (r.type !== 'plane' || !field) throw new Error('Unexpected worker response');
    this.planing.delete(channel);
    this.stats.planes++;
    this.stats.lastPlaneMs = r.ms;
    this.planes.set(planeKey, field);
    if (this.planes.size > 8) this.planes.delete(this.planes.keys().next().value as string);
    return field;
  }
}
