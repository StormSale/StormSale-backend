export const STROOPS_PER_XLM = 10_000_000;

export interface ScValTypedField {
  type?: 'u32' | 'i128' | 'address' | 'symbol' | 'string';
  value: unknown;
}

export interface RawSorobanCampaignEvent {
  topic: string[];
  value: Record<string, unknown>;
  txHash?: string;
}

export interface CampaignCreatedEvent {
  type: 'campaign_created';
  onChainId: string;
  advertiserAddress: string;
  budgetStroops: bigint;
  budgetXlm: number;
  audience: 'B2B' | 'B2C';
  title?: string;
  description?: string;
  tags?: string;
  txHash?: string;
}

export interface CampaignFundedEvent {
  type: 'campaign_funded';
  onChainId: string;
  funderAddress?: string;
  addedBudgetStroops: bigint;
  addedBudgetXlm: number;
  txHash?: string;
}

export interface OperatorUpdatedEvent {
  type: 'operator_updated';
  onChainId: string;
  operatorAddress: string;
  authorized: boolean;
  txHash?: string;
}

export type ParsedCampaignEvent =
  | CampaignCreatedEvent
  | CampaignFundedEvent
  | OperatorUpdatedEvent;

export function unwrapScVal(input: unknown): unknown {
  if (
    typeof input === 'object' &&
    input !== null &&
    'value' in input &&
    Object.keys(input as Record<string, unknown>).length <= 2
  ) {
    return (input as ScValTypedField).value;
  }
  return input;
}

export function decodeScValU32(input: unknown, fieldName: string): string {
  const raw = unwrapScVal(input);
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
    return String(raw);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  throw new Error(`Invalid ScVal u32 for ${fieldName}: ${String(raw)}`);
}

export function decodeScValI128Stroops(input: unknown): { stroops: bigint; xlm: number } {
  const raw = unwrapScVal(input);
  if (typeof raw === 'bigint') {
    return { stroops: raw, xlm: Number(raw) / STROOPS_PER_XLM };
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const stroops = BigInt(Math.trunc(raw));
    return { stroops, xlm: Number(stroops) / STROOPS_PER_XLM };
  }
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) {
    const stroops = BigInt(raw.trim());
    return { stroops, xlm: Number(stroops) / STROOPS_PER_XLM };
  }
  throw new Error(`Invalid ScVal i128 Stroops value: ${String(raw)}`);
}

export function decodeScValAddress(input: unknown, fieldName: string): string {
  const raw = unwrapScVal(input);
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  throw new Error(`Invalid ScVal address for ${fieldName}`);
}

export function decodeScValAudience(input: unknown): 'B2B' | 'B2C' {
  const raw = unwrapScVal(input);
  const sym = typeof raw === 'string' ? raw.trim().toUpperCase() : 'B2C';
  return sym === 'B2B' ? 'B2B' : 'B2C';
}

export function parseSorobanCampaignEvent(
  event: RawSorobanCampaignEvent,
): ParsedCampaignEvent | null {
  const topic = (event.topic[0] ?? '').trim().toLowerCase();

  if (topic === 'campaign_created') {
    const onChainId = decodeScValU32(
      event.value.onChainId ?? event.value.on_chain_id ?? event.value.campaignId,
      'onChainId',
    );
    const advertiserAddress = decodeScValAddress(
      event.value.advertiser ?? event.value.advertiserAddress,
      'advertiser',
    );
    const budget = decodeScValI128Stroops(event.value.budget ?? 0);
    const audience = decodeScValAudience(event.value.audience);
    const rawTitle = unwrapScVal(event.value.title);
    const rawDesc = unwrapScVal(event.value.description);
    const rawTags = unwrapScVal(event.value.tags);

    return {
      type: 'campaign_created',
      onChainId,
      advertiserAddress,
      budgetStroops: budget.stroops,
      budgetXlm: budget.xlm,
      audience,
      title: typeof rawTitle === 'string' ? rawTitle : undefined,
      description: typeof rawDesc === 'string' ? rawDesc : undefined,
      tags: typeof rawTags === 'string' ? rawTags : undefined,
      txHash: event.txHash,
    };
  }

  if (topic === 'campaign_funded') {
    const onChainId = decodeScValU32(
      event.value.onChainId ?? event.value.on_chain_id ?? event.value.campaignId,
      'onChainId',
    );
    const amount = decodeScValI128Stroops(
      event.value.amount ?? event.value.budget ?? event.value.addedBudget ?? 0,
    );
    const rawFunder = unwrapScVal(event.value.funder ?? event.value.advertiser);

    return {
      type: 'campaign_funded',
      onChainId,
      funderAddress: typeof rawFunder === 'string' ? rawFunder.trim() : undefined,
      addedBudgetStroops: amount.stroops,
      addedBudgetXlm: amount.xlm,
      txHash: event.txHash,
    };
  }

  if (topic === 'operator_updated') {
    const onChainId = decodeScValU32(
      event.value.onChainId ?? event.value.on_chain_id ?? event.value.campaignId,
      'onChainId',
    );
    const operatorAddress = decodeScValAddress(
      event.value.operator ?? event.value.operatorAddress,
      'operator',
    );
    const rawAuth = unwrapScVal(event.value.authorized ?? event.value.isAuthorized ?? true);

    return {
      type: 'operator_updated',
      onChainId,
      operatorAddress,
      authorized: Boolean(rawAuth),
      txHash: event.txHash,
    };
  }

  return null;
}
