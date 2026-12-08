export type StellarNetwork = 'TESTNET' | 'FUTURENET' | 'MAINNET';

export interface StellarNetworkPreset {
  network: StellarNetwork;
  horizonUrl: string;
  rpcUrl: string;
  networkPassphrase: string;
}

export interface StellarConfig extends StellarNetworkPreset {
  contractId?: string;
}

export const STELLAR_NETWORK_PRESETS: Record<StellarNetwork, StellarNetworkPreset> = {
  TESTNET: {
    network: 'TESTNET',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: 'Test SDF Network ; September 2015',
  },
  FUTURENET: {
    network: 'FUTURENET',
    horizonUrl: 'https://horizon-futurenet.stellar.org',
    rpcUrl: 'https://rpc-futurenet.stellar.org',
    networkPassphrase: 'Test SDF Future Network ; October 2022',
  },
  MAINNET: {
    network: 'MAINNET',
    horizonUrl: 'https://horizon.stellar.org',
    rpcUrl: 'https://mainnet.sorobanrpc.com',
    networkPassphrase: 'Public Global Stellar Network ; September 2015',
  },
};

const CONTRACT_ID_REGEX = /^C[A-Z2-7]{55}$/;
const KNOWN_TESTNET_CONTRACTS = new Set<string>([
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
]);

export class StellarConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StellarConfigError';
  }
}

export class StellarNetworkMismatchError extends StellarConfigError {
  constructor(
    public readonly targetNetwork: StellarNetwork,
    public readonly contractNetwork: StellarNetwork,
    public readonly contractId: string,
  ) {
    super(
      `Stellar network mismatch: contract ${contractId} is configured for ${contractNetwork}, but STELLAR_NETWORK is ${targetNetwork}`,
    );
    this.name = 'StellarNetworkMismatchError';
  }
}

export function normalizeStellarNetwork(raw?: string): StellarNetwork {
  const normalized = (raw ?? 'TESTNET').trim().toUpperCase();
  if (normalized === 'TESTNET' || normalized === 'FUTURENET' || normalized === 'MAINNET') {
    return normalized;
  }
  throw new StellarConfigError(
    `Unsupported STELLAR_NETWORK "${raw}". Expected one of: TESTNET, FUTURENET, MAINNET`,
  );
}

export function isValidContractId(contractId: string): boolean {
  return CONTRACT_ID_REGEX.test(contractId.trim());
}

export function validateContractForNetwork(
  contractId: string,
  targetNetwork: StellarNetwork,
  declaredContractNetwork?: string,
): string {
  const trimmed = contractId.trim();
  if (!isValidContractId(trimmed)) {
    throw new StellarConfigError(
      `Invalid Soroban contract ID "${contractId}": expected 56-character C-prefixed StrKey address`,
    );
  }

  if (declaredContractNetwork && declaredContractNetwork.trim().length > 0) {
    const parsedDeclared = normalizeStellarNetwork(declaredContractNetwork);
    if (parsedDeclared !== targetNetwork) {
      throw new StellarNetworkMismatchError(targetNetwork, parsedDeclared, trimmed);
    }
  }

  if (targetNetwork !== 'TESTNET' && KNOWN_TESTNET_CONTRACTS.has(trimmed)) {
    throw new StellarNetworkMismatchError(targetNetwork, 'TESTNET', trimmed);
  }

  return trimmed;
}

export function loadStellarConfig(env: NodeJS.ProcessEnv = process.env): StellarConfig {
  const network = normalizeStellarNetwork(env.STELLAR_NETWORK);
  const preset = STELLAR_NETWORK_PRESETS[network];

  const networkContractVar = `STORMSALE_CONTRACT_ID_${network}`;
  const rawContractId = env[networkContractVar] || env.STORMSALE_CONTRACT_ID;

  let contractId: string | undefined;
  if (rawContractId && rawContractId.trim().length > 0) {
    contractId = validateContractForNetwork(
      rawContractId,
      network,
      env.STORMSALE_CONTRACT_NETWORK,
    );
  }

  return {
    network,
    horizonUrl: env.HORIZON_URL?.trim() || preset.horizonUrl,
    rpcUrl: env.SOROBAN_RPC_URL?.trim() || preset.rpcUrl,
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE?.trim() || preset.networkPassphrase,
    contractId,
  };
}

export const stellarConfig = loadStellarConfig();
