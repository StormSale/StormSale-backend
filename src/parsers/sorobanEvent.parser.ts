export const STROOPS_PER_XLM = 10_000_000;

export interface RawSorobanEvent {
  txHash: string;
  eventIndex?: number;
  topics: unknown[];
  value: Record<string, unknown>;
}

export interface ConversionLoggedEvent {
  type: 'conversion_logged';
  txHash: string;
  eventIndex: number;
  onChainId: string;
  affiliateAddress: string;
  saleAmountStroops: bigint;
  saleAmountXlm: number;
  directCommissionStroops: bigint;
  directCommissionXlm: number;
  overrideCommissionStroops: bigint;
  overrideCommissionXlm: number;
}

export interface CommissionPaidEvent {
  type: 'commission_paid';
  txHash: string;
  eventIndex: number;
  onChainId: string;
  affiliateAddress: string;
  payoutAmountStroops: bigint;
  payoutAmountXlm: number;
}

export type ParsedConversionSorobanEvent = ConversionLoggedEvent | CommissionPaidEvent;

function decodeScVal(input: unknown): unknown {
  if (input === null || input === undefined || typeof input !== 'object') return input;
  const obj = input as Record<string, unknown>;
  if ('sym' in obj) return String(obj.sym);
  if ('symbol' in obj) return String(obj.symbol);
  if ('address' in obj) return String(obj.address);
  if ('u32' in obj) return Number(obj.u32);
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

export function stroopsToXlm(stroops: bigint): number {
  return Number(stroops) / STROOPS_PER_XLM;
}

export function parseConversionSorobanEvent(raw: RawSorobanEvent): ParsedConversionSorobanEvent | null {
  if (!raw.topics || raw.topics.length === 0) return null;
  const topic = String(decodeScVal(raw.topics[0]));
  const eventIndex = raw.eventIndex ?? 0;
  const v = raw.value || {};

  if (topic === 'conversion_logged') {
    const onChainId = String(decodeScVal(v.onChainId ?? v.on_chain_id ?? v.campaign_id ?? ''));
    const affiliateAddress = String(decodeScVal(v.affiliateAddress ?? v.affiliate_address ?? v.affiliate ?? ''));
    if (!onChainId || !affiliateAddress) {
      throw new Error('conversion_logged event missing onChainId or affiliateAddress');
    }
    const saleAmountStroops = toStroops(v.saleAmount ?? v.sale_amount ?? 0);
    const directCommissionStroops = toStroops(v.directCommission ?? v.direct_commission ?? 0);
    const overrideCommissionStroops = toStroops(v.overrideCommission ?? v.override_commission ?? 0);
    return {
      type: 'conversion_logged',
      txHash: raw.txHash,
      eventIndex,
      onChainId,
      affiliateAddress,
      saleAmountStroops,
      saleAmountXlm: stroopsToXlm(saleAmountStroops),
      directCommissionStroops,
      directCommissionXlm: stroopsToXlm(directCommissionStroops),
      overrideCommissionStroops,
      overrideCommissionXlm: stroopsToXlm(overrideCommissionStroops),
    };
  }

  if (topic === 'commission_paid') {
    const onChainId = String(decodeScVal(v.onChainId ?? v.on_chain_id ?? v.campaign_id ?? ''));
    const affiliateAddress = String(decodeScVal(v.affiliateAddress ?? v.affiliate_address ?? v.recipient ?? ''));
    if (!onChainId || !affiliateAddress) {
      throw new Error('commission_paid event missing onChainId or affiliateAddress');
    }
    const payoutAmountStroops = toStroops(v.payoutAmount ?? v.amount ?? v.commission ?? 0);
    return {
      type: 'commission_paid',
      txHash: raw.txHash,
      eventIndex,
      onChainId,
      affiliateAddress,
      payoutAmountStroops,
      payoutAmountXlm: stroopsToXlm(payoutAmountStroops),
    };
  }

  return null;
}
