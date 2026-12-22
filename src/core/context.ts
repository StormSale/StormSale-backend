import type { AppConfig } from '../config/env';
import type { ChainReader, OnChainAdminCache } from '../stellar/chain';
import type { Db } from './db';

/** Everything a module needs, injected once so tests can swap the chain or the HTTP client. */
export interface AppContext {
  config: AppConfig;
  db: Db;
  chain: ChainReader;
  /** Cached "holds the contract Admin role?" lookups (platform admin = env list or this). */
  adminRoles: OnChainAdminCache;
  /** Outbound HTTP for webhook delivery (injectable for tests). */
  fetch: typeof fetch;
}
