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

export class StellarConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StellarConfigError';
  }
}

export class StellarNetworkMismatchError extends StellarConfigError {
  public readonly expectedNetwork: StellarNetwork;
  public readonly contractNetwork: StellarNetwork;

  constructor(contractId: string, contractNetwork: StellarNetwork, expectedNetwork: StellarNetwork) {
    super(
      `Stellar network mismatch: contract ${contractId} is configured for ${contractNetwork}, but STELLAR_NETWORK is ${expectedNetwork}`
    );
    this.name = 'StellarNetworkMismatchError';
    this.contractNetwork = contractNetwork;
    this.expectedNetwork = expectedNetwork;
  }
}

export function parseStellarNetwork(raw?: string): StellarNetwork {
  if (!raw || raw.trim() === '') {
    return 'TESTNET';
  }
  const normalized = raw.trim().toUpperCase();
  if (normalized === 'TESTNET' || normalized === 'FUTURENET' || normalized === 'MAINNET') {
    return normalized;
  }
  throw new StellarConfigError(
    `Invalid STELLAR_NETWORK "${raw}". Expected one of: TESTNET, FUTURENET, MAINNET.`
  );
}

export function validateContractId(
  contractId: string,
  targetNetwork: StellarNetwork,
  contractNetworkHint?: StellarNetwork
): string {
  const trimmed = contractId.trim();
  if (!CONTRACT_ID_REGEX.test(trimmed)) {
    throw new StellarConfigError(
      `Invalid Soroban contract ID "${contractId}" for ${targetNetwork}. Expected a 56-character StrKey C-address.`
    );
  }
  if (contractNetworkHint && contractNetworkHint !== targetNetwork) {
    throw new StellarNetworkMismatchError(trimmed, contractNetworkHint, targetNetwork);
  }
  return trimmed;
}

export function loadStellarConfig(env: NodeJS.ProcessEnv = process.env): StellarConfig {
  const network = parseStellarNetwork(env.STELLAR_NETWORK);
  const preset = STELLAR_NETWORK_PRESETS[network];

  const horizonUrl = env.HORIZON_URL?.trim() || preset.horizonUrl;
  const rpcUrl = env.SOROBAN_RPC_URL?.trim() || preset.rpcUrl;

  const contractNetworkHint = env.STORMSALE_CONTRACT_NETWORK?.trim()
    ? parseStellarNetwork(env.STORMSALE_CONTRACT_NETWORK)
    : undefined;

  const rawContractId =
    env[`STORMSALE_CONTRACT_ID_${network}`]?.trim() || env.STORMSALE_CONTRACT_ID?.trim();

  // Detect explicit cross-network mismatch when a network-specific contract ID matches the active contract ID
  let inferredContractNetwork = contractNetworkHint;
  if (!inferredContractNetwork && rawContractId) {
    for (const candidate of ['TESTNET', 'FUTURENET', 'MAINNET'] as const) {
      if (candidate === network) continue;
      const otherId = env[`STORMSALE_CONTRACT_ID_${candidate}`]?.trim();
      if (otherId && otherId === rawContractId) {
        inferredContractNetwork = candidate;
        break;
      }
    }
  }

  const contractId = rawContractId
    ? validateContractId(rawContractId, network, inferredContractNetwork)
    : undefined;

  return {
    network,
    horizonUrl,
    rpcUrl,
    networkPassphrase: preset.networkPassphrase,
    contractId,
  };
}

export const stellarConfig = loadStellarConfig();
