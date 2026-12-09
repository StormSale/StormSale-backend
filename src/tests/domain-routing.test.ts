import assert from 'node:assert/strict';
import {
  DomainService,
  normalizeHostHeader,
  isCustomHost,
  expectedTxtRecordValue,
} from '../services/domain.service';

async function run() {
  assert.equal(normalizeHostHeader('Go.MyBrand.com:443'), 'go.mybrand.com');
  assert.equal(isCustomHost('stormsale.io'), false);
  assert.equal(isCustomHost('go.mybrand.com'), true);

  let txtLookupHost = '';
  let mockedRecords: string[][] = [];
  const svc = new DomainService(async (host) => {
    txtLookupHost = host;
    return mockedRecords;
  });

  const reg = svc.registerDomain({
    domain: 'go.mybrand.com',
    affiliateWallet: 'GABC123',
  });
  assert.equal(reg.isVerified, false);

  // Unverified domain resolves to null (caller returns 404)
  assert.equal(svc.resolveVerifiedDomain('go.mybrand.com'), null);

  // TXT verification succeeds when expected token is present
  mockedRecords = [[expectedTxtRecordValue(reg.verificationToken)]];
  const verifyRes = await svc.verifyDomainTxt('go.mybrand.com');
  assert.equal(txtLookupHost, '_stormsale.go.mybrand.com');
  assert.equal(verifyRes.verified, true);
  assert.equal(verifyRes.record?.sslStatus, 'active');

  // Verified custom domain now resolves cleanly
  const resolved = svc.resolveVerifiedDomain('go.mybrand.com:443');
  assert.equal(resolved?.domain, 'go.mybrand.com');
  assert.equal(resolved?.affiliateWallet, 'gabc123');

  console.log('domain-routing.test.ts: ALL assertions PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
