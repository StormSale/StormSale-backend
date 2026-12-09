import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const rawTs = fs.readFileSync(new URL('../src/utils/asnLookup.ts', import.meta.url), 'utf8');
const js = rawTs
  .replace(/export interface [\s\S]*?\n\}\n/g, '')
  .replace(/interface [\s\S]*?\n\}\n/g, '')
  .replace(/: readonly DatacenterRange\[\]/g, '')
  .replace(/\?: string \| null/g, '')
  .replace(/: (?:number \| null|string \| null|AsnLookupResult|string|number|boolean)/g, '')
  .replace(/export const /g, 'const ')
  .replace(/export function /g, 'function ')
  + '\nmodule.exports = { DATACENTER_CIDR_RANGES, ipv4ToUint32, isIpInCidr, lookupDatacenterAsn };';

const mod = { exports: {} };
vm.runInNewContext(js, { module: mod, exports: mod.exports });
const { lookupDatacenterAsn, isIpInCidr } = mod.exports;

test('flags AWS, DigitalOcean, Hetzner, OVH, GCP, Azure datacenter IPs', () => {
  const cases = [
    ['3.84.12.5', 'AWS', 'AS16509'],
    ['159.65.14.22', 'DigitalOcean', 'AS14061'],
    ['95.216.44.10', 'Hetzner', 'AS24940'],
    ['51.38.120.7', 'OVH', 'AS16276'],
    ['34.102.50.1', 'GCP', 'AS15169'],
    ['20.10.5.9', 'Azure', 'AS8075'],
  ];
  for (const [ip, provider, asn] of cases) {
    const res = lookupDatacenterAsn(ip);
    assert.equal(res.isDatacenterProxy, true, `Expected ${ip} flagged`);
    assert.equal(res.provider, provider);
    assert.equal(res.asn, asn);
  }
});

test('identifies residential ISP IPs (Comcast, Verizon, Vodafone) as clean', () => {
  for (const ip of ['73.15.20.4', '71.162.10.8', '91.64.12.33']) {
    const res = lookupDatacenterAsn(ip);
    assert.equal(res.isDatacenterProxy, false, `Expected residential ${ip} clean`);
    assert.equal(res.provider, null);
  }
});

test('handles IPv4-mapped IPv6 and invalid/empty inputs safely', () => {
  assert.equal(lookupDatacenterAsn('::ffff:54.70.1.2').isDatacenterProxy, true);
  assert.equal(lookupDatacenterAsn('').isDatacenterProxy, false);
  assert.equal(lookupDatacenterAsn('not-an-ip').isDatacenterProxy, false);
  assert.equal(isIpInCidr('999.1.1.1', '3.0.0.0/8'), false);
});

test('fraud.service.ts integrates lookupDatacenterAsn with +1.5 std dev escalation', () => {
  const fraudSrc = fs.readFileSync(new URL('../src/services/fraud.service.ts', import.meta.url), 'utf8');
  assert.match(fraudSrc, /lookupDatacenterAsn\(input\.ipAddress\)/);
  assert.match(fraudSrc, /isDatacenterProxy \? 1\.5 : 0/);
  assert.match(fraudSrc, /isDatacenterProxy,/);
});
