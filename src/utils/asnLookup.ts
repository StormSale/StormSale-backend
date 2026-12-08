export interface AsnLookupResult {
  ip: string;
  isDatacenterProxy: boolean;
  asn: string | null;
  provider: string | null;
  matchedCidr: string | null;
}

interface CidrEntry {
  cidr: string;
  networkInt: number;
  maskInt: number;
  asn: string;
  provider: string;
}

const RAW_DATACENTER_RANGES: Array<{ cidr: string; asn: string; provider: string }> = [
  // Amazon AWS
  { cidr: '3.0.0.0/8', asn: 'AS16509', provider: 'AWS' },
  { cidr: '18.128.0.0/9', asn: 'AS16509', provider: 'AWS' },
  { cidr: '52.0.0.0/11', asn: 'AS16509', provider: 'AWS' },
  { cidr: '54.64.0.0/11', asn: 'AS16509', provider: 'AWS' },
  // DigitalOcean
  { cidr: '104.131.0.0/16', asn: 'AS14061', provider: 'DigitalOcean' },
  { cidr: '138.197.0.0/16', asn: 'AS14061', provider: 'DigitalOcean' },
  { cidr: '159.65.0.0/16', asn: 'AS14061', provider: 'DigitalOcean' },
  { cidr: '167.99.0.0/16', asn: 'AS14061', provider: 'DigitalOcean' },
  // Hetzner
  { cidr: '49.12.0.0/15', asn: 'AS24940', provider: 'Hetzner' },
  { cidr: '65.108.0.0/15', asn: 'AS24940', provider: 'Hetzner' },
  { cidr: '95.216.0.0/15', asn: 'AS24940', provider: 'Hetzner' },
  { cidr: '116.202.0.0/15', asn: 'AS24940', provider: 'Hetzner' },
  // OVH
  { cidr: '51.38.0.0/16', asn: 'AS16276', provider: 'OVH' },
  { cidr: '51.68.0.0/16', asn: 'AS16276', provider: 'OVH' },
  { cidr: '54.36.0.0/15', asn: 'AS16276', provider: 'OVH' },
  { cidr: '145.239.0.0/16', asn: 'AS16276', provider: 'OVH' },
  // Google Cloud
  { cidr: '34.64.0.0/10', asn: 'AS15169', provider: 'GCP' },
  { cidr: '35.192.0.0/12', asn: 'AS15169', provider: 'GCP' },
  // Microsoft Azure
  { cidr: '20.0.0.0/11', asn: 'AS8075', provider: 'Azure' },
  { cidr: '40.64.0.0/10', asn: 'AS8075', provider: 'Azure' },
  // Linode / Akamai Cloud
  { cidr: '45.33.0.0/16', asn: 'AS63949', provider: 'Linode' },
  { cidr: '172.104.0.0/15', asn: 'AS63949', provider: 'Linode' },
  // Vultr
  { cidr: '45.63.0.0/16', asn: 'AS20473', provider: 'Vultr' },
  { cidr: '149.28.0.0/16', asn: 'AS20473', provider: 'Vultr' },
];

export function ipv4ToInt(ip: string): number | null {
  const normalized = ip.trim().replace(/^::ffff:/i, '');
  const parts = normalized.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    result = ((result << 8) | octet) >>> 0;
  }
  return result;
}

function parseCidr(entry: { cidr: string; asn: string; provider: string }): CidrEntry {
  const [baseIp, prefixStr] = entry.cidr.split('/');
  const prefix = Number(prefixStr);
  const ipInt = ipv4ToInt(baseIp);
  if (ipInt === null || Number.isNaN(prefix) || prefix < 0 || prefix > 32) {
    throw new Error(`Invalid CIDR entry: ${entry.cidr}`);
  }
  const maskInt = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return {
    cidr: entry.cidr,
    networkInt: (ipInt & maskInt) >>> 0,
    maskInt,
    asn: entry.asn,
    provider: entry.provider,
  };
}

const COMPILED_RANGES: CidrEntry[] = RAW_DATACENTER_RANGES.map(parseCidr);

/**
 * Offline, zero-latency lookup checking whether an IPv4 address belongs to a
 * known cloud hosting / datacenter ASN rather than a residential ISP.
 */
export function lookupDatacenterAsn(ip: string): AsnLookupResult {
  const ipInt = ipv4ToInt(ip);
  if (ipInt === null) {
    return {
      ip,
      isDatacenterProxy: false,
      asn: null,
      provider: null,
      matchedCidr: null,
    };
  }

  for (const range of COMPILED_RANGES) {
    if (((ipInt & range.maskInt) >>> 0) === range.networkInt) {
      return {
        ip,
        isDatacenterProxy: true,
        asn: range.asn,
        provider: range.provider,
        matchedCidr: range.cidr,
      };
    }
  }

  return {
    ip,
    isDatacenterProxy: false,
    asn: null,
    provider: null,
    matchedCidr: null,
  };
}
