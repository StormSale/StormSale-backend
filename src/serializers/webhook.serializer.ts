export const DEFAULT_WEBHOOK_API_VERSION = '2026-11-01';
export const WEBHOOK_VERSION_HEADER = 'StormSale-Version';

export const SUPPORTED_WEBHOOK_API_VERSIONS = [
  '2026-11-01',
  '2026-12-01'
] as const;

export type WebhookApiVersion = (typeof SUPPORTED_WEBHOOK_API_VERSIONS)[number];

export interface WebhookEventDomainInput {
  id: string;
  event: string;
  webhookId: string;
  organizationId: string;
  timestampMs: number;
  data: Record<string, unknown>;
}

export interface SerializedWebhookEnvelope {
  apiVersion: WebhookApiVersion;
  headers: Record<string, string>;
  payload: Record<string, unknown>;
}

export type WebhookPayloadSerializer = (
  input: WebhookEventDomainInput
) => Record<string, unknown>;

export function isSupportedWebhookApiVersion(
  version: string
): version is WebhookApiVersion {
  return (SUPPORTED_WEBHOOK_API_VERSIONS as readonly string[]).includes(version);
}

const serializeV20261101: WebhookPayloadSerializer = (input) => ({
  id: input.id,
  event: input.event,
  api_version: '2026-11-01',
  webhookId: input.webhookId,
  organizationId: input.organizationId,
  timestamp: input.timestampMs,
  data: input.data
});

const serializeV20261201: WebhookPayloadSerializer = (input) => ({
  id: input.id,
  type: input.event,
  apiVersion: '2026-12-01',
  createdAt: new Date(input.timestampMs).toISOString(),
  meta: {
    webhookId: input.webhookId,
    organizationId: input.organizationId
  },
  data: {
    object: input.data
  }
});

const SERIALIZER_REGISTRY: Record<WebhookApiVersion, WebhookPayloadSerializer> = {
  '2026-11-01': serializeV20261101,
  '2026-12-01': serializeV20261201
};

export function createWebhookPayloadSerializer(
  apiVersion: string = DEFAULT_WEBHOOK_API_VERSION
): { version: WebhookApiVersion; serialize: WebhookPayloadSerializer } {
  const resolved = apiVersion || DEFAULT_WEBHOOK_API_VERSION;
  if (!isSupportedWebhookApiVersion(resolved)) {
    throw new Error(
      `Unsupported webhook apiVersion "${resolved}". Supported versions: ${SUPPORTED_WEBHOOK_API_VERSIONS.join(', ')}`
    );
  }
  return {
    version: resolved,
    serialize: SERIALIZER_REGISTRY[resolved]
  };
}

export function buildVersionedWebhookDelivery(
  input: WebhookEventDomainInput,
  apiVersion: string = DEFAULT_WEBHOOK_API_VERSION
): SerializedWebhookEnvelope {
  const { version, serialize } = createWebhookPayloadSerializer(apiVersion);
  return {
    apiVersion: version,
    headers: {
      [WEBHOOK_VERSION_HEADER]: version
    },
    payload: serialize(input)
  };
}
