import assert from 'assert';
import {
  ContractTtlMonitorWorker,
  DEFAULT_LOW_TTL_THRESHOLD_LEDGERS,
  type LowTtlAlertPayload,
  type MonitoredContractTarget,
} from '../workers/ttlMonitor.worker';

async function runTests() {
  console.log('Running Soroban Contract TTL Monitor Worker tests...');
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  const target: MonitoredContractTarget = {
    campaignId: 'cmp-ttl-95',
    onChainId: 'onchain-ttl-95',
    ledgerKeyXdr: 'AAAABgAAAAE=',
    advertiserAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    organizationId: 'org-95',
  };

  await test('flags EXPIRING_SOON and dispatches alert when remaining TTL < 100,000 ledgers', async () => {
    const alerts: LowTtlAlertPayload[] = [];
    let currentLiveUntil = 1_050_000;

    const mockFetch = (async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          jsonrpc: '2.0',
          id: 'ttl-monitor',
          result: {
            latestLedger: 1_000_000,
            entries: [{ key: target.ledgerKeyXdr, liveUntilLedgerSeq: currentLiveUntil }],
          },
        };
      },
    })) as unknown as typeof fetch;

    const worker = new ContractTtlMonitorWorker({
      rpcUrl: 'https://mock-rpc.local',
      thresholdLedgers: DEFAULT_LOW_TTL_THRESHOLD_LEDGERS,
      fetchFn: mockFetch,
      onAlert: (payload) => {
        alerts.push(payload);
      },
    });

    // First sweep: 50,000 ledgers left (< 100,000) -> flag + alert
    const r1 = await worker.checkTargets([target]);
    assert.strictEqual(r1[0].warning, 'EXPIRING_SOON');
    assert.strictEqual(r1[0].remainingLedgers, 50_000);
    assert.strictEqual(r1[0].alertDispatched, true);
    assert.strictEqual(worker.isFlaggedExpiringSoon(target.campaignId), true);
    assert.strictEqual(alerts.length, 1);
    assert.strictEqual(alerts[0].recommendedAction, 'extend_ttl');

    // Second sweep while still low -> stays flagged, no duplicate alert spam
    const r2 = await worker.checkTargets([target]);
    assert.strictEqual(r2[0].warning, 'EXPIRING_SOON');
    assert.strictEqual(r2[0].alertDispatched, false);
    assert.strictEqual(alerts.length, 1);

    // Third sweep after advertiser calls extend_ttl on-chain -> clears warning
    currentLiveUntil = 1_250_000;
    const r3 = await worker.checkTargets([target]);
    assert.strictEqual(r3[0].warning, null);
    assert.strictEqual(r3[0].remainingLedgers, 250_000);
    assert.strictEqual(r3[0].cleared, true);
    assert.strictEqual(worker.isFlaggedExpiringSoon(target.campaignId), false);
  });

  await test('does not alert when contract TTL is safely above threshold', async () => {
    const alerts: LowTtlAlertPayload[] = [];
    const mockFetch = (async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          jsonrpc: '2.0',
          id: 'ttl-monitor',
          result: {
            latestLedger: 1_000_000,
            entries: [{ key: target.ledgerKeyXdr, liveUntilLedgerSeq: 1_500_000 }],
          },
        };
      },
    })) as unknown as typeof fetch;

    const worker = new ContractTtlMonitorWorker({
      rpcUrl: 'https://mock-rpc.local',
      fetchFn: mockFetch,
      onAlert: (p) => {
        alerts.push(p);
      },
    });

    const res = await worker.checkTargets([target]);
    assert.strictEqual(res[0].warning, null);
    assert.strictEqual(res[0].remainingLedgers, 500_000);
    assert.strictEqual(alerts.length, 0);
  });

  await test('surfaces RPC HTTP errors cleanly', async () => {
    const mockFetch = (async () => ({
      ok: false,
      status: 503,
      async json() {
        return {};
      },
    })) as unknown as typeof fetch;

    const worker = new ContractTtlMonitorWorker({
      rpcUrl: 'https://mock-rpc.local',
      fetchFn: mockFetch,
    });

    await assert.rejects(() => worker.checkTargets([target]), /HTTP 503/);
  });

  console.log(`✔ All ${passed}/${passed} Soroban Contract TTL Monitor tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
