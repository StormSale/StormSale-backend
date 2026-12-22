import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { loadConfig } from '../config/env';
import { scoreRisk } from '../modules/fraud/risk-score';
import { calculateCommissionSplit } from '../modules/referrals/commission-split';
import { assertAllowedScheme, assertSafeTarget, isBlockedIp } from '../modules/webhooks/url-guard';
import { signPayload } from '../modules/webhooks/webhooks.service';
import { accountAddressSchema, accountOrContractAddressSchema } from '../stellar/address';
import { sep53Digest, verifySep53Signature } from '../stellar/signature';

const G = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const C = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

describe('stellar addresses', () => {
  it('accepts valid accounts and normalizes case', () => {
    assert.equal(accountAddressSchema.parse(G.toLowerCase()), G);
  });
  it('rejects a bad checksum that the old regex accepted', () => {
    const tampered = G.slice(0, -1) + (G.endsWith('A') ? 'B' : 'A');
    assert.equal(/^G[A-Z2-7]{55}$/.test(tampered), true);
    assert.equal(accountAddressSchema.safeParse(tampered).success, false);
  });
  it('rejects EVM addresses and contracts where an account is required', () => {
    assert.equal(accountAddressSchema.safeParse('0x742d35Cc6634C0532925a3b844Bc454e4438f44e').success, false);
    assert.equal(accountAddressSchema.safeParse(C).success, false);
    assert.equal(accountOrContractAddressSchema.safeParse(C).success, true);
  });
});

describe('SEP-53 signatures', () => {
  const kp = Keypair.random();
  const message = 'StormSale login test';
  const signature = Buffer.from(kp.sign(sep53Digest(message)));
  it('verifies base64 and hex encodings', () => {
    assert.equal(verifySep53Signature(kp.publicKey(), message, signature.toString('base64')), true);
    assert.equal(verifySep53Signature(kp.publicKey(), message, signature.toString('hex')), true);
  });
  it('rejects another key, another message, and garbage', () => {
    assert.equal(verifySep53Signature(Keypair.random().publicKey(), message, signature.toString('base64')), false);
    assert.equal(verifySep53Signature(kp.publicKey(), message + '!', signature.toString('base64')), false);
    assert.equal(verifySep53Signature(kp.publicKey(), message, 'not-a-signature'), false);
  });
  it('rejects a raw (non-SEP-53) signature of the message', () => {
    const raw = Buffer.from(kp.sign(Buffer.from(message))).toString('base64');
    assert.equal(verifySep53Signature(kp.publicKey(), message, raw), false);
  });
});

describe('commission split', () => {
  it('splits a 10% commission with a 2% recruiter override in exact stroops', () => {
    const split = calculateCommissionSplit({
      saleAmountXlm: 100,
      totalCommissionRatePercent: 10,
      sellingAffiliateAddress: G,
      recruiterAddress: Keypair.random().publicKey(),
      overrideRatePercent: 2,
    });
    assert.equal(split.totalCommissionStroops, '100000000');
    assert.equal(split.sellingAffiliateStroops, '80000000');
    assert.equal(split.recruiterOverrideStroops, '20000000');
    assert.equal(split.splitRatioLabel, '80% / 20%');
  });
  it('caps the override at the commission pool (old bug: 400 XLM from a 50 XLM pool)', () => {
    const split = calculateCommissionSplit({
      saleAmountXlm: 1000,
      totalCommissionRatePercent: 5,
      sellingAffiliateAddress: G,
      recruiterAddress: Keypair.random().publicKey(),
      overrideRatePercent: 40,
    });
    assert.equal(split.totalCommissionXlm, 50);
    assert.equal(split.recruiterOverrideCommissionXlm, 50);
    assert.equal(split.sellingAffiliateCommissionXlm, 0);
    assert.equal(split.overrideCapped, true);
    assert.equal(split.splitRatioLabel, '0% / 100%');
  });
  it('floors like the contract (amount * bps / 10_000)', () => {
    const split = calculateCommissionSplit({ saleAmountXlm: 0.0000003, totalCommissionRatePercent: 10, sellingAffiliateAddress: G });
    assert.equal(split.totalCommissionStroops, '0');
  });
});

