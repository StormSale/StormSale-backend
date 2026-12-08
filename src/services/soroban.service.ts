import { prisma } from '../config/prisma';

export interface ContractEventDescriptor {
  txHash: string;
  eventIndex: number;
  onChainId: string;
  eventType: string;
}

export interface IdempotentProcessResult<T> {
  processed: boolean;
  skippedDuplicate: boolean;
  result?: T;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === 'P2002'
  );
}

export class SorobanService {
  constructor(private readonly debugLog: (msg: string) => void = (msg) => {
    if (process.env.LOG_LEVEL?.toLowerCase() === 'debug') {
      console.debug(msg);
    }
  }) {}

  async isEventProcessed(txHash: string, eventIndex: number): Promise<boolean> {
    const existing = await prisma.processedContractEvent.findUnique({
      where: {
        txHash_eventIndex: {
          txHash: txHash.trim(),
          eventIndex,
        },
      },
    });
    return existing !== null;
  }

  async recordProcessedEvent(event: ContractEventDescriptor) {
    return prisma.processedContractEvent.create({
      data: {
        txHash: event.txHash.trim(),
        eventIndex: event.eventIndex,
        onChainId: event.onChainId.trim(),
        eventType: event.eventType.trim(),
      },
    });
  }

  async processEventIdempotently<T>(
    event: ContractEventDescriptor,
    handler: () => Promise<T> | T,
  ): Promise<IdempotentProcessResult<T>> {
    const txHash = event.txHash.trim();
    if (!txHash) {
      throw new Error('Contract event requires a non-empty txHash');
    }

    const alreadyProcessed = await this.isEventProcessed(txHash, event.eventIndex);
    if (alreadyProcessed) {
      this.debugLog(
        `Skipping duplicate Soroban event txHash=${txHash} eventIndex=${event.eventIndex} type=${event.eventType}`,
      );
      return { processed: false, skippedDuplicate: true };
    }

    try {
      await this.recordProcessedEvent(event);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        this.debugLog(
          `Concurrent duplicate Soroban event skipped txHash=${txHash} eventIndex=${event.eventIndex}`,
        );
        return { processed: false, skippedDuplicate: true };
      }
      throw err;
    }

    const result = await handler();
    return { processed: true, skippedDuplicate: false, result };
  }
}
