import 'dotenv/config';
import { createApp } from './app';
import { loadConfig } from './config/env';
import { createPrismaClient } from './core/db';
import { createChainReader, OnChainAdminCache } from './stellar/chain';

async function main() {
  const config = loadConfig();
  if (process.env.SOROBAN_CONTRACT_ID && !config.stellar.contractId) {
    console.warn('[config] SOROBAN_CONTRACT_ID is set but ignored; the variable is STORMSALE_CONTRACT_ID');
  }

  const db = createPrismaClient(config.databaseUrl);
  await db.$connect(); // fail fast on a bad DATABASE_URL

  const chain = createChainReader(config.stellar);
  const adminRoles = new OnChainAdminCache(chain, config.auth.adminRoleCacheSeconds * 1000);
  const app = createApp({ config, db, chain, adminRoles, fetch: globalThis.fetch });

  const server = app.listen(config.port, () => {
    console.log(
      `StormSale backend listening on :${config.port} (${config.nodeEnv}, ${config.stellar.network}, ` +
        `contract ${config.stellar.contractId ?? 'not configured'}, passkey RP ${config.webauthn.rpId || 'unset'})`,
    );
  });

  const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
    server.close(async () => {
      await db.$disconnect();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