describe('webhook SSRF guard', () => {
  it('blocks private, loopback, link-local and mapped addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0']) {
      assert.equal(isBlockedIp(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isBlockedIp(ip), false, ip);
  });
  it('requires https unless private targets are explicitly allowed', async () => {
    assert.throws(() => assertAllowedScheme('http://example.com/hook', false));
    assert.doesNotThrow(() => assertAllowedScheme('http://localhost:9000/hook', true));
    await assert.rejects(assertSafeTarget('https://127.0.0.1/hook', false));
    await assert.rejects(assertSafeTarget('https://[::1]/hook', false));
  });
});

describe('webhook signatures', () => {
  it('signs t.body with HMAC-SHA256', () => {
    const header = signPayload('whsec_test', 1700000000, '{"a":1}');
    const expected = crypto.createHmac('sha256', 'whsec_test').update('1700000000.{"a":1}').digest('hex');
    assert.equal(header, `t=1700000000,v1=${expected}`);
  });
});

describe('risk score', () => {
  it('flags burst velocity plus instant conversion as CRITICAL', () => {
    const t = new Date().toISOString();
    const score = scoreRisk({ clickTimestamp: t, conversionTimestamp: t, velocityPerMinute: 20, campaignMeanVelocity: 2, campaignStdDev: 1 });
    assert.equal(score.riskLevel, 'CRITICAL');
    assert.equal(score.isAnomaly, true);
  });
});

describe('configuration', () => {
  it('refuses to start production without security settings', () => {
    assert.throws(() => loadConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://x' }), (err: Error) => {
      for (const name of ['CORS_ORIGIN', 'JWT_SECRET', 'IP_HASH_SALT', 'STORMSALE_CONTRACT_ID', 'WEBAUTHN_RP_ID']) {
        assert.match(err.message, new RegExp(name));
      }
      return true;
    });
  });
  it('validates passkey relying-party settings', () => {
    const base = { NODE_ENV: 'development', DATABASE_URL: 'postgresql://x' };
    assert.throws(
      () => loadConfig({ ...base, WEBAUTHN_ORIGINS: 'https://app.example.com', WEBAUTHN_RP_ID: 'other.com' }),
      /parent domain/,
    );
    assert.throws(() => loadConfig({ ...base, WEBAUTHN_ORIGINS: 'https://app.example.com/' }), /bare origins/);
    const dev = loadConfig(base);
    assert.equal(dev.webauthn.rpId, 'localhost');
    assert.deepEqual(dev.webauthn.origins, ['http://localhost:5173']);
  });
  it('rejects a wildcard CORS origin and requires DATABASE_URL', () => {
    assert.throws(() => loadConfig({ NODE_ENV: 'development', DATABASE_URL: 'postgresql://x', CORS_ORIGIN: '*' }), /CORS_ORIGIN/);
    assert.throws(() => loadConfig({ NODE_ENV: 'development' }), /DATABASE_URL/);
  });
  it('accepts a complete production configuration', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://x',
      CORS_ORIGIN: 'https://app.example.com, https://staging.example.com',
      JWT_SECRET: 'x'.repeat(32),
      IP_HASH_SALT: 'y'.repeat(16),
      STORMSALE_CONTRACT_ID: C,
      STELLAR_NETWORK: 'testnet',
      WEBAUTHN_RP_ID: 'example.com',
    });
    assert.deepEqual(config.corsOrigins, ['https://app.example.com', 'https://staging.example.com']);
    assert.deepEqual(config.webauthn.origins, ['https://app.example.com', 'https://staging.example.com']);
    assert.equal(config.webauthn.rpId, 'example.com');
    assert.equal(config.stellar.rpcUrl, 'https://soroban-testnet.stellar.org');
  });
});
