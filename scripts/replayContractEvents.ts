import {
  parseReplayArgs,
  renderProgressBar,
  replayContractEvents,
} from '../src/services/sorobanReplay.service';

async function main() {
  const args = parseReplayArgs(process.argv.slice(2));
  console.log(
    `Replaying Soroban events from ledger ${args.fromLedger} (batchSize=${args.batchSize}, rpc=${args.rpcUrl})`
  );

  const summary = await replayContractEvents({
    rpcUrl: args.rpcUrl,
    contractId: args.contractId,
    fromLedger: args.fromLedger,
    toLedger: args.toLedger,
    batchSize: args.batchSize,
    onProgress: (progress) => {
      process.stdout.write(`\r${renderProgressBar(progress)}`);
    },
  });

  process.stdout.write('\n');
  console.log('Replay complete:', JSON.stringify(summary));
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error('\n[soroban:replay] Failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
