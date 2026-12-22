import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { sep53Digest } from '../stellar/signature';
import { startTestDatabase } from './helpers/database';
import { randomTxHash, startHarness, type Harness } from './helpers/harness';
import { SoftAuthenticator } from './helpers/soft-authenticator';

let database: Awaited<ReturnType<typeof startTestDatabase>>;
let h: Harness;

before(async () => {
  database = await startTestDatabase();
  h = await startHarness(database.url);
});

after(async () => {
  await h?.close();
  await database?.stop();
});

const newWallet = async () => {
  const keypair = Keypair.random();
  return { keypair, address: keypair.publicKey(), token: await h.login(keypair) };
};

describe('platform', () => {
  it('health checks the database on /health and /api/health', async () => {
    for (const path of ['/health', '/api/health']) {
      const res = await h.request('GET', path);
      assert.equal(res.status, 200);
      assert.equal(res.body.database, 'up');
    }
  });

  it('returns JSON 404s and 400 for malformed JSON', async () => {
    assert.equal((await h.request('GET', '/api/nope')).status, 404);
    const bad = await h.request('POST', '/api/users', { raw: '{"walletAddress":' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'Malformed JSON body');
  });

  it('only grants CORS to configured origins', async () => {
    const allowed = await h.request('GET', '/api/health', { headers: { Origin: 'http://localhost:5173' } });
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const denied = await h.request('GET', '/api/health', { headers: { Origin: 'https://evil.example' } });
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
  });

  it('sends security headers and hides x-powered-by', async () => {
    const res = await h.request('GET', '/api/health');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.ok(res.headers.get('x-content-type-options'));
  });
});

describe('auth (passkeys)', () => {
  it('enrolls a passkey with an ownership proof and exposes /me', async () => {
    const wallet = await newWallet();
    h.chain.roles.set(wallet.address, 'Advertiser');
    const me = await h.request('GET', '/api/auth/me', { token: wallet.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.address, wallet.address);
    assert.equal(me.body.onChainRole, 'Advertiser');
    assert.equal(me.body.isAdmin, false);
  });

  it('signs a returning user in with the same passkey and no address', async () => {
    const kp = Keypair.random();
    const device = new SoftAuthenticator();
    await h.login(kp, device);
    const res = await h.passkeyLogin(device);
    assert.equal(res.status, 200);
    assert.equal(res.body.address, kp.publicKey());
    const me = await h.request('GET', '/api/auth/me', { token: res.body.token });
    assert.equal(me.body.address, kp.publicKey());
  });

  it('refuses to enroll a passkey for an account the caller cannot sign for', async () => {
    const victim = Keypair.random().publicKey();
    const started = await h.request('POST', '/api/auth/passkey/register/options', { body: { address: victim } });
    const response = new SoftAuthenticator().create(started.body.options);
    const forged = Buffer.from(Keypair.random().sign(sep53Digest(started.body.ownershipMessage))).toString('base64');
    const res = await h.request('POST', '/api/auth/passkey/register/verify', {
      body: { address: victim, response, ownershipSignature: forged },
    });
    assert.equal(res.status, 401);
    assert.equal(await h.ctx.db.passkeyCredential.count({ where: { address: victim } }), 0);
  });

  it('rejects a challenge issued for a different account', async () => {
    const owner = Keypair.random();
    const other = Keypair.random();
    const started = await h.request('POST', '/api/auth/passkey/register/options', { body: { address: other.publicKey() } });
    const response = new SoftAuthenticator().create(started.body.options);
    const sig = Buffer.from(owner.sign(sep53Digest(started.body.ownershipMessage))).toString('base64');
    const res = await h.request('POST', '/api/auth/passkey/register/verify', {
      body: { address: owner.publicKey(), response, ownershipSignature: sig },
    });
    assert.equal(res.status, 401);
  });

  it('rejects ceremonies from another origin and without user verification', async () => {
    const kp = Keypair.random();
    await assert.rejects(h.login(kp, new SoftAuthenticator('https://evil.example', 'localhost')));
    await assert.rejects(h.login(kp, new SoftAuthenticator('http://localhost:5173', 'evil.example')));
    await assert.rejects(h.login(kp, new SoftAuthenticator('http://localhost:5173', 'localhost', false)));
  });

  it('makes login challenges single-use', async () => {
    const device = new SoftAuthenticator();
    await h.login(Keypair.random(), device);
    const started = await h.request('POST', '/api/auth/passkey/login/options', { body: {} });
    const response = device.get(started.body.options);
    const first = await h.request('POST', '/api/auth/passkey/login/verify', { body: { response } });
    assert.equal(first.status, 200);
    const replay = await h.request('POST', '/api/auth/passkey/login/verify', { body: { response } });
    assert.equal(replay.status, 401);
  });

  it('rejects a forged assertion signature', async () => {
    const device = new SoftAuthenticator();
    await h.login(Keypair.random(), device);
    const started = await h.request('POST', '/api/auth/passkey/login/options', { body: {} });
    const response = device.get(started.body.options);
    response.response.signature = Buffer.from(crypto.randomBytes(70)).toString('base64url');
    const res = await h.request('POST', '/api/auth/passkey/login/verify', { body: { response } });
    assert.equal(res.status, 401);
  });

  it('tells the client when a passkey is not linked yet', async () => {
    const stranger = new SoftAuthenticator();
    stranger.create({ challenge: 'AAAAAAAAAAAAAAAAAAAAAA', user: { id: 'dXNlcg' } }); // local-only passkey
    const res = await h.passkeyLogin(stranger);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'PASSKEY_NOT_REGISTERED');
  });

  it('lists devices and revoking one ends its sessions', async () => {
    const kp = Keypair.random();
    const laptop = new SoftAuthenticator();
    const phone = new SoftAuthenticator();
    const laptopToken = await h.login(kp, laptop);
    const phoneToken = await h.login(kp, phone);

    const list = await h.request('GET', '/api/auth/passkeys', { token: laptopToken });
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 2);
    const phoneEntry = list.body.find((p: { current: boolean }) => !p.current);

    const other = await newWallet();
    assert.equal((await h.request('DELETE', `/api/auth/passkeys/${phoneEntry.id}`, { token: other.token })).status, 404);
    assert.equal((await h.request('DELETE', `/api/auth/passkeys/${phoneEntry.id}`, { token: laptopToken })).status, 204);

    assert.equal((await h.request('GET', '/api/auth/me', { token: phoneToken })).status, 401);
    assert.equal((await h.request('GET', '/api/auth/me', { token: laptopToken })).status, 200);
    assert.equal((await h.passkeyLogin(phone)).body.code, 'PASSKEY_NOT_REGISTERED');
  });

  it('rejects missing, malformed and forged tokens', async () => {
    assert.equal((await h.request('GET', '/api/auth/me')).status, 401);
    assert.equal((await h.request('GET', '/api/auth/me', { headers: { Authorization: 'Basic abc' } })).status, 401);
    assert.equal((await h.request('GET', '/api/auth/me', { token: 'eyJhbGciOiJIUzI1NiJ9.e30.x' })).status, 401);
  });

  it('wallet-signature sign-in is gone', async () => {
    assert.equal((await h.request('POST', '/api/auth/challenge', { body: {} })).status, 404);
    assert.equal((await h.request('POST', '/api/auth/verify', { body: {} })).status, 404);
  });

  it('treats ADMIN_ADDRESSES and the on-chain Admin role as platform admins', async () => {
    const token = await h.login(h.admin);
    assert.equal((await h.request('GET', '/api/auth/me', { token })).body.isAdmin, true);

    const chainAdmin = await newWallet();
    assert.equal((await h.request('GET', '/api/auth/me', { token: chainAdmin.token })).body.isAdmin, false);
    h.chain.roles.set(chainAdmin.address, 'Admin');
    assert.equal((await h.request('GET', '/api/auth/me', { token: chainAdmin.token })).body.isAdmin, true);

    h.chain.available = false; // RPC down: fail closed for on-chain admins, env admins unaffected
    try {
      assert.equal((await h.request('GET', '/api/auth/me', { token: chainAdmin.token })).body.isAdmin, false);
      assert.equal((await h.request('GET', '/api/auth/me', { token })).body.isAdmin, true);
    } finally {
      h.chain.available = true;
      h.chain.roles.delete(chainAdmin.address);
    }
  });
});

