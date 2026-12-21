import type { RequestHandler } from 'express';
import type { AppContext } from '../../core/context';

/** Liveness + readiness: 200 only when the database answers. */
export function healthHandler(ctx: AppContext): RequestHandler {
  return async (_req, res) => {
    let database: 'up' | 'down' = 'up';
    try {
      await ctx.db.$queryRaw`SELECT 1`;
    } catch {
      database = 'down';
    }
    res.status(database === 'up' ? 200 : 503).json({
      status: database === 'up' ? 'ok' : 'degraded',
      database,
      network: ctx.config.stellar.network,
      contractConfigured: ctx.chain.configured,
      timestamp: new Date().toISOString(),
    });
  };
}
