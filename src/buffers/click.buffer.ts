import { prisma } from '../config/prisma';

export interface BufferedClickEvent {
  campaignId: string;
  affiliateWallet: string;
  ipHash: string;
  subId: string | null;
}

export interface ClickBufferOptions {
  maxBatchSize?: number;
  flushIntervalMs?: number;
  writer?: (batch: BufferedClickEvent[]) => Promise<void>;
  registerShutdownHooks?: boolean;
}

export class ClickEventBuffer {
  private queue: BufferedClickEvent[] = [];
  private readonly maxBatchSize: number;
  private readonly flushIntervalMs: number;
  private readonly writer: (batch: BufferedClickEvent[]) => Promise<void>;
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
  private totalEnqueued = 0;
  private totalFlushed = 0;
  private flushCount = 0;

  constructor(options: ClickBufferOptions = {}) {
    this.maxBatchSize = options.maxBatchSize ?? 200;
    this.flushIntervalMs = options.flushIntervalMs ?? 2000;
    this.writer =
      options.writer ??
      (async (batch: BufferedClickEvent[]) => {
        await prisma.click.createMany({ data: batch });
      });

    if (this.flushIntervalMs > 0) {
      this.timer = setInterval(() => {
        void this.flush();
      }, this.flushIntervalMs);
      if (typeof this.timer.unref === 'function') {
        this.timer.unref();
      }
    }

    if (options.registerShutdownHooks !== false) {
      const handleSignal = () => {
        void this.shutdown();
      };
      process.once('SIGTERM', handleSignal);
      process.once('SIGINT', handleSignal);
    }
  }

  enqueue(event: BufferedClickEvent): void {
    this.queue.push(event);
    this.totalEnqueued += 1;
    if (this.queue.length >= this.maxBatchSize) {
      void this.flush();
    }
  }

  pendingCount(): number {
    return this.queue.length;
  }

  getStats() {
    return {
      pending: this.queue.length,
      totalEnqueued: this.totalEnqueued,
      totalFlushed: this.totalFlushed,
      flushCount: this.flushCount,
    };
  }

  async flush(): Promise<number> {
    if (this.flushing || this.queue.length === 0) {
      return 0;
    }
    this.flushing = true;
    const batch = this.queue.splice(0, this.maxBatchSize);
    try {
      await this.writer(batch);
      this.totalFlushed += batch.length;
      this.flushCount += 1;
      return batch.length;
    } catch (err) {
      // Re-queue failed batch at front so clicks are not dropped
      this.queue.unshift(...batch);
      throw err;
    } finally {
      this.flushing = false;
    }
  }

  async shutdown(): Promise<number> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    let flushed = 0;
    while (this.queue.length > 0) {
      flushed += await this.flush();
    }
    return flushed;
  }
}

export const defaultClickBuffer = new ClickEventBuffer();