describe('admin api', () => {
  it('is admin-only', async () => {
    const user = await newWallet();
    assert.equal((await h.request('GET', '/api/admin/overview')).status, 401);
    assert.equal((await h.request('GET', '/api/admin/overview', { token: user.token })).status, 403);
  });

  it('returns an overview with chain status and counts', async () => {
    const token = await h.login(h.admin);
    h.chain.paused = true;
    const res = await h.request('GET', '/api/admin/overview', { token });
    h.chain.paused = false;
    assert.equal(res.status, 200);
    assert.equal(res.body.chain.paused, true);
    assert.equal(res.body.chain.rpcReachable, true);
    assert.ok(res.body.counts.users >= 1);
    assert.ok(res.body.counts.activePasskeys >= 1);
    assert.equal(res.body.auth.passkeyRpId, 'localhost');
  });

  it('lists users with passkey counts and supports search', async () => {
    const token = await h.login(h.admin);
    const user = await newWallet();
    const res = await h.request('GET', `/api/admin/users?search=${user.address.slice(0, 20).toLowerCase()}`, { token });
    assert.equal(res.status, 200);
    const row = res.body.items.find((u: { walletAddress: string }) => u.walletAddress === user.address);
    assert.ok(row);
    assert.equal(row.passkeys, 1);
  });

  it('records contract actions with a tx hash and server actions automatically', async () => {
    const token = await h.login(h.admin);
    const bad = await h.request('POST', '/api/admin/audit-log', { token, body: { action: 'CONTRACT_PAUSE', txHash: 'nope' } });
    assert.equal(bad.status, 400);
    const notContract = await h.request('POST', '/api/admin/audit-log', {
      token,
      body: { action: 'AFFILIATE_PAUSE', txHash: randomTxHash() },
    });
    assert.equal(notContract.status, 400);

    const txHash = randomTxHash();
    const ok = await h.request('POST', '/api/admin/audit-log', {
      token,
      body: { action: 'CONTRACT_PAUSE', txHash, reason: 'incident drill' },
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.actor, h.admin.publicKey());

    const log = await h.request('GET', '/api/admin/audit-log?action=CONTRACT_PAUSE', { token });
    assert.equal(log.status, 200);
    assert.ok(log.body.items.some((e: { txHash: string }) => e.txHash === txHash));
  });
});

describe('users', () => {
  it('registers with a canonical (uppercase) address and updates the workspace role', async () => {
    const address = Keypair.random().publicKey();
    const created = await h.request('POST', '/api/users', { body: { walletAddress: address.toLowerCase() } });
    assert.equal(created.status, 200);
    assert.equal(created.body.walletAddress, address);
    assert.equal(created.body.role, 'AFFILIATE');

    const updated = await h.request('POST', '/api/users', { body: { walletAddress: address, role: 'advertiser' } });
    assert.equal(updated.body.role, 'ADVERTISER');

    const profile = await h.request('GET', `/api/users/${address}`);
    assert.equal(profile.status, 200);
    assert.equal(profile.body.onChainRole, 'Affiliate');
  });

  it('rejects invalid addresses and unknown roles', async () => {
    assert.equal((await h.request('POST', '/api/users', { body: { walletAddress: 'GBADADDRESS' } })).status, 400);
    const res = await h.request('POST', '/api/users', { body: { walletAddress: Keypair.random().publicKey(), role: 'ADMIN' } });
    assert.equal(res.status, 400);
    assert.equal((await h.request('GET', `/api/users/${Keypair.random().publicKey()}`)).status, 404);
  });
});

describe('campaigns', () => {
  it('lets the on-chain advertiser publish and update metadata', async () => {
    const adv = await newWallet();
    h.chain.addCampaign(101, adv.address, { commissionRateBps: 1000, budgetStroops: 5_000_000_000n });
    const body = { campaignId: 101, txHash: randomTxHash(), name: 'Spring Sale', productUrl: 'https://shop.example/p', brand: 'Acme' };

    const created = await h.request('POST', '/api/campaigns', { token: adv.token, body });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.campaignId, 101);
    assert.equal(created.body.advertiserAddress, adv.address);
    assert.equal(created.body.verifiedOnChain, true);
    assert.equal(created.body.onChainSnapshot.commissionRatePercent, 10);
    assert.equal(created.body.onChainSnapshot.budgetXlm, 500);

    const updated = await h.request('POST', '/api/campaigns', { token: adv.token, body: { ...body, name: 'Spring Sale v2' } });
    assert.equal(updated.status, 200);

    const fetched = await h.request('GET', '/api/campaigns/101');
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.name, 'Spring Sale v2');
    assert.equal((await h.request('GET', `/api/campaigns/${fetched.body.id}`)).body.campaignId, 101);
  });

  it('requires a session and refuses anyone but the on-chain advertiser', async () => {
    const adv = await newWallet();
    const intruder = await newWallet();
    h.chain.addCampaign(102, adv.address);
    const body = { campaignId: 102, txHash: randomTxHash(), name: 'Mine' };

    assert.equal((await h.request('POST', '/api/campaigns', { body })).status, 401);
    assert.equal((await h.request('POST', '/api/campaigns', { token: intruder.token, body })).status, 403);
    const spoof = await h.request('POST', '/api/campaigns', { token: intruder.token, body: { ...body, advertiserAddress: adv.address } });
    assert.equal(spoof.status, 403);
  });

  it('returns 404 for campaigns that do not exist on-chain and 502 when the RPC is down', async () => {
    const adv = await newWallet();
    const missing = await h.request('POST', '/api/campaigns', { token: adv.token, body: { campaignId: 999999, txHash: randomTxHash(), name: 'Ghost' } });
    assert.equal(missing.status, 404);

    h.chain.addCampaign(103, adv.address);
    h.chain.available = false;
    try {
      const down = await h.request('POST', '/api/campaigns', { token: adv.token, body: { campaignId: 103, txHash: randomTxHash(), name: 'X' } });
      assert.equal(down.status, 502);
    } finally {
      h.chain.available = true;
    }
  });

  it('validates input (txHash, javascript: URLs)', async () => {
    const adv = await newWallet();
    h.chain.addCampaign(104, adv.address);
    const badHash = await h.request('POST', '/api/campaigns', { token: adv.token, body: { campaignId: 104, txHash: 'abc', name: 'X' } });
    assert.equal(badHash.status, 400);
    const xss = await h.request('POST', '/api/campaigns', {
      token: adv.token,
      body: { campaignId: 104, txHash: randomTxHash(), name: 'X', productUrl: 'javascript:alert(1)' },
    });
    assert.equal(xss.status, 400);
  });

  it('lists with pagination', async () => {
    const adv = await newWallet();
    for (const id of [105, 106]) {
      h.chain.addCampaign(id, adv.address);
      const created = await h.request('POST', '/api/campaigns', { token: adv.token, body: { campaignId: id, txHash: randomTxHash(), name: `Page ${id}` } });
      assert.equal(created.status, 201);
    }
    const res = await h.request('GET', '/api/campaigns?limit=1');
    assert.equal(res.status, 200);
    assert.equal(res.body.items.length, 1);
    assert.ok(res.body.nextCursor);
    const next = await h.request('GET', `/api/campaigns?limit=1&cursor=${res.body.nextCursor}`);
    assert.notEqual(next.body.items[0].id, res.body.items[0].id);
  });
});

