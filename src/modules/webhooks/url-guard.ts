import { promises as dns } from 'dns';
import net from 'net';

/**
 * SSRF protection for outbound webhook delivery: only public http(s) targets.
 * Blocks loopback, private, link-local (incl. cloud metadata 169.254.169.254),
 * CGNAT, multicast and reserved ranges, for IPv4 and IPv6.
 * Residual risk: DNS rebinding between this check and the connection; delivery
 * also refuses redirects so a public URL cannot bounce to an internal one.
 */

const blocked = new net.BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv6');
}

export function isBlockedIp(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1], 'ipv4');
  const family = net.isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family === 6) return blocked.check(ip, 'ipv6');
  return true;
}

export class UnsafeWebhookTargetError extends Error {}

/** Scheme-only check used at registration time (no DNS). */
export function assertAllowedScheme(rawUrl: string, allowPrivateTargets: boolean) {
  const url = new URL(rawUrl);
  if (url.protocol === 'https:') return;
  if (url.protocol === 'http:' && allowPrivateTargets) return;
  throw new UnsafeWebhookTargetError('Webhook URL must use https');
}

/** Full check before each delivery: scheme plus resolved addresses. */
export async function assertSafeTarget(rawUrl: string, allowPrivateTargets: boolean): Promise<void> {
  assertAllowedScheme(rawUrl, allowPrivateTargets);
  if (allowPrivateTargets) return;
  const url = new URL(rawUrl);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((entry) => entry.address);
  if (addresses.length === 0 || addresses.some(isBlockedIp)) {
    throw new UnsafeWebhookTargetError('Webhook URL resolves to a private or reserved network address');
  }
}
