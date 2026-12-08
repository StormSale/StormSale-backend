import { FraudService, ReprocessOptions, ReprocessSummaryReport } from '../services/fraud.service';

export function parseReprocessArgs(argv: string[]): ReprocessOptions {
  const options: ReprocessOptions = { days: 7, batchSize: 50, throttleMs: 10, dryRun: false };
  for (const arg of argv) {
    if (arg.startsWith('--days=')) {
      const val = Number(arg.slice('--days='.length));
      if (!Number.isNaN(val) && val > 0) options.days = val;
    } else if (arg.startsWith('--batch-size=')) {
      const val = Number(arg.slice('--batch-size='.length));
      if (!Number.isNaN(val) && val > 0) options.batchSize = val;
    } else if (arg.startsWith('--throttle-ms=')) {
      const val = Number(arg.slice('--throttle-ms='.length));
      if (!Number.isNaN(val) && val >= 0) options.throttleMs = val;
    } else if (arg.startsWith('--z-threshold=')) {
      const val = Number(arg.slice('--z-threshold='.length));
      if (!Number.isNaN(val) && val > 0) options.velocityThresholdZ = val;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    }
  }
  return options;
}

export async function runFraudReprocessJob(
  argv: string[] = process.argv.slice(2)
): Promise<ReprocessSummaryReport> {
  const options = parseReprocessArgs(argv);
  const fraudService = new FraudService();
  const report = await fraudService.reprocessHistoricalAnomalies(options);
  return report;
}

if (require.main === module) {
  runFraudReprocessJob()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(0);
    })
    .catch((err: unknown) => {
      console.error('[FraudReprocessWorker] Failed:', err);
      process.exit(1);
    });
}