describe('organizations', () => {
  it('makes the creator an ADMIN member and enforces org roles', async () => {
    const owner = await newWallet();
    const viewer = await newWallet();
    const outsider = await newWallet();

    const org = await h.request('POST', '/api/organizations', { token: owner.token, body: { name: 'Acme Corp' } });
    assert.equal(org.status, 201);
    assert.equal(org.body.ownerAddress, owner.address);
    assert.equal(org.body.members[0].role, 'ADMIN');

    const add = await h.request('POST', `/api/organizations/${org.body.id}/members`, {
      token: owner.token,
      body: { walletAddress: viewer.address, name: 'Val', role: 'VIEWER' },
    });
    assert.equal(add.status, 201);
    assert.equal(add.body.addedBy, owner.address);

    assert.equal((await h.request('GET', `/api/organizations/${org.body.id}`, { token: viewer.token })).status, 200);
    assert.equal((await h.request('GET', `/api/organizations/${org.body.id}`, { token: outsider.token })).status, 403);

    const viewerAdds = await h.request('POST', `/api/organizations/${org.body.id}/members`, {
      token: viewer.token,
      body: { walletAddress: outsider.address, name: 'Eve', role: 'ADMIN' },
    });
    assert.equal(viewerAdds.status, 403);

    const ownerMember = org.body.members[0];
    const removeOwner = await h.request('DELETE', `/api/organizations/${org.body.id}/members/${ownerMember.id}`, { token: owner.token });
    assert.equal(removeOwner.status, 400);

    const removeViewer = await h.request('DELETE', `/api/organizations/${org.body.id}/members/${add.body.id}`, { token: owner.token });
    assert.equal(removeViewer.status, 200);
  });

  it('cannot remove a member through another organization (IDOR)', async () => {
    const a = await newWallet();
    const b = await newWallet();
    const orgA = await h.request('POST', '/api/organizations', { token: a.token, body: { name: 'Org A' } });
    const orgB = await h.request('POST', '/api/organizations', { token: b.token, body: { name: 'Org B' } });
    const memberOfB = orgB.body.members[0].id;
    const res = await h.request('DELETE', `/api/organizations/${orgA.body.id}/members/${memberOfB}`, { token: a.token });
    assert.equal(res.status, 404);
  });
});

