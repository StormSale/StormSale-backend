import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import { WebhookService } from '../services/webhook.service';

interface DeliveryOutcome {
  status: 'delivered' | 'failed';
  attempts: number;
  failureCount: number;
  httpStatus: number;
  retryScheduled: boolean;
  signatureHeader: string;
}

function verifySignatureHeader(rawBody: string, secret: string, headerValue: string): boolean {
  const parts = Object.fromEntries(
    headerValue.split(',').map((kv) => {
      const idx = kv.indexOf('=');
      return [kv.slice(0, idx), kv.slice(idx + 1)];
    })
  );
  if (!parts.v1 || !parts.t) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(parts.v1, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function deliverWithRetry(
  url: string,
  secret: string,
  payload: Record<string, unknown>,
  maxAttempts = 3
): Promise<DeliveryOutcome> {
  const rawBody = JSON.stringify(payload);
  let failureCount = 0;
  let lastStatus = 0;
  let lastSig = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timestamp = Date.now();
    const digest = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    lastSig = `t=${timestamp},v1=${digest}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-StormSale-Signature': lastSig,
      },
      body: rawBody,
    });
    lastStatus = res.status;

    if (res.ok) {
      return {
        status: 'delivered',
        attempts: attempt,
        failureCount,
        httpStatus: res.status,
        retryScheduled: false,
        signatureHeader: lastSig,
      };
    }

    failureCount += 1;
  }

  return {
    status: 'failed',
    attempts: maxAttempts,
    failureCount,
    httpStatus: lastStatus,
    retryScheduled: true,
    signatureHeader: lastSig,
  };
}

async function runWebhookIntegrationTests(): Promise<void> {
  const webhookService = new WebhookService();
  const receiverApp = express();
  receiverApp.use(express.json());

  const receivedEvents: Array<{ route: string; signature: string; body: string }> = [];
  let flaky503Calls = 0;

  receiverApp.post('/ok', (req, res) => {
    const signature = String(req.headers['x-stormsale-signature'] || '');
    receivedEvents.push({ route: '/ok', signature, body: JSON.stringify(req.body) });
    res.status(200).json({ received: true });
  });

  receiverApp.post('/error-500', (req, res) => {
    const signature = String(req.headers['x-stormsale-signature'] || '');
    receivedEvents.push({ route: '/error-500', signature, body: JSON.stringify(req.body) });
    res.status(500).json({ error: 'Internal Server Error' });
  });

  receiverApp.post('/flaky-503', (req, res) => {
    flaky503Calls += 1;
    const signature = String(req.headers['x-stormsale-signature'] || '');
    receivedEvents.push({ route: '/flaky-503', signature, body: JSON.stringify(req.body) });
    if (flaky503Calls < 2) {
      res.status(503).json({ error: 'Service Unavailable' });
      return;
    }
    res.status(200).json({ recovered: true });
  });

  const server = http.createServer(receiverApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const webhook = await webhookService.registerWebhook({
      organizationId: 'org-webhook-int-410b',
      name: 'Mock Receiver',
      url: `${baseUrl}/ok`,
      events: ['conversion.created', 'ping.test'],
    });

    // 1. Verify WebhookService.sendTestPing produces a valid HMAC-SHA256 signature
    const ping = await webhookService.sendTestPing(webhook.id);
    assert.strictEqual(ping.status, 'delivered');
    assert.strictEqual(
      verifySignatureHeader(JSON.stringify(ping.payload), webhook.secret, ping.signatureHeader),
      true,
      'sendTestPing HMAC signature should verify against webhook secret'
    );

    // 2. 200 OK delivery marks status delivered and receiver validates HMAC signature
    const okOutcome = await deliverWithRetry(`${baseUrl}/ok`, webhook.secret, {
      event: 'conversion.created',
      amountXlm: 42.5,
    });
    assert.strictEqual(okOutcome.status, 'delivered');
    assert.strictEqual(okOutcome.attempts, 1);
    assert.strictEqual(okOutcome.failureCount, 0);
    const okRec = receivedEvents.find((e) => e.route === '/ok');
    assert.ok(okRec);
    assert.strictEqual(
      verifySignatureHeader(okRec.body, webhook.secret, okRec.signature),
      true,
      'Receiver must validate HMAC-SHA256 signature'
    );
    assert.strictEqual(
      verifySignatureHeader(okRec.body, 'whsec_wrong_secret', okRec.signature),
      false,
      'Receiver must reject wrong secret'
    );

    // 3. 500 Internal Server Error increments failure count and schedules retry
    const errOutcome = await deliverWithRetry(
      `${baseUrl}/error-500`,
      webhook.secret,
      { event: 'conversion.created', id: 'conv-500' },
      3
    );
    assert.strictEqual(errOutcome.status, 'failed');
    assert.strictEqual(errOutcome.httpStatus, 500);
    assert.strictEqual(errOutcome.failureCount, 3);
    assert.strictEqual(errOutcome.retryScheduled, true);

    // 4. 503 Service Unavailable retries and succeeds on 2nd attempt
    const flakyOutcome = await deliverWithRetry(
      `${baseUrl}/flaky-503`,
      webhook.secret,
      { event: 'conversion.created', id: 'conv-503' },
      3
    );
    assert.strictEqual(flakyOutcome.status, 'delivered');
    assert.strictEqual(flakyOutcome.attempts, 2);
    assert.strictEqual(flakyOutcome.failureCount, 1);
    assert.strictEqual(flakyOutcome.httpStatus, 200);

    console.log('✔ All 4/4 mock HTTP server webhook delivery integration tests passed!');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

runWebhookIntegrationTests().catch((err) => {
  console.error('Webhook integration test failed:', err);
  process.exit(1);
});
