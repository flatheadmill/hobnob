/**
 * One ready task per lane per turn. Each lane has a finite waiting room and only
 * one active task; a blocked network call cannot hold the shared storage turn.
 * setImmediate yields between dispatches so a burst of synchronous SQLite work
 * does not starve another application's socket callbacks. A shared disk stall
 * still stalls this process; this is fairness, not process isolation.
 */
import { Refusal } from "./model.js";
interface Task {
  run(): Promise<unknown>;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}
export class Scheduler {
  private lanes = new Map<string, Task[]>();
  private busy = new Set<string>();
  private scheduled = false;
  private closed = false;
  constructor(
    private concurrency = 8,
    private capacity = 128,
  ) {}
  submit<T>(lane: string, run: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Refusal("scheduler_stopped"));
    const queue = this.lanes.get(lane) ?? [];
    if (queue.length >= this.capacity)
      return Promise.reject(new Refusal("queue_full"));
    return new Promise<T>((resolve, reject) => {
      queue.push({ run, resolve: (value) => resolve(value as T), reject });
      this.lanes.set(lane, queue);
      this.schedule();
    });
  }
  private schedule(): void {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      this.pump();
    });
  }
  private pump(): void {
    for (const [lane, queue] of this.lanes) {
      if (this.busy.size >= this.concurrency) break;
      if (this.busy.has(lane)) continue;
      const task = queue.shift();
      this.lanes.delete(lane);
      if (queue.length) this.lanes.set(lane, queue);
      if (!task) continue;
      this.busy.add(lane);
      Promise.resolve()
        .then(task.run)
        .then(task.resolve, task.reject)
        .finally(() => {
          this.busy.delete(lane);
          this.schedule();
        });
    }
  }
  stop(): void {
    this.closed = true;
    for (const queue of this.lanes.values())
      for (const task of queue) task.reject(new Refusal("scheduler_stopped"));
    this.lanes.clear();
  }
}
