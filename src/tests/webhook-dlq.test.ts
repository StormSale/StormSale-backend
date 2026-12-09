import assert from 'node:assert/strict';
import {
  ExhaustedWebhookJob,
  InMemoryDlqAdapter,
  WEBHOOK_FAILURE_ALERT_THRESHOLD,
  WebhookDeadLetterQueue,
  WebhookFailureAlert
} from '../queues/webhook.queue';

async function runTests() {
  let passed = 0;

  const sampleJob: ExhaustedWebhookJob = {
    jobId: 'job-101',
    webhookId: 'wh-1',
    organizationId: 'org-1',
    endpointUrl: 'https://merchant.example.com/webhooks',
    event: 'conversion.created',
    payload: { id: 'conv-1' },
    attemptsMade: 5,
    lastError: 'HTTP 503 Service Unavailable',
    httpStatus: 503
  };

  // 1. Moves exhausted job to DLQ without alerting below threshold
  {
    const adapter = new InMemoryDlqAdapter();
    const alerts: WebhookFailureAlert[] = [];
    const dlq = new WebhookDeadLetterQueue({ adapter, onAlert: (a) => { alerts.push(a); } });

    const res = await dlq.enqueueExhaustedJob(sampleJob, 20);
    assert.equal(res.enqueued, true);
    assert.equal(res.alertTriggered, false);
    assert.equal(adapter.items.length, 1);
    assert.equal(alerts.length, 0);
    passed += 1;
  }

  // 2. Triggers WARNING alert when failureCount exceeds 20
  {
    const adapter = new InMemoryDlqAdapter();
    const alerts: WebhookFailureAlert[] = [];
    const dlq = new WebhookDeadLetterQueue({ adapter, onAlert: (a) => { alerts.push(a); } });

    const res = await dlq.enqueueExhaustedJob(sampleJob, WEBHOOK_FAILURE_ALERT_THRESHOLD + 1);
    assert.equal(res.enqueued, true);
    assert.equal(res.alertTriggered, true);
    assert.equal(res.alert?.severity, 'WARNING');
    assert.equal(alerts.length, 1);
    passed += 1;
  }

  // 3. Triggers CRITICAL alert on severe persistent failures (> 2x threshold)
  {
    const adapter = new InMemoryDlqAdapter();
    const dlq = new WebhookDeadLetterQueue({ adapter });
    const res = await dlq.enqueueExhaustedJob(sampleJob, 45);
    assert.equal(res.alertTriggered, true);
    assert.equal(res.alert?.severity, 'CRITICAL');
    passed += 1;
  }

  // 4. Does not throw unhandled exception when alert sink fails
  {
    const adapter = new InMemoryDlqAdapter();
    const dlq = new WebhookDeadLetterQueue({
      adapter,
      onAlert: () => {
        throw new Error('SMTP unavailable');
      }
    });
    const res = await dlq.enqueueExhaustedJob(sampleJob, 25);
    assert.equal(res.enqueued, true);
    assert.equal(res.alertTriggered, true);
    passed += 1;
  }

  // 5. Gracefully handles DLQ backend outage without crashing worker
  {
    const dlq = new WebhookDeadLetterQueue({
      adapter: {
        add: async () => {
          throw new Error('Redis connection refused');
        }
      }
    });
    const res = await dlq.enqueueExhaustedJob(sampleJob, 25);
    assert.equal(res.enqueued, false);
    assert.equal(res.alertTriggered, false);
    passed += 1;
  }

  console.log(`ALL ${passed} TESTS PASSED`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
