import type { FieldSample, FieldWindow, Streamline } from './field';
import type { WorkerRequest, WorkerResponse } from './protocol';
import { solvedFrom, type SectionRequest, type SolvedSection } from './section';

export class StaleResponse extends Error { constructor() { super('Superseded by a newer request'); this.name = 'StaleResponse'; } }
export class SolveFailure extends Error { constructor(readonly code: string, message: string) { super(message); this.name = 'SolveFailure'; } }

export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  onmessage: ((e: MessageEvent<WorkerResponse>) => void) | null;
}

type Kind = WorkerRequest['type'];
/** Independent streams of requests. A comparison never supersedes the live preview, or the reverse. */
export type Channel = 'live' | 'compare';
type Lane = `${Channel}:${Kind}`;
interface Pending { lane: Lane; resolve: (r: WorkerResponse) => void; reject: (e: Error) => void }
type Body<T> = T extends unknown ? Omit<T, 'id'> : never;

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
  /** Keys the worker still holds, mirroring its own bounded cache. */
  private resident: string[] = [];
  readonly stats = { solves: 0, cacheHits: 0, stale: 0, lastSolveMs: 0, lastFieldMs: 0, lastLinesMs: 0 };

  constructor(private readonly worker: WorkerLike, private readonly limit = 24) {
    worker.onmessage = (e) => this.receive(e.data);
  }

  private receive(r: WorkerResponse): void {
    const p = this.pending.get(r.id);
    if (!p) return;
    this.pending.delete(r.id);
    if (this.latest.get(p.lane) !== r.id) { this.stats.stale++; p.reject(new StaleResponse()); return; }
    if (r.type === 'error') p.reject(new SolveFailure(r.code, r.message)); else p.resolve(r);
  }

  private send(body: Body<WorkerRequest>, channel: Channel): Promise<WorkerResponse> {
    const id = ++this.seq;
    const lane: Lane = `${channel}:${body.type}`;
    this.latest.set(lane, id);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { lane, resolve, reject });
      this.worker.postMessage({ ...body, id } as WorkerRequest);
    });
  }

  /** Marks every outstanding response as stale. Called as soon as the design changes. */
  invalidate(channel: Channel = 'live'): void {
    const id = ++this.seq;
    for (const k of ['solve', 'field', 'lines'] as const) this.latest.set(`${channel}:${k}`, id);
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
}
