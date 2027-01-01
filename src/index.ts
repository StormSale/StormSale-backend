import 'dotenv/config';
import { createApp } from './app';
import { loadConfig } from './config/env';
import { createPrismaClient } from './core/db';
import { createPolarGateway } from './modules/payments/polar';
import { PaymentsService } from './modules/payments/payments.service';
import { createChainReader, OnChainAdminCache } from './stellar/chain';
import { createTreasury } from './stellar/treasury';

async function main() {
  const config = loadConfig();
  if (process.env.SOROBAN_CONTRACT_ID && !config.stellar.contractId) {
    console.warn('[config] SOROBAN_CONTRACT_ID is set but ignored; the variable is STORMSALE_CONTRACT_ID');
  }

  const db = createPrismaClient(config.databaseUrl);
  await db.$connect(); // fail fast on a bad DATABASE_URL

  const chain = createChainReader(config.stellar);
  const adminRoles = new OnChainAdminCache(chain, config.auth.adminRoleCacheSeconds * 1000);
  const polar = createPolarGateway(config);
  const treasury = createTreasury(config);
  const ctx = { config, db, chain, adminRoles, polar, treasury, fetch: globalThis.fetch };
  const app = createApp(ctx);

  // Card top-ups: retry deliveries a crash or outage interrupted, and expire stale checkouts.
  let sweeper: NodeJS.Timeout | null = null;
  if (config.payments.enabled) {
    const payments = new PaymentsService(ctx);
    sweeper = setInterval(() => {
      payments.sweep().catch((err) => console.error('[payments] sweep failed:', err instanceof Error ? err.message : err));
    }, 60_000);
    sweeper.unref();
  }

  const server = app.listen(config.port, () => {
    console.log(
      `StormSale backend listening on :${config.port} (${config.nodeEnv}, ${config.stellar.network}, ` +
        `contract ${config.stellar.contractId ?? 'not configured'}, passkey RP ${config.webauthn.rpId || 'unset'}, ` +
        `card top-ups ${config.payments.enabled ? `on (${config.payments.polar.environment}, treasury ${treasury.publicKey})` : 'off'})`,
    );
  });

  const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
    if (sweeper) clearInterval(sweeper);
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
