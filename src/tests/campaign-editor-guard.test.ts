import assert from 'node:assert/strict';
import { Request, Response } from 'express';
import { OrgRole } from '@prisma/client';
import {
  ForbiddenFinancialEditError,
  UpdateCampaignInput,
  assertEditorFinancialPermissions,
  sanitizeCampaignUpdateForRole
} from '../services/campaign.service';
import { CampaignController } from '../controllers/campaign.controller';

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

function createMockReq(id: string, body: Record<string, unknown>, wallet?: string): Request {
  return {
    params: { id },
    body,
    header(name: string) {
      return name.toLowerCase() === 'x-wallet-address' ? wallet : undefined;
    }
  } as unknown as Request;
}

async function runTests() {
  let passed = 0;

  // 1. Editor can update title & description
  assert.doesNotThrow(() =>
    assertEditorFinancialPermissions('EDITOR', {
      title: 'Updated Campaign Title',
      description: 'Updated description text for campaign'
    })
  );
  passed += 1;

  // 2. Editor cannot update commissionRate
  assert.throws(
    () => assertEditorFinancialPermissions('EDITOR', { commissionRate: 25 }),
    (err: unknown) =>
      err instanceof ForbiddenFinancialEditError &&
      err.statusCode === 403 &&
      err.restrictedFields.includes('commissionRate')
  );
  passed += 1;

  // 3. Editor cannot update clearingPeriod
  assert.throws(
    () => assertEditorFinancialPermissions('EDITOR', { clearingPeriod: 43200 }),
    (err: unknown) =>
      err instanceof ForbiddenFinancialEditError &&
      err.statusCode === 403 &&
      err.restrictedFields.includes('clearingPeriod')
  );
  passed += 1;

  // 4. Sanitizer strips financial fields for EDITOR only
  const sanitizedEditor = sanitizeCampaignUpdateForRole('EDITOR', {
    title: 'New Title',
    commissionRate: 15,
    clearingPeriod: 3600
  });
  assert.equal(sanitizedEditor.title, 'New Title');
  assert.equal(sanitizedEditor.commissionRate, undefined);
  assert.equal(sanitizedEditor.clearingPeriod, undefined);
  const sanitizedAdmin = sanitizeCampaignUpdateForRole('ADMIN', {
    title: 'New Title',
    commissionRate: 15,
    clearingPeriod: 3600
  });
  assert.equal(sanitizedAdmin.commissionRate, 15);
  assert.equal(sanitizedAdmin.clearingPeriod, 3600);
  passed += 1;

  // 5-8. Controller-level tests for EDITOR, ADMIN, and MARKETING_MANAGER
  const makeController = (role: OrgRole) =>
    new CampaignController({
      campaignService: {
        createCampaign: async () => {
          throw new Error('unused');
        },
        listCampaigns: async () => [],
        getCampaign: async (id: string) =>
          ({
            id,
            organizationId: 'org-1',
            title: 'Old Title',
            description: 'Old description text'
          }) as never,
        updateCampaign: async (id: string, data: UpdateCampaignInput, actorRole?: OrgRole | null) => {
          assertEditorFinancialPermissions(actorRole, data);
          return { id, ...data } as never;
        }
      },
      resolveOrgRole: async () => role
    });

  // 5. EDITOR updates title & description -> 200
  {
    const ctrl = makeController('EDITOR');
    const res = createMockRes();
    await ctrl.updateCampaign(
      createMockReq('camp-1', { title: 'Clean Title', description: 'Clean description text' }, 'GEDITOR'),
      res as unknown as Response
    );
    assert.equal(res.statusCode, 200);
    passed += 1;
  }

  // 6. EDITOR tries to update commissionRate -> 403
  {
    const ctrl = makeController('EDITOR');
    const res = createMockRes();
    await ctrl.updateCampaign(
      createMockReq('camp-1', { title: 'Clean Title', commissionRate: 20 }, 'GEDITOR'),
      res as unknown as Response
    );
    assert.equal(res.statusCode, 403);
    passed += 1;
  }

  // 7. ADMIN updates commissionRate & clearingPeriod -> 200
  {
    const ctrl = makeController('ADMIN');
    const res = createMockRes();
    await ctrl.updateCampaign(
      createMockReq('camp-1', { commissionRate: 18, clearingPeriod: 172800 }, 'GADMIN'),
      res as unknown as Response
    );
    assert.equal(res.statusCode, 200);
    passed += 1;
  }

  // 8. MARKETING_MANAGER updates commissionRate & clearingPeriod -> 200
  {
    const ctrl = makeController('MARKETING_MANAGER');
    const res = createMockRes();
    await ctrl.updateCampaign(
      createMockReq('camp-1', { commissionRate: 12, clearingPeriod: 86400 }, 'GMGR'),
      res as unknown as Response
    );
    assert.equal(res.statusCode, 200);
    passed += 1;
  }

  console.log(`ALL ${passed} TESTS PASSED`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
