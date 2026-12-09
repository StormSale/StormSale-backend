import assert from 'node:assert/strict';
import { Request, Response } from 'express';
import { OrgRole } from '@prisma/client';
import {
  ALL_ORGANIZATION_CAPABILITIES,
  MembershipLookup,
  OrganizationCapability,
  ROLE_CAPABILITIES,
  requireOrgCapability,
  roleHasCapability
} from '../middlewares/rbac.middleware';

interface MockRes {
  statusCode: number;
  body: unknown;
  status: (code: number) => MockRes;
  json: (payload: unknown) => MockRes;
}

function createMockRes(): MockRes {
  return {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    }
  };
}

function createMockReq(options: {
  params?: Record<string, string>;
  body?: Record<string, unknown>;
  wallet?: string;
}): Request {
  return {
    params: options.params ?? {},
    body: options.body ?? {},
    header(name: string) {
      return name.toLowerCase() === 'x-wallet-address' ? options.wallet : undefined;
    }
  } as unknown as Request;
}

async function runTests() {
  let passed = 0;
  const roles: OrgRole[] = ['ADMIN', 'MARKETING_MANAGER', 'EDITOR', 'FINANCE', 'VIEWER'];

  for (const role of roles) {
    for (const capability of ALL_ORGANIZATION_CAPABILITIES) {
      const expectedAllowed = ROLE_CAPABILITIES[role].includes(capability);
      assert.equal(roleHasCapability(role, capability), expectedAllowed);

      const lookup: MembershipLookup = async (organizationId, walletAddress) => ({
        organizationId,
        walletAddress,
        role,
        status: 'verified'
      });

      const mw = requireOrgCapability(capability, lookup);
      const req = createMockReq({
        params: { id: 'org-1' },
        wallet: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'
      });
      const res = createMockRes();
      let nextCalled = false;

      await mw(req, res as unknown as Response, () => {
        nextCalled = true;
      });

      if (expectedAllowed) {
        assert.equal(nextCalled, true, `${role} should be allowed ${capability}`);
      } else {
        assert.equal(nextCalled, false, `${role} should be forbidden ${capability}`);
        assert.equal(res.statusCode, 403);
      }
      passed += 1;
    }
  }

  for (const [desc, req, lookup, expectedStatus] of [
    ['missing orgId -> 400', createMockReq({ wallet: 'GABC' }), async () => null, 400],
    ['missing wallet -> 401', createMockReq({ params: { id: 'org-1' } }), async () => null, 401],
    [
      'pending membership -> 403',
      createMockReq({ body: { organizationId: 'org-2' }, wallet: 'GABC' }),
      async (organizationId: string, walletAddress: string) => ({
        organizationId,
        walletAddress,
        role: 'ADMIN' as OrgRole,
        status: 'pending'
      }),
      403
    ]
  ] as const) {
    const mw = requireOrgCapability('team:manage', lookup);
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res as unknown as Response, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false, desc);
    assert.equal(res.statusCode, expectedStatus, desc);
    passed += 1;
  }

  const cap: OrganizationCapability = 'escrow:refund';
  const mw = requireOrgCapability(cap, async (organizationId, walletAddress) => ({
    organizationId,
    walletAddress,
    role: 'FINANCE',
    status: 'verified'
  }));
  const req = createMockReq({ body: { organizationId: 'org-3' }, wallet: 'GFIN' });
  const res = createMockRes();
  let nextCalled = false;
  await mw(req, res as unknown as Response, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  passed += 1;

  console.log(`ALL ${passed} TESTS PASSED`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
