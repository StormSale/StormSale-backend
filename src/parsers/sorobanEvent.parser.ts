export const STROOPS_PER_XLM = 10_000_000;

export interface RawSorobanEvent {
  topic: string[];
  value: Record<string, unknown>;
  txHash?: string;
}

export interface ConversionLoggedEvent {
  type: 'conversion_logged';
  onChainId: string;
  affiliateAddress: string;
  saleAmountStroops: bigint;
  saleAmountXlm: number;
  directCommissionStroops: bigint;
  directCommissionXlm: number;
  overrideCommissionStroops: bigint;
  overrideCommissionXlm: number;
  txHash?: string;
}

export interface CommissionPaidEvent {
  type: 'commission_paid';
  onChainId: string;
  affiliateAddress: string;
  amountStroops: bigint;
  amountXlm: number;
  isOverride: boolean;
  txHash?: string;
}

export type ParsedConversionEvent = ConversionLoggedEvent | CommissionPaidEvent;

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

function requireStringField(
  value: Record<string, unknown>,
  keys: string[],
  label: string,
): string {
  for (const key of keys) {
    const raw = value[key];
    if (raw !== undefined && raw !== null && String(raw).trim().length > 0) {
      return String(raw).trim();
    }
  }
  throw new Error(`Soroban event is missing required field: ${label}`);
}

export function parseConversionLoggedEvent(event: RawSorobanEvent): ConversionLoggedEvent {
  const onChainId = requireStringField(
    event.value,
    ['onChainId', 'on_chain_id', 'campaignId', 'campaign_id'],
    'onChainId',
  );
  const affiliateAddress = requireStringField(
    event.value,
    ['affiliateAddress', 'affiliate_address', 'affiliate'],
    'affiliateAddress',
  ).toLowerCase();

  const sale = stroopsToXlm(event.value.saleAmount ?? event.value.sale_amount ?? 0);
  const direct = stroopsToXlm(
    event.value.directCommission ?? event.value.direct_commission ?? 0,
  );
  const override = stroopsToXlm(
    event.value.overrideCommission ?? event.value.override_commission ?? 0,
  );

  return {
    type: 'conversion_logged',
    onChainId,
    affiliateAddress,
    saleAmountStroops: sale.stroops,
    saleAmountXlm: sale.xlm,
    directCommissionStroops: direct.stroops,
    directCommissionXlm: direct.xlm,
    overrideCommissionStroops: override.stroops,
    overrideCommissionXlm: override.xlm,
    txHash: event.txHash,
  };
}

export function parseCommissionPaidEvent(event: RawSorobanEvent): CommissionPaidEvent {
  const onChainId = requireStringField(
    event.value,
    ['onChainId', 'on_chain_id', 'campaignId', 'campaign_id'],
    'onChainId',
  );
  const affiliateAddress = requireStringField(
    event.value,
    ['affiliateAddress', 'affiliate_address', 'recipient'],
    'affiliateAddress',
  ).toLowerCase();
  const amount = stroopsToXlm(event.value.amount ?? event.value.commissionAmount ?? 0);
  const isOverride = Boolean(event.value.isOverride ?? event.value.is_override ?? false);

  return {
    type: 'commission_paid',
    onChainId,
    affiliateAddress,
    amountStroops: amount.stroops,
    amountXlm: amount.xlm,
    isOverride,
    txHash: event.txHash,
  };
}

export function parseSorobanConversionEvent(
  event: RawSorobanEvent,
): ParsedConversionEvent | null {
  const primaryTopic = (event.topic[0] ?? '').trim().toLowerCase();
  if (primaryTopic === 'conversion_logged') {
    return parseConversionLoggedEvent(event);
  }
  if (primaryTopic === 'commission_paid') {
    return parseCommissionPaidEvent(event);
  }
  return null;
}