describe('referrals', () => {
  it('derives tiers, rejects cycles, depth > 2 and third-party registrations', async () => {
    const top = await newWallet();
    const mid = await newWallet();
    const leaf = await newWallet();
    const stranger = await newWallet();

    const r1 = await h.request('POST', '/api/referrals', { token: top.token, body: { recruiterAddress: top.address, childAddress: mid.address } });
    assert.equal(r1.status, 201);
    assert.equal(r1.body.tier, 1);

    const r2 = await h.request('POST', '/api/referrals', { token: leaf.token, body: { recruiterAddress: mid.address, childAddress: leaf.address } });
    assert.equal(r2.status, 201);
    assert.equal(r2.body.tier, 2);

    const tooDeep = await h.request('POST', '/api/referrals', { token: leaf.token, body: { recruiterAddress: leaf.address, childAddress: stranger.address } });
    assert.equal(tooDeep.status, 400);

    const cycle = await h.request('POST', '/api/referrals', { token: mid.token, body: { recruiterAddress: mid.address, childAddress: top.address } });
    assert.equal(cycle.status, 400);

    const thirdParty = await h.request('POST', '/api/referrals', {
      token: stranger.token,
      body: { recruiterAddress: top.address, childAddress: Keypair.random().publicKey() },
    });
    assert.equal(thirdParty.status, 403);

    const tree = await h.request('GET', `/api/referrals/recruiter/${top.address}`);
    assert.equal(tree.body.directRecruitsCount, 1);
    assert.equal(tree.body.secondTierRecruitsCount, 1);
  });

  it('record-sale is admin-only and increments atomically', async () => {
    const recruiter = await newWallet();
    const child = await newWallet();
    await h.request('POST', '/api/referrals', { token: child.token, body: { recruiterAddress: recruiter.address, childAddress: child.address } });
    const body = { childAddress: child.address, saleAmountXlm: 100, overrideEarnedXlm: 2 };
    assert.equal((await h.request('POST', '/api/referrals/record-sale', { token: child.token, body })).status, 403);

    const adminToken = await h.login(h.admin);
    await Promise.all([1, 2, 3].map(() => h.request('POST', '/api/referrals/record-sale', { token: adminToken, body })));
    const tree = await h.request('GET', `/api/referrals/recruiter/${recruiter.address}`);
    assert.equal(tree.body.tree[0].salesCount, 3);
    assert.equal(tree.body.totalSalesVolumeXlm, 300);
  });

  it('commission-split caps the override', async () => {
    const res = await h.request('POST', '/api/referrals/commission-split', {
      body: { saleAmountXlm: 1000, totalCommissionRatePercent: 5, sellingAffiliateAddress: Keypair.random().publicKey(), recruiterAddress: Keypair.random().publicKey(), overrideRatePercent: 40 },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.recruiterOverrideCommissionXlm, 50);
  });
});

describe('fraud', () => {
  it('admin-only telemetry; affiliates see only their own profile; pause needs records', async () => {
    const adv = await newWallet();
    const affiliate = await newWallet();
    const other = await newWallet();
    const adminToken = await h.login(h.admin);
    h.chain.addCampaign(201, adv.address);
    await h.request('POST', '/api/campaigns', { token: adv.token, body: { campaignId: 201, txHash: randomTxHash(), name: 'Fraud test' } });

    const now = new Date().toISOString();
    const evalBody = { campaignId: '201', affiliateAddress: affiliate.address, clickTimestamp: now, conversionTimestamp: now, velocityPerMinute: 30, campaignMeanVelocity: 2, campaignStdDev: 1 };
    assert.equal((await h.request('POST', '/api/fraud/eval', { token: affiliate.token, body: evalBody })).status, 403);
    const scored = await h.request('POST', '/api/fraud/eval', { token: adminToken, body: evalBody });
    assert.equal(scored.status, 200);
    assert.equal(scored.body.riskLevel, 'CRITICAL');
    assert.equal(scored.body.isPaused, true);

    const flags = await h.request('GET', '/api/admin/fraud/flags', { token: adminToken });
    assert.ok(flags.body.items.some((f: { affiliateAddress: string; isPaused: boolean }) => f.affiliateAddress === affiliate.address && f.isPaused));

    assert.equal((await h.request('GET', `/api/fraud/affiliate/${affiliate.address}`, { token: affiliate.token })).status, 200);
    assert.equal((await h.request('GET', `/api/fraud/affiliate/${affiliate.address}`, { token: other.token })).status, 403);

    assert.equal((await h.request('POST', `/api/fraud/affiliate/${affiliate.address}/pause`, { token: affiliate.token, body: { isPaused: false } })).status, 403);
    const unpause = await h.request('POST', `/api/fraud/affiliate/${affiliate.address}/pause`, { token: adminToken, body: { isPaused: false } });
    assert.equal(unpause.status, 200);
    const audit = await h.request('GET', '/api/admin/audit-log?action=AFFILIATE_UNPAUSE', { token: adminToken });
    assert.ok(audit.body.items.some((e: { target: string }) => e.target === affiliate.address));
    const noRecords = await h.request('POST', `/api/fraud/affiliate/${other.address}/pause`, { token: adminToken, body: { isPaused: true } });
    assert.equal(noRecords.status, 404);
  });
});

describe('short links', () => {
  it('creates for the signed-in affiliate, hashes IPs and can redirect', async () => {
    const adv = await newWallet();
    const aff = await newWallet();
    h.chain.addCampaign(301, adv.address);
    await h.request('POST', '/api/campaigns', { token: adv.token, body: { campaignId: 301, txHash: randomTxHash(), name: 'Links' } });

    const bad = await h.request('POST', '/api/links', { token: aff.token, body: { campaignId: '301', targetUrl: 'javascript:alert(1)' } });
    assert.equal(bad.status, 400);

    const link = await h.request('POST', '/api/links', { token: aff.token, body: { campaignId: '301', targetUrl: 'https://shop.example/?ref=x', slug: 'Spring-Promo' } });
    assert.equal(link.status, 201);
    assert.equal(link.body.slug, 'spring-promo');
    assert.equal(link.body.affiliateWallet, aff.address);

    const resolved = await h.request('GET', '/api/links/spring-promo?subId=tw');
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.clicksCount, 1);
    const click = await h.ctx.db.click.findFirstOrThrow({ where: { affiliateWallet: aff.address } });
    assert.match(click.ipHash, /^[0-9a-f]{64}$/);

    const redirect = await h.request('GET', '/api/links/spring-promo?redirect=1');
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get('location'), 'https://shop.example/?ref=x');

    const dup = await h.request('POST', '/api/links', { token: aff.token, body: { campaignId: '301', targetUrl: 'https://a.example', slug: 'spring-promo' } });
    assert.equal(dup.status, 409);
  });
});

