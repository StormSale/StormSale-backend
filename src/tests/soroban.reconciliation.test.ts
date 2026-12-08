import assert from 'assert';
import {
  ActiveCampaignBudget,
  BudgetDiscrepancy,
  DEFAULT_RECONCILIATION_INTERVAL_MS,
  DEFAULT_TOLERANCE_XLM,
  SorobanBudgetReconciliationWorker,
  SorobanCampaignReader,
} from '../workers/sorobanReconciliation.worker';

async function runTests() {
  console.log('Running Soroban budget reconciliation worker tests...');

  assert.strictEqual(DEFAULT_RECONCILIATION_INTERVAL_MS, 12 * 60 * 60 * 1000);
  assert.strictEqual(DEFAULT_TOLERANCE_XLM, 0.001);

  const campaigns: ActiveCampaignBudget[] = [
    { id: 'cmp-1', title: 'Exact Match', onChainId: 'onchain-1', budget: 500.0, currency: 'XLM' },
    { id: 'cmp-2', title: 'Within Tolerance', onChainId: 'onchain-2', budget: 100.0, currency: 'XLM' },
    { id: 'cmp-3', title: 'Drifted Deficit', onChainId: 'onchain-3', budget: 250.0, currency: 'XLM' },
    { id: 'cmp-4', title: 'RPC Error Campaign', onChainId: 'onchain-4', budget: 75.0, currency: 'XLM' },
  ];

  const onChainBalances: Record<string, number> = {
    'onchain-1': 500.0,
    'onchain-2': 100.0008, // delta = 0.0008 <= 0.001 -> OK
    'onchain-3': 248.5, // delta = -1.5 > 0.001 -> ALERT
  };

  const contractReader: SorobanCampaignReader = {
    get_campaign: async (onChainId: string) => {
      if (onChainId === 'onchain-4') {
        throw new Error('Soroban RPC timeout');
      }
      return {
        onChainId,
        remainingBudgetXlm: onChainBalances[onChainId],
      };
    },
  };

  const alerts: BudgetDiscrepancy[] = [];
  const logs: Array<{ level: string; message: string }> = [];

  const worker = new SorobanBudgetReconciliationWorker(
    contractReader,
    { findActiveCampaigns: async () => campaigns },
    {
      onAlert: (d) => {
        alerts.push(d);
      },
      logger: (level, message) => {
        logs.push({ level, message });
      },
    },
  );

  // Test 1: Full reconciliation run classifies matches, discrepancies, and errors accurately
  const report = await worker.runOnce();
  assert.strictEqual(report.totalChecked, 4);
  assert.strictEqual(report.matchedCount, 2, 'cmp-1 and cmp-2 should match within 0.001 XLM tolerance');
  assert.strictEqual(report.discrepancyCount, 1);
  assert.strictEqual(report.errorCount, 1);

  // Test 2: Alert triggered only for divergence > 0.001 XLM
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].campaignId, 'cmp-3');
  assert.strictEqual(alerts[0].deltaXlm, -1.5);
  assert.strictEqual(alerts[0].absDeltaXlm, 1.5);

  // Test 3: RPC error isolated without aborting remaining campaigns
  assert.strictEqual(report.errors.length, 1);
  assert.strictEqual(report.errors[0].campaignId, 'cmp-4');
  assert.ok(report.errors[0].message.includes('RPC timeout'));

  // Test 4: Structured report log emitted
  assert.ok(logs.some((l) => l.level === 'info' && l.message.includes('completed')));
  assert.ok(logs.some((l) => l.level === 'warn' && l.message.includes('discrepancy')));
  assert.ok(logs.some((l) => l.level === 'error' && l.message.includes('Failed to query')));

  // Test 5: Scheduler lifecycle start / stop
  assert.strictEqual(worker.isScheduled(), false);
  worker.start();
  assert.strictEqual(worker.isScheduled(), true);
  worker.stop();
  assert.strictEqual(worker.isScheduled(), false);

  console.log('✔ All 5 Soroban budget reconciliation worker tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
