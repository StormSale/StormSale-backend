import { prisma } from '../config/prisma';

export interface LedgerCheckpointRecord {
  streamKey: string;
  lastLedgerSequence: number;
  updatedAt: Date;
}

export interface LedgerCheckpointStore {
  findCheckpoint(streamKey: string): Promise<LedgerCheckpointRecord | null>;
  runInTransaction<T>(
    fn: (tx: LedgerCheckpointTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface LedgerCheckpointTransaction {
  findCheckpoint(streamKey: string): Promise<LedgerCheckpointRecord | null>;
  upsertCheckpoint(
    streamKey: string,
    lastLedgerSequence: number,
  ): Promise<LedgerCheckpointRecord>;
}

export interface SorobanRpcLatestLedgerClient {
  getLatestLedger(): Promise<{ sequence: number }>;
}

export interface LedgerBlockBatch<TEvent = unknown> {
  ledgerSequence: number;
  events: TEvent[];
}

export class PrismaLedgerCheckpointStore implements LedgerCheckpointStore {
  async findCheckpoint(streamKey: string): Promise<LedgerCheckpointRecord | null> {
    return prisma.ledgerCheckpoint.findUnique({
      where: { streamKey },
      select: {
        streamKey: true,
        lastLedgerSequence: true,
        updatedAt: true,
      },
    });
  }

  async runInTransaction<T>(
    fn: (tx: LedgerCheckpointTransaction) => Promise<T>,
  ): Promise<T> {
    return prisma.$transaction(async (prismaTx) => {
      const txAdapter: LedgerCheckpointTransaction = {
        findCheckpoint: (streamKey: string) =>
          prismaTx.ledgerCheckpoint.findUnique({
            where: { streamKey },
            select: {
              streamKey: true,
              lastLedgerSequence: true,
              updatedAt: true,
            },
          }),
        upsertCheckpoint: (streamKey: string, lastLedgerSequence: number) =>
          prismaTx.ledgerCheckpoint.upsert({
            where: { streamKey },
            update: { lastLedgerSequence },
            create: { streamKey, lastLedgerSequence },
            select: {
              streamKey: true,
              lastLedgerSequence: true,
              updatedAt: true,
            },
          }),
      };

      return fn(txAdapter);
    });
  }
}

export class SorobanLedgerCheckpointer {
  private readonly store: LedgerCheckpointStore;
  private readonly rpcClient: SorobanRpcLatestLedgerClient;

  constructor(
    rpcClient: SorobanRpcLatestLedgerClient,
    store: LedgerCheckpointStore = new PrismaLedgerCheckpointStore(),
  ) {
    this.rpcClient = rpcClient;
    this.store = store;
  }

  /**
   * Resolves the ledger sequence to start RPC polling from on startup.
   * If a checkpoint exists, resumes from `lastLedgerSequence + 1`.
   * If no checkpoint exists yet, queries the latest ledger from RPC.
   */
  async resolveStartLedger(streamKey: string): Promise<{
    startLedger: number;
    resumedFromCheckpoint: boolean;
    checkpointSequence: number | null;
  }> {
    const normalizedKey = streamKey.trim();
    if (!normalizedKey) {
      throw new Error('streamKey must be a non-empty string');
    }

    const existing = await this.store.findCheckpoint(normalizedKey);
    if (existing) {
      return {
        startLedger: existing.lastLedgerSequence + 1,
        resumedFromCheckpoint: true,
        checkpointSequence: existing.lastLedgerSequence,
      };
    }

    const latest = await this.rpcClient.getLatestLedger();
    if (!Number.isInteger(latest.sequence) || latest.sequence < 0) {
      throw new Error(`Invalid latest ledger sequence returned by RPC: ${latest.sequence}`);
    }

    return {
      startLedger: latest.sequence,
      resumedFromCheckpoint: false,
      checkpointSequence: null,
    };
  }

  /**
   * Processes a ledger block and advances the checkpoint atomically inside a transaction.
   * Enforces strict monotonicity: stale or duplicate ledger sequences are skipped safely.
   */
  async processLedgerBlock<TEvent>(
    streamKey: string,
    batch: LedgerBlockBatch<TEvent>,
    handler: (events: TEvent[], ledgerSequence: number) => Promise<void>,
  ): Promise<{
    processed: boolean;
    skippedReason?: 'STALE_OR_DUPLICATE_LEDGER';
    lastLedgerSequence: number;
  }> {
    const normalizedKey = streamKey.trim();
    if (!normalizedKey) {
      throw new Error('streamKey must be a non-empty string');
    }
    if (!Number.isInteger(batch.ledgerSequence) || batch.ledgerSequence < 0) {
      throw new Error(`Invalid ledgerSequence: ${batch.ledgerSequence}`);
    }

    return this.store.runInTransaction(async (tx) => {
      const current = await tx.findCheckpoint(normalizedKey);
      if (current && batch.ledgerSequence <= current.lastLedgerSequence) {
        return {
          processed: false,
          skippedReason: 'STALE_OR_DUPLICATE_LEDGER' as const,
          lastLedgerSequence: current.lastLedgerSequence,
        };
      }

      await handler(batch.events, batch.ledgerSequence);
      const saved = await tx.upsertCheckpoint(normalizedKey, batch.ledgerSequence);

      return {
        processed: true,
        lastLedgerSequence: saved.lastLedgerSequence,
      };
    });
  }

  async getCheckpoint(streamKey: string): Promise<LedgerCheckpointRecord | null> {
    return this.store.findCheckpoint(streamKey.trim());
  }
}
