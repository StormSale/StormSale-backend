import { PrismaClient } from '@prisma/client';

/**
 * Creates the one real database client. There is deliberately no in-memory
 * fallback: a missing or wrong DATABASE_URL must fail loudly at startup instead
 * of silently serving data that disappears on restart.
 */
export function createPrismaClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({ datasources: { db: { url: databaseUrl } } });
}

export type Db = PrismaClient;
