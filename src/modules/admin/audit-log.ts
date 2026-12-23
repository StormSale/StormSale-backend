import type { AppContext } from '../../core/context';

/**
 * Admin actions recorded in the server-side audit log.
 *  - Server-side actions (e.g. AFFILIATE_PAUSE) are written by the route that performs them.
 *  - Contract actions (pause, roles, admin transfer, sale audit) are signed in the
 *    admin's browser; the dashboard records them here with their transaction hash,
 *    which anyone can check on a Stellar explorer.
 */
export const CONTRACT_ACTIONS = [
  'CONTRACT_PAUSE',
  'CONTRACT_UNPAUSE',
  'ROLE_GRANT',
  'ROLE_REVOKE',
  'ADMIN_TRANSFER',
  'SALE_AUDIT',
] as const;
export const SERVER_ACTIONS = [
  'AFFILIATE_PAUSE',
  'AFFILIATE_UNPAUSE',
  'FRAUD_EVAL',
  'PAYMENT_RETRY',
  'PAYMENT_REFUNDED_AFTER_DELIVERY',
] as const;
export type AdminAction = (typeof CONTRACT_ACTIONS)[number] | (typeof SERVER_ACTIONS)[number];

export async function recordAdminAction(
  ctx: AppContext,
  entry: {
    actor: string;
    action: AdminAction;
    target?: string | null;
    reason?: string | null;
    txHash?: string | null;
    metadata?: Record<string, unknown>;
  },
) {
  return ctx.db.adminAuditLog.create({
    data: {
      actor: entry.actor,
      action: entry.action,
      target: entry.target ?? null,
      reason: entry.reason ?? null,
      txHash: entry.txHash ?? null,
      metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
    },
  });
}
