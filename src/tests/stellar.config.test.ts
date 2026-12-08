import assert from 'assert';
import {
  loadStellarConfig,
  normalizeStellarNetwork,
  isValidContractId,
  validateContractForNetwork,
  StellarConfigError,
  StellarNetworkMismatchError,
  STELLAR_NETWORK_PRESETS,
} from '../config/stellar';

const VALID_MAINNET_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const KNOWN_TESTNET_CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

console.log('Running Stellar multi-network config tests...');

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

test('defaults to TESTNET when STELLAR_NETWORK is unset', () => {
  const cfg = loadStellarConfig({});
  assert.strictEqual(cfg.network, 'TESTNET');
  assert.strictEqual(cfg.horizonUrl, STELLAR_NETWORK_PRESETS.TESTNET.horizonUrl);
  assert.strictEqual(cfg.rpcUrl, STELLAR_NETWORK_PRESETS.TESTNET.rpcUrl);
  assert.strictEqual(cfg.networkPassphrase, 'Test SDF Network ; September 2015');
});

test('normalizes lowercase and whitespace network names', () => {
  assert.strictEqual(normalizeStellarNetwork(' testnet '), 'TESTNET');
  assert.strictEqual(normalizeStellarNetwork('futurenet'), 'FUTURENET');
  assert.strictEqual(normalizeStellarNetwork('Mainnet'), 'MAINNET');
});

test('resolves FUTURENET preset correctly', () => {
  const cfg = loadStellarConfig({ STELLAR_NETWORK: 'FUTURENET' });
  assert.strictEqual(cfg.network, 'FUTURENET');
  assert.strictEqual(cfg.horizonUrl, 'https://horizon-futurenet.stellar.org');
  assert.strictEqual(cfg.rpcUrl, 'https://rpc-futurenet.stellar.org');
  assert.strictEqual(cfg.networkPassphrase, 'Test SDF Future Network ; October 2022');
});

test('resolves MAINNET preset and supports per-network contract env var', () => {
  const cfg = loadStellarConfig({
    STELLAR_NETWORK: 'MAINNET',
    STORMSALE_CONTRACT_ID_MAINNET: VALID_MAINNET_CONTRACT,
  });
  assert.strictEqual(cfg.network, 'MAINNET');
  assert.strictEqual(cfg.horizonUrl, 'https://horizon.stellar.org');
  assert.strictEqual(cfg.networkPassphrase, 'Public Global Stellar Network ; September 2015');
  assert.strictEqual(cfg.contractId, VALID_MAINNET_CONTRACT);
});

test('allows custom HORIZON_URL and SOROBAN_RPC_URL overrides', () => {
  const cfg = loadStellarConfig({
    STELLAR_NETWORK: 'MAINNET',
    HORIZON_URL: 'https://custom-horizon.example.com',
    SOROBAN_RPC_URL: 'https://custom-rpc.example.com',
  });
  assert.strictEqual(cfg.horizonUrl, 'https://custom-horizon.example.com');
  assert.strictEqual(cfg.rpcUrl, 'https://custom-rpc.example.com');
});

test('rejects unsupported STELLAR_NETWORK values', () => {
  assert.throws(
    () => loadStellarConfig({ STELLAR_NETWORK: 'LOCALNET' }),
    (err: unknown) => err instanceof StellarConfigError && /Unsupported STELLAR_NETWORK/.test(err.message),
  );
});

test('validates Soroban C-address format', () => {
  assert.strictEqual(isValidContractId(VALID_MAINNET_CONTRACT), true);
  assert.strictEqual(isValidContractId('GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'), false);
  assert.strictEqual(isValidContractId('C123'), false);
  assert.throws(
    () => validateContractForNetwork('INVALID_CONTRACT', 'TESTNET'),
    StellarConfigError,
  );
});

test('throws StellarNetworkMismatchError when declared contract network differs from target', () => {
  assert.throws(
    () =>
      loadStellarConfig({
        STELLAR_NETWORK: 'MAINNET',
        STORMSALE_CONTRACT_ID: VALID_MAINNET_CONTRACT,
        STORMSALE_CONTRACT_NETWORK: 'TESTNET',
      }),
    (err: unknown) =>
      err instanceof StellarNetworkMismatchError &&
      err.targetNetwork === 'MAINNET' &&
      err.contractNetwork === 'TESTNET',
  );
});

test('throws StellarNetworkMismatchError when known Testnet contract is used on Mainnet', () => {
  assert.throws(
    () =>
      loadStellarConfig({
        STELLAR_NETWORK: 'MAINNET',
        STORMSALE_CONTRACT_ID: KNOWN_TESTNET_CONTRACT,
      }),
    (err: unknown) => err instanceof StellarNetworkMismatchError && err.contractNetwork === 'TESTNET',
  );
});

console.log(`✔ All ${passed}/${passed} Stellar multi-network config tests passed!`);
