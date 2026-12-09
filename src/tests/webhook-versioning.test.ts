import assert from 'node:assert/strict';
import {
  DEFAULT_WEBHOOK_API_VERSION,
  WEBHOOK_VERSION_HEADER,
  buildVersionedWebhookDelivery,
  createWebhookPayloadSerializer,
  isSupportedWebhookApiVersion
} from '../serializers/webhook.serializer';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const sampleInput = {
  id: 'evt_12345',
  event: 'conversion.created',
  webhookId: 'wh_1',
  organizationId: 'org_1',
  timestampMs: Date.UTC(2026, 11, 9, 12, 0, 0),
  data: { amount: 50, currency: 'XLM' }
};

test('defaults to 2026-11-01 schema and sets StormSale-Version header', () => {
  assert.equal(DEFAULT_WEBHOOK_API_VERSION, '2026-11-01');
  const env = buildVersionedWebhookDelivery(sampleInput);
  assert.equal(env.apiVersion, '2026-11-01');
  assert.equal(env.headers[WEBHOOK_VERSION_HEADER], '2026-11-01');
  assert.equal(env.payload.event, 'conversion.created');
  assert.equal(env.payload.api_version, '2026-11-01');
  assert.equal(env.payload.timestamp, sampleInput.timestampMs);
});

test('renders 2026-12-01 structured schema with ISO timestamp and meta block', () => {
  const env = buildVersionedWebhookDelivery(sampleInput, '2026-12-01');
  assert.equal(env.apiVersion, '2026-12-01');
  assert.equal(env.headers[WEBHOOK_VERSION_HEADER], '2026-12-01');
  assert.equal(env.payload.type, 'conversion.created');
  assert.equal(env.payload.apiVersion, '2026-12-01');
  assert.equal(env.payload.createdAt, '2026-12-09T12:00:00.000Z');
  assert.deepEqual(env.payload.meta, { webhookId: 'wh_1', organizationId: 'org_1' });
  assert.deepEqual(env.payload.data, { object: { amount: 50, currency: 'XLM' } });
});

test('rejects unsupported apiVersion values', () => {
  assert.equal(isSupportedWebhookApiVersion('2026-11-01'), true);
  assert.equal(isSupportedWebhookApiVersion('2026-12-01'), true);
  assert.equal(isSupportedWebhookApiVersion('2020-01-01'), false);
  assert.throws(() => createWebhookPayloadSerializer('2020-01-01'), /Unsupported webhook apiVersion/);
});

test('serializer factory returns distinct output shapes per version', () => {
  const v1 = createWebhookPayloadSerializer('2026-11-01').serialize(sampleInput);
  const v2 = createWebhookPayloadSerializer('2026-12-01').serialize(sampleInput);
  assert.ok('event' in v1 && !('type' in v1));
  assert.ok('type' in v2 && 'meta' in v2);
});

console.log(`ALL ${passed} TESTS PASSED`);
