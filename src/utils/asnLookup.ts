export interface AsnLookupResult {
  isDatacenterProxy: boolean;
  provider: string | null;
  asn: string | null;
  matchedCidr: string | null;
}

interface DatacenterRange {
  cidr: string;
  provider: string;
  asn: string;
}

export const DATACENTER_CIDR_RANGES: readonly DatacenterRange[] = [
  { cidr: '3.0.0.0/8', provider: 'AWS', asn: 'AS16509' },
  { cidr: '18.128.0.0/9', provider: 'AWS', asn: 'AS16509' },
  { cidr: '52.0.0.0/11', provider: 'AWS', asn: 'AS16509' },
  { cidr: '54.64.0.0/11', provider: 'AWS', asn: 'AS16509' },
  { cidr: '104.131.0.0/16', provider: 'DigitalOcean', asn: 'AS14061' },
  { cidr: '134.122.0.0/16', provider: 'DigitalOcean', asn: 'AS14061' },
  { cidr: '159.65.0.0/16', provider: 'DigitalOcean', asn: 'AS14061' },
  { cidr: '167.99.0.0/16', provider: 'DigitalOcean', asn: 'AS14061' },
  { cidr: '49.12.0.0/15', provider: 'Hetzner', asn: 'AS24940' },
  { cidr: '65.108.0.0/15', provider: 'Hetzner', asn: 'AS24940' },
  { cidr: '88.99.0.0/16', provider: 'Hetzner', asn: 'AS24940' },
  { cidr: '95.216.0.0/15', provider: 'Hetzner', asn: 'AS24940' },
  { cidr: '116.202.0.0/15', provider: 'Hetzner', asn: 'AS24940' },
  { cidr: '51.38.0.0/16', provider: 'OVH', asn: 'AS16276' },
  { cidr: '51.68.0.0/16', provider: 'OVH', asn: 'AS16276' },
  { cidr: '54.36.0.0/15', provider: 'OVH', asn: 'AS16276' },
  { cidr: '145.239.0.0/16', provider: 'OVH', asn: 'AS16276' },
  { cidr: '34.64.0.0/10', provider: 'GCP', asn: 'AS15169' },
  { cidr: '35.184.0.0/13', provider: 'GCP', asn: 'AS15169' },
  { cidr: '20.0.0.0/11', provider: 'Azure', asn: 'AS8075' },
  { cidr: '40.64.0.0/10', provider: 'Azure', asn: 'AS8075' },
];

export function ipv4ToUint32(ip: string): number | null {
  const cleaned = (ip || '').trim().replace(/^::ffff:/i, '');
  const parts = cleaned.split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    acc = ((acc << 8) | octet) >>> 0;
  }
  return acc;
}

export function isIpInCidr(ip: string, cidr: string): boolean {
  const ipNum = ipv4ToUint32(ip);
  if (ipNum === null) return false;
  const [baseIp, prefixStr] = cidr.split('/');
  const baseNum = ipv4ToUint32(baseIp);
  const prefix = Number(prefixStr);
  if (baseNum === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return false;
  }
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipNum & mask) === (baseNum & mask);
}

export function lookupDatacenterAsn(ipAddress?: string | null): AsnLookupResult {
  if (!ipAddress) {
    return { isDatacenterProxy: false, provider: null, asn: null, matchedCidr: null };
  }
  for (const entry of DATACENTER_CIDR_RANGES) {
    if (isIpInCidr(ipAddress, entry.cidr)) {
      return {
        isDatacenterProxy: true,
        provider: entry.provider,
        asn: entry.asn,
        matchedCidr: entry.cidr,
      };
    }
  }
  return { isDatacenterProxy: false, provider: null, asn: null, matchedCidr: null };
}
