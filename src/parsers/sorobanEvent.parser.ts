export const STROOPS_PER_XLM = 10_000_000;

export interface RawSorobanEvent {
  txHash: string;
  eventIndex?: number;
  topics: unknown[];
  value: Record<string, unknown> | unknown[];
  ledgerClosedAt?: string;
}

export interface CampaignCreatedEvent {
  type: 'campaign_created';
  txHash: string;
  eventIndex: number;
  onChainId: string;
  advertiser: string;
  budgetStroops: bigint;
  budgetXlm: number;
  audience: 'B2B' | 'B2C';
  title?: string;
  description?: string;
}

export interface CampaignFundedEvent {
  type: 'campaign_funded';
  txHash: string;
  eventIndex: number;
  onChainId: string;
  funder: string;
  amountStroops: bigint;
  amountXlm: number;
}

export interface OperatorUpdatedEvent {
  type: 'operator_updated';
  txHash: string;
  eventIndex: number;
  onChainId: string;
  operator: string;
  role: string;
  active: boolean;
}

export type ParsedCampaignSorobanEvent =
  | CampaignCreatedEvent
  | CampaignFundedEvent
  | OperatorUpdatedEvent;

export function decodeScVal(input: unknown): unknown {
  if (input === null || input === undefined) return input;
  if (typeof input !== 'object') return input;

  const obj = input as Record<string, unknown>;
  if ('sym' in obj) return String(obj.sym);
  if ('symbol' in obj) return String(obj.symbol);
  if ('str' in obj) return String(obj.str);
  if ('string' in obj) return String(obj.string);
  if ('address' in obj) return String(obj.address);
  if ('u32' in obj) return Number(obj.u32);
  if ('u64' in obj) return BigInt(String(obj.u64));
  if ('i128' in obj) return BigInt(String(obj.i128));
  if ('bool' in obj) return Boolean(obj.bool);
  if ('value' in obj && Object.keys(obj).length <= 2) return decodeScVal(obj.value);
  return obj;
}

export function stroopsToXlm(stroops: bigint): number {
  return Number(stroops) / STROOPS_PER_XLM;
}

function toBigIntStroops(val: unknown): bigint {
  const decoded = decodeScVal(val);
  if (typeof decoded === 'bigint') return decoded;
  if (typeof decoded === 'number') return BigInt(Math.trunc(decoded));
  if (typeof decoded === 'string' && /^-?\d+$/.test(decoded.trim())) {
    return BigInt(decoded.trim());
  }
  throw new Error(`Invalid i128 stroops value: ${String(val)}`);
}

function readField(payload: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) {
    if (k in payload && payload[k] !== undefined) {
      return decodeScVal(payload[k]);
    }
  }
  return undefined;
}

export function parseCampaignSorobanEvent(raw: RawSorobanEvent): ParsedCampaignSorobanEvent | null {
  if (!raw.topics || raw.topics.length === 0) return null;
  const topic = String(decodeScVal(raw.topics[0]));
  const eventIndex = raw.eventIndex ?? 0;
  const payload = (Array.isArray(raw.value) ? {} : raw.value || {}) as Record<string, unknown>;

  if (topic === 'campaign_created') {
    const onChainId = String(readField(payload, 'onChainId', 'on_chain_id', 'campaign_id', 'id') ?? '');
    const advertiser = String(readField(payload, 'advertiser', 'advertiser_address') ?? '');
    if (!onChainId || !advertiser) {
      throw new Error('campaign_created event missing onChainId or advertiser');
    }
    const budgetStroops = toBigIntStroops(payload.budget ?? payload.budget_stroops ?? 0);
    const rawAudience = String(readField(payload, 'audience') ?? 'B2C').toUpperCase();
    const audience: 'B2B' | 'B2C' = rawAudience === 'B2B' ? 'B2B' : 'B2C';
    return {
      type: 'campaign_created',
      txHash: raw.txHash,
      eventIndex,
      onChainId,
      advertiser,
      budgetStroops,
      budgetXlm: stroopsToXlm(budgetStroops),
      audience,
      title: readField(payload, 'title') as string | undefined,
      description: readField(payload, 'description') as string | undefined,
    };
  }

  if (topic === 'campaign_funded') {
    const onChainId = String(readField(payload, 'onChainId', 'on_chain_id', 'campaign_id', 'id') ?? '');
    if (!onChainId) {
      throw new Error('campaign_funded event missing onChainId');
    }
    const funder = String(readField(payload, 'funder', 'advertiser', 'sender') ?? '');
    const amountStroops = toBigIntStroops(payload.amount ?? payload.budget ?? payload.amount_stroops ?? 0);
    return {
      type: 'campaign_funded',
      txHash: raw.txHash,
      eventIndex,
      onChainId,
      funder,
      amountStroops,
      amountXlm: stroopsToXlm(amountStroops),
    };
  }

  if (topic === 'operator_updated') {
    const onChainId = String(readField(payload, 'onChainId', 'on_chain_id', 'campaign_id', 'id') ?? '');
    const operator = String(readField(payload, 'operator', 'operator_address', 'wallet') ?? '');
    if (!onChainId || !operator) {
      throw new Error('operator_updated event missing onChainId or operator');
    }
    const role = String(readField(payload, 'role') ?? 'OPERATOR');
    const activeVal = readField(payload, 'active');
    const active = activeVal === undefined ? true : Boolean(activeVal);
    return {
      type: 'operator_updated',
      txHash: raw.txHash,
      eventIndex,
      onChainId,
      operator,
      role,
      active,
    };
  }

  return null;
}
