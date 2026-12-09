export const STROOPS_PER_XLM = 10_000_000;
export const SECONDS_PER_LEDGER = 5;

export interface RawSorobanEvent {
  txHash: string;
  eventIndex?: number;
  topics: unknown[];
  value: Record<string, unknown>;
}

export interface EscrowRefundedEvent {
  type: 'escrow_refunded';
  txHash: string;
  eventIndex: number;
  onChainId: string;
  advertiser: string;
  refundedStroops: bigint;
  refundedXlm: number;
}

export interface CampaignTtlExtendedEvent {
  type: 'ttl_extended';
  txHash: string;
  eventIndex: number;
  onChainId: string;
  newTtlLedgers: number;
  expiresAt: Date;
}

export type ParsedLifecycleSorobanEvent = EscrowRefundedEvent | CampaignTtlExtendedEvent;

function decodeScVal(input: unknown): unknown {
  if (input === null || input === undefined || typeof input !== 'object') return input;
  const obj = input as Record<string, unknown>;
  if ('sym' in obj) return String(obj.sym);
  if ('symbol' in obj) return String(obj.symbol);
  if ('address' in obj) return String(obj.address);
  if ('u32' in obj) return Number(obj.u32);
  if ('u64' in obj) return Number(obj.u64);
  if ('i128' in obj) return BigInt(String(obj.i128));
  if ('value' in obj && Object.keys(obj).length <= 2) return decodeScVal(obj.value);
  return obj;
}

function toStroops(v: unknown): bigint {
  const d = decodeScVal(v);
  if (typeof d === 'bigint') return d;
  if (typeof d === 'number') return BigInt(Math.trunc(d));
  if (typeof d === 'string' && /^-?\d+$/.test(d.trim())) return BigInt(d.trim());
  throw new Error(`Invalid i128 stroops value: ${String(v)}`);
}

export function parseLifecycleSorobanEvent(
  raw: RawSorobanEvent,
  nowMs: number = Date.now()
): ParsedLifecycleSorobanEvent | null {
  if (!raw.topics || raw.topics.length === 0) return null;
  const topic = String(decodeScVal(raw.topics[0]));
  const eventIndex = raw.eventIndex ?? 0;
  const v = raw.value || {};

  if (topic === 'escrow_refunded') {
    const onChainId = String(decodeScVal(v.onChainId ?? v.on_chain_id ?? v.campaign_id ?? ''));
    if (!onChainId) throw new Error('escrow_refunded event missing onChainId');
    const advertiser = String(decodeScVal(v.advertiser ?? v.recipient ?? ''));
    const refundedStroops = toStroops(v.amount ?? v.refundedAmount ?? v.refunded_amount ?? 0);
    return {
      type: 'escrow_refunded',
      txHash: raw.txHash,
      eventIndex,
      onChainId,
      advertiser,
      refundedStroops,
      refundedXlm: Number(refundedStroops) / STROOPS_PER_XLM,
    };
  }

  if (topic === 'ttl_extended' || topic === 'campaign_ttl_extended') {
    const onChainId = String(decodeScVal(v.onChainId ?? v.on_chain_id ?? v.campaign_id ?? ''));
    if (!onChainId) throw new Error('ttl_extended event missing onChainId');
    const newTtlLedgers = Number(decodeScVal(v.newTtlLedgers ?? v.extend_to ?? v.ledgers ?? 0));
    const expiresAtRaw = decodeScVal(v.expiresAt ?? v.onChainTtlExpiresAt);
    const expiresAt = expiresAtRaw
      ? new Date(String(expiresAtRaw))
      : new Date(nowMs + newTtlLedgers * SECONDS_PER_LEDGER * 1000);
    return {
      type: 'ttl_extended',
      txHash: raw.txHash,
      eventIndex,
      onChainId,
      newTtlLedgers,
      expiresAt,
    };
  }

  return null;
}
