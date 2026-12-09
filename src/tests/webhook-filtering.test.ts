import assert from 'node:assert/strict';
import {
  WebhookFilterableEndpoint,
  filterMatchingEndpoints,
  parseFilterCampaignIds,
  shouldDeliverWebhookEvent
} from '../services/webhook.service';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const b2bEndpoint: WebhookFilterableEndpoint = {
  id: 'wh-b2b',
  events: 'conversion.created,campaign.funded',
  isActive: true,
  filterAudience: 'B2B',
  filterCampaignIds: null
};

const campaignSpecificEndpoint: WebhookFilterableEndpoint = {
  id: 'wh-camp',
  events: 'conversion.created',
  isActive: true,
  filterAudience: null,
  filterCampaignIds: 'camp-1, camp-2'
};

const catchAllEndpoint: WebhookFilterableEndpoint = {
  id: 'wh-all',
  events: 'conversion.created',
  isActive: true,
  filterAudience: null,
  filterCampaignIds: null
};

test('B2B-configured webhook receives B2B events and skips B2C events', () => {
  assert.equal(
    shouldDeliverWebhookEvent(b2bEndpoint, {
      eventType: 'conversion.created',
      campaignId: 'camp-9',
      audience: 'B2B'
    }).deliver,
    true
  );

  const skipped = shouldDeliverWebhookEvent(b2bEndpoint, {
    eventType: 'conversion.created',
    campaignId: 'camp-9',
    audience: 'B2C'
  });
  assert.equal(skipped.deliver, false);
  assert.match(skipped.reason || '', /Audience mismatch/);
});

test('campaign-scoped webhook delivers matching campaign IDs and ignores others', () => {
  assert.deepEqual(parseFilterCampaignIds('camp-1, camp-2'), ['camp-1', 'camp-2']);
  assert.equal(
    shouldDeliverWebhookEvent(campaignSpecificEndpoint, {
      eventType: 'conversion.created',
      campaignId: 'camp-2',
      audience: 'B2C'
    }).deliver,
    true
  );
  assert.equal(
    shouldDeliverWebhookEvent(campaignSpecificEndpoint, {
      eventType: 'conversion.created',
      campaignId: 'camp-99',
      audience: 'B2C'
    }).deliver,
    false
  );
});

test('empty filter receives all subscribed organization events by default', () => {
  assert.equal(
    shouldDeliverWebhookEvent(catchAllEndpoint, {
      eventType: 'conversion.created',
      campaignId: 'camp-any',
      audience: 'B2B'
    }).deliver,
    true
  );
  assert.equal(
    shouldDeliverWebhookEvent(catchAllEndpoint, {
      eventType: 'conversion.created',
      campaignId: 'camp-other',
      audience: 'B2C'
    }).deliver,
    true
  );
});

test('inactive endpoint or unsubscribed event type is skipped cleanly', () => {
  assert.equal(
    shouldDeliverWebhookEvent(
      { ...catchAllEndpoint, isActive: false },
      { eventType: 'conversion.created', campaignId: 'camp-1', audience: 'B2B' }
    ).deliver,
    false
  );
  assert.equal(
    shouldDeliverWebhookEvent(catchAllEndpoint, {
      eventType: 'payout.settled',
      campaignId: 'camp-1',
      audience: 'B2B'
    }).deliver,
    false
  );
});

test('filterMatchingEndpoints partitions matched and skipped endpoints accurately', () => {
  const { matched, skipped } = filterMatchingEndpoints(
    [b2bEndpoint, campaignSpecificEndpoint, catchAllEndpoint],
    { eventType: 'conversion.created', campaignId: 'camp-1', audience: 'B2C' }
  );
  assert.deepEqual(
    matched.map((e) => e.id),
    ['wh-camp', 'wh-all']
  );
  assert.deepEqual(
    skipped.map((s) => s.endpointId),
    ['wh-b2b']
  );
});

console.log(`ALL ${passed} TESTS PASSED`);