describe('webhooks', () => {
  let receiver: http.Server;
  let receiverUrl: string;
  const received: Array<{ headers: http.IncomingHttpHeaders; body: string; path: string }> = [];
  const statusByPath: Record<string, number[]> = {};

  before(async () => {
    receiver = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, body, path: req.url ?? '' });
        const queue = statusByPath[req.url ?? ''] ?? [];
        res.statusCode = queue.length ? queue.shift()! : 200;
        res.end('ack');
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    receiverUrl = `http://127.0.0.1:${(receiver.address() as { port: number }).port}`;
  });
  after(() => new Promise<void>((resolve) => receiver.close(() => resolve())));

  it('returns a generated secret once, never in listings, and signs deliveries with it', async () => {
    const owner = await newWallet();
    const created = await h.request('POST', '/api/webhooks', {
      token: owner.token,
      body: { name: 'Sales hook', url: `${receiverUrl}/ok`, events: ['sale.logged'] },
    });
    assert.equal(created.status, 201);
    assert.match(created.body.secret, /^whsec_/);

    const mine = await h.request('GET', '/api/webhooks/mine', { token: owner.token });
    assert.equal(mine.body.length, 1);
    assert.equal('secret' in mine.body[0], false);

    const test = await h.request('POST', `/api/webhooks/${created.body.id}/test`, { token: owner.token });
    assert.equal(test.status, 200);
    assert.equal(test.body.httpStatusCode, 200);
    const delivered = received.at(-1)!;
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(String(delivered.headers['x-stormsale-signature']))!;
    const expected = crypto.createHmac('sha256', created.body.secret).update(`${t}.${delivered.body}`).digest('hex');
    assert.equal(v1, expected);
    assert.equal(JSON.parse(delivered.body).event, 'ping.test');
  });

  it('uses secretHash as the key, retries 5xx, honours 410 and checks subscriptions', async () => {
    const owner = await newWallet();
    const stranger = await newWallet();
    const secretHash = crypto.createHash('sha256').update('client-secret').digest('hex');
    const hook = await h.request('POST', '/api/webhooks', {
      token: owner.token,
      body: { name: 'Flaky', url: `${receiverUrl}/flaky`, events: ['sale.logged'], secretHash },
    });
    assert.equal('secret' in hook.body, false);

    assert.equal((await h.request('POST', `/api/webhooks/${hook.body.id}/dispatch`, { token: stranger.token, body: { event: 'sale.logged' } })).status, 403);
    assert.equal((await h.request('POST', `/api/webhooks/${hook.body.id}/dispatch`, { token: owner.token, body: { event: 'payout.claimed' } })).status, 400);

    statusByPath['/flaky'] = [500, 503, 200];
    const retried = await h.request('POST', `/api/webhooks/${hook.body.id}/dispatch`, { token: owner.token, body: { event: 'sale.logged', payload: { campaignId: 1 } } });
    assert.equal(retried.body.attempts.length, 3);
    assert.equal(retried.body.httpStatusCode, 200);
    const last = received.at(-1)!;
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(String(last.headers['x-stormsale-signature']))!;
    assert.equal(v1, crypto.createHmac('sha256', secretHash).update(`${t}.${last.body}`).digest('hex'));

    statusByPath['/flaky'] = [410];
    const gone = await h.request('POST', `/api/webhooks/${hook.body.id}/dispatch`, { token: owner.token, body: { event: 'sale.logged' } });
    assert.equal(gone.body.httpStatusCode, 410);
    const paused = await h.request('POST', `/api/webhooks/${hook.body.id}/dispatch`, { token: owner.token, body: { event: 'sale.logged' } });
    assert.equal(paused.status, 409);

    const deliveries = await h.request('GET', `/api/webhooks/${hook.body.id}/deliveries`, { token: owner.token });
    assert.equal(deliveries.body.length, 2);

    assert.equal((await h.request('DELETE', `/api/webhooks/${hook.body.id}`, { token: stranger.token })).status, 403);
    assert.equal((await h.request('DELETE', `/api/webhooks/${hook.body.id}`, { token: owner.token })).status, 200);
  });

  it('reports a destination that never answers as status 0 with an error', async () => {
    const owner = await newWallet();
    const hook = await h.request('POST', '/api/webhooks', {
      token: owner.token,
      body: { name: 'Dead', url: 'http://127.0.0.1:1/dead', events: ['*'] },
    });
    const res = await h.request('POST', `/api/webhooks/${hook.body.id}/test`, { token: owner.token });
    assert.equal(res.body.httpStatusCode, 0);
    assert.ok(res.body.error);
    assert.equal(res.body.attempts.length, 3);
  });
});
