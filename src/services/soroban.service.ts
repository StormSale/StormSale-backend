import { prisma } from '../config/prisma';

export interface ContractEventRecord {
  txHash: string;
  eventIndex: number;
  onChainId: string;
  eventType: string;
}

export interface ProcessedEventStore {
  exists(txHash: string, eventIndex: number): Promise<boolean>;
  record(event: ContractEventRecord): Promise<void>;
}

export function createPrismaProcessedEventStore(): ProcessedEventStore {
  return {
    async exists(txHash: string, eventIndex: number): Promise<boolean> {
      const repo = (prisma as any).processedContractEvent;
      const found = await repo.findFirst({
        where: { txHash, eventIndex },
        select: { id: true },
      });
      return Boolean(found);
    },
    async record(event: ContractEventRecord): Promise<void> {
      const repo = (prisma as any).processedContractEvent;
      await repo.create({
        data: {
          txHash: event.txHash,
          eventIndex: event.eventIndex,
          onChainId: event.onChainId,
          eventType: event.eventType,
        },
      });
    },
  };
}

export class SorobanEventDeduplicator {
  constructor(
    private readonly store: ProcessedEventStore = createPrismaProcessedEventStore(),
    private readonly debugLog: (msg: string) => void = (msg) => console.debug(msg)
  ) {}

  async processIdempotently<T>(
    event: ContractEventRecord,
    handler: () => Promise<T>
  ): Promise<{ processed: boolean; result?: T }> {
    const alreadySeen = await this.store.exists(event.txHash, event.eventIndex);
    if (alreadySeen) {
      this.debugLog(
        `[soroban-dedup] Skipping duplicate event txHash=${event.txHash} eventIndex=${event.eventIndex} type=${event.eventType}`
      );
      return { processed: false };
    }

    try {
      await this.store.record(event);
    } catch (err: any) {
      if (err?.code === 'P2002') {
        this.debugLog(
          `[soroban-dedup] Unique constraint rejected duplicate txHash=${event.txHash} eventIndex=${event.eventIndex}`
        );
        return { processed: false };
      }
      throw err;
    }

    const result = await handler();
    return { processed: true, result };
  }
}
