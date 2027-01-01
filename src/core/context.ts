import type { AppConfig } from '../config/env';
import type { ChainReader, OnChainAdminCache } from '../stellar/chain';
import type { PolarGateway } from '../modules/payments/polar';
import type { Treasury } from '../stellar/treasury';
import type { Db } from './db';

/** Everything a module needs, injected once so tests can swap the chain or the HTTP client. */
export interface AppContext {
  config: AppConfig;
  db: Db;
  chain: ChainReader;
  /** Cached "holds the contract Admin role?" lookups (platform admin = env list or this). */
  adminRoles: OnChainAdminCache;
  /** Card checkout provider (Polar.sh); tests replace checkout creation. */
  polar: PolarGateway;
  /** Platform account that delivers card-purchased USDC/XLM. */
  treasury: Treasury;
  /** Outbound HTTP for webhook delivery (injectable for tests). */
  fetch: typeof fetch;
}
