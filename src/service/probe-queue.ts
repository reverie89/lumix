import { RateLimitError } from "../utils/error.js";
import { Logger } from "../utils/logger.js";

const logger = new Logger("PROBE");
const SUMMARY_INTERVAL = 10;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface ProbeTask {
  key: string;
  run: () => Promise<void>;
}

/** Serial, paced background work with process-lifetime deduplication. A
 * failed task leaves the key eligible for a later request to retry. */
export class BackgroundProbeQueue {
  private pending: ProbeTask[] = [];
  private readonly seen = new Set<string>();
  private running = false;
  private processed = 0;
  private failed = 0;
  private idleWaiters: Array<() => void> = [];

  constructor(private readonly delayMs: number) {}

  enqueue(key: string, run: () => Promise<void>): void {
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.pending.push({ key, run });
    void this.run();
  }

  pendingCount(): number {
    return this.pending.length;
  }

  private logSummary(): void {
    logger.log(
      `Probe queue | done=${this.processed} pending=${this.pending.length} failed=${this.failed}`,
    );
  }

  async idle(): Promise<void> {
    if (!this.running && this.pending.length === 0) return;
    await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.length > 0) {
        if (this.processed > 0 && this.delayMs > 0) await sleep(this.delayMs);
        const task = this.pending.shift()!;
        this.processed += 1;
        try {
          await task.run();
        } catch (error) {
          this.failed += 1;
          if (error instanceof RateLimitError) {
            logger.warn(`Probe rate limited | retry on next catalog load | ${task.key}`);
          } else {
            logger.error(
              `Probe failed | ${task.key} | ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        } finally {
          // Deduplicate only while queued/running so an expired observation
          // can be enqueued again later.
          this.seen.delete(task.key);
        }
        if (this.processed % SUMMARY_INTERVAL === 0 && this.pending.length > 0) {
          this.logSummary();
        }
      }
      this.logSummary();
    } finally {
      this.running = false;
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const resolve of waiters) resolve();
    }
  }
}

export const streamProbeQueue = new BackgroundProbeQueue(777);
