export const STROOPS_PER_XLM = 10_000_000;
export const SECONDS_PER_LEDGER = 5;

export interface RawSorobanEvent {
  topic: string[];
  value: Record<string, unknown>;
  ledger?: number;
  ledgerClosedAt?: string;
  txHash?: string;
}

export interface EscrowRefundedEvent {
  type: 'escrow_refunded';
  onChainId: string;
  advertiserAddress?: string;
  refundedAmountStroops: bigint;
  refundedAmountXlm: number;
  status: 'REFUNDED' | 'COMPLETED';
  txHash?: string;
}

export interface CampaignTtlExtendedEvent {
  type: 'ttl_extended';
  onChainId: string;
  extendToLedger?: number;
  expiresAt: Date;
  txHash?: string;
}

export type ParsedLifecycleEvent = EscrowRefundedEvent | CampaignTtlExtendedEvent;

export function stroopsToXlm(value: unknown): { stroops: bigint; xlm: number } {
  if (typeof value === 'bigint') {
    return { stroops: value, xlm: Number(value) / STROOPS_PER_XLM };
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const stroops = BigInt(Math.trunc(value));
    return { stroops, xlm: Number(stroops) / STROOPS_PER_XLM };
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const stroops = BigInt(value.trim());
    return { stroops, xlm: Number(stroops) / STROOPS_PER_XLM };
  }
  throw new Error(`Invalid i128 Stroops value: ${String(value)}`);
}

function extractOnChainId(value: Record<string, unknown>): string {
  const raw = value.onChainId ?? value.on_chain_id ?? value.campaignId ?? value.campaign_id;
  if (raw === undefined || raw === null || String(raw).trim().length === 0) {
    throw new Error('Soroban lifecycle event is missing onChainId');
  }
  return String(raw).trim();
}

export function parseEscrowRefundedEvent(event: RawSorobanEvent): EscrowRefundedEvent {
  const onChainId = extractOnChainId(event.value);
  const rawAmount =
    event.value.refundedAmount ??
    event.value.refunded_amount ??
    event.value.amount ??
    0;
  const { stroops, xlm } = stroopsToXlm(rawAmount);
  const rawStatus = typeof event.value.status === 'string' ? event.value.status.toUpperCase() : '';
  const status: 'REFUNDED' | 'COMPLETED' = rawStatus === 'COMPLETED' ? 'COMPLETED' : 'REFUNDED';
  const advertiser = event.value.advertiser ?? event.value.advertiserAddress;

  return {
    type: 'escrow_refunded',
    onChainId,
    advertiserAddress: typeof advertiser === 'string' ? advertiser.trim() : undefined,
    refundedAmountStroops: stroops,
    refundedAmountXlm: xlm,
    status,
    txHash: event.txHash,
  };
}

export function parseCampaignTtlExtendedEvent(event: RawSorobanEvent): CampaignTtlExtendedEvent {
  const onChainId = extractOnChainId(event.value);

  const rawExpiresAt = event.value.expiresAt ?? event.value.expires_at ?? event.value.onChainTtlExpiresAt;
  const rawExtendTo = event.value.extendToLedger ?? event.value.extend_to_ledger ?? event.value.newTtlLedger;
  const extendToLedger =
    typeof rawExtendTo === 'number'
      ? rawExtendTo
      : typeof rawExtendTo === 'string' && /^\d+$/.test(rawExtendTo.trim())
        ? Number(rawExtendTo.trim())
        : undefined;

  let expiresAt: Date;
  if (rawExpiresAt instanceof Date) {
    expiresAt = rawExpiresAt;
  } else if (typeof rawExpiresAt === 'number' && Number.isFinite(rawExpiresAt)) {
    expiresAt = new Date(rawExpiresAt > 1e12 ? rawExpiresAt : rawExpiresAt * 1000);
  } else if (typeof rawExpiresAt === 'string' && !Number.isNaN(Date.parse(rawExpiresAt))) {
    expiresAt = new Date(rawExpiresAt);
  } else if (extendToLedger !== undefined) {
    const baseMs = event.ledgerClosedAt ? Date.parse(event.ledgerClosedAt) : Date.now();
    const currentLedger = event.ledger ?? 0;
    const deltaLedgers = Math.max(0, extendToLedger - currentLedger);
    expiresAt = new Date(baseMs + deltaLedgers * SECONDS_PER_LEDGER * 1000);
  } else {
    throw new Error('Soroban ttl_extended event requires expiresAt or extendToLedger');
  }

  return {
    type: 'ttl_extended',
    onChainId,
    extendToLedger,
    expiresAt,
    txHash: event.txHash,
  };
}

export function parseSorobanLifecycleEvent(event: RawSorobanEvent): ParsedLifecycleEvent | null {
  const primaryTopic = (event.topic[0] ?? '').trim().toLowerCase();
  if (primaryTopic === 'escrow_refunded') {
    return parseEscrowRefundedEvent(event);
  }
  if (primaryTopic === 'ttl_extended' || primaryTopic === 'campaign_ttl_extended') {
    return parseCampaignTtlExtendedEvent(event);
  }
  return null;
}
