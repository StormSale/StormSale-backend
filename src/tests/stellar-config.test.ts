import assert from 'assert';
import {
  loadStellarConfig,
  parseStellarNetwork,
  STELLAR_NETWORK_PRESETS,
  StellarConfigError,
  StellarNetworkMismatchError,
  validateContractId,
} from '../config/stellar';

const VALID_CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

console.log('Running Stellar multi-network configuration tests...');

// 1. Default network is TESTNET
const defaultCfg = loadStellarConfig({});
assert.strictEqual(defaultCfg.network, 'TESTNET');
assert.strictEqual(defaultCfg.horizonUrl, STELLAR_NETWORK_PRESETS.TESTNET.horizonUrl);
assert.strictEqual(defaultCfg.rpcUrl, STELLAR_NETWORK_PRESETS.TESTNET.rpcUrl);
assert.strictEqual(defaultCfg.networkPassphrase, 'Test SDF Network ; September 2015');

// 2. FUTURENET preset
const futureCfg = loadStellarConfig({ STELLAR_NETWORK: 'futurenet' });
assert.strictEqual(futureCfg.network, 'FUTURENET');
assert.strictEqual(futureCfg.horizonUrl, 'https://horizon-futurenet.stellar.org');
assert.strictEqual(futureCfg.rpcUrl, 'https://rpc-futurenet.stellar.org');
assert.strictEqual(futureCfg.networkPassphrase, 'Test SDF Future Network ; October 2022');

// 3. MAINNET preset + valid contract ID
const mainCfg = loadStellarConfig({
  STELLAR_NETWORK: 'MAINNET',
  STORMSALE_CONTRACT_ID: VALID_CONTRACT_ID,
  STORMSALE_CONTRACT_NETWORK: 'MAINNET',
});
assert.strictEqual(mainCfg.network, 'MAINNET');
assert.strictEqual(mainCfg.horizonUrl, 'https://horizon.stellar.org');
assert.strictEqual(mainCfg.rpcUrl, 'https://mainnet.sorobanrpc.com');
assert.strictEqual(mainCfg.networkPassphrase, 'Public Global Stellar Network ; September 2015');
assert.strictEqual(mainCfg.contractId, VALID_CONTRACT_ID);

// 4. Custom RPC / Horizon overrides
const overrideCfg = loadStellarConfig({
  STELLAR_NETWORK: 'TESTNET',
  HORIZON_URL: 'https://custom-horizon.example.org',
  SOROBAN_RPC_URL: 'https://custom-rpc.example.org',
});
assert.strictEqual(overrideCfg.horizonUrl, 'https://custom-horizon.example.org');
assert.strictEqual(overrideCfg.rpcUrl, 'https://custom-rpc.example.org');

// 5. Reject invalid STELLAR_NETWORK
assert.throws(
  () => parseStellarNetwork('DEVNET'),
  (err: unknown) => err instanceof StellarConfigError
);

// 6. Reject invalid contract ID format (G-address or malformed)
assert.throws(
  () => validateContractId('GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', 'TESTNET'),
  (err: unknown) => err instanceof StellarConfigError
);

// 7. Reject network mismatch via STORMSALE_CONTRACT_NETWORK
assert.throws(
  () =>
    loadStellarConfig({
      STELLAR_NETWORK: 'MAINNET',
      STORMSALE_CONTRACT_ID: VALID_CONTRACT_ID,
      STORMSALE_CONTRACT_NETWORK: 'TESTNET',
    }),
  (err: unknown) => err instanceof StellarNetworkMismatchError
);

// 8. Reject network mismatch when contract ID matches another network's configured ID
assert.throws(
  () =>
    loadStellarConfig({
      STELLAR_NETWORK: 'MAINNET',
      STORMSALE_CONTRACT_ID: VALID_CONTRACT_ID,
      STORMSALE_CONTRACT_ID_TESTNET: VALID_CONTRACT_ID,
    }),
  (err: unknown) => err instanceof StellarNetworkMismatchError
);

console.log('✔ All 8/8 Stellar multi-network configuration tests passed!');
