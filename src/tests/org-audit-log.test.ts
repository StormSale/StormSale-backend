import assert from 'node:assert/strict';
import {
  OrgAuditEntry,
  buildAuditLogPayload,
  normalizeAuditPagination,
  paginateAndFilterAuditLogs
} from '../services/organization.service';

let passed = 0;
function test(name: string, fn: () => void) { fn(); passed += 1; console.log(`PASS: ${name}`); }

test('builds normalized audit log payloads for member add, role update, and removal', () => {
  const added = buildAuditLogPayload({
    orgId: 'org-1',
    actorWallet: 'GADMIN',
    action: 'MEMBER_ADDED',
    targetWallet: 'GUSER',
    newRole: 'EDITOR',
    ipAddress: '10.0.0.1'
  });
  assert.equal(added.actorWallet, 'gadmin');
  assert.equal(added.previousRole, null);
  assert.equal(added.newRole, 'EDITOR');

  const removed = buildAuditLogPayload({
    orgId: 'org-1',
    actorWallet: 'GADMIN',
    action: 'MEMBER_REMOVED',
    targetWallet: 'GUSER',
    previousRole: 'EDITOR',
    newRole: null
  });
  assert.equal(removed.previousRole, 'EDITOR');
  assert.equal(removed.newRole, null);
});

test('clamps pagination bounds safely (page >= 1, 1 <= limit <= 100)', () => {
  assert.deepEqual(normalizeAuditPagination({ page: 0, limit: 500 }), { page: 1, limit: 100, skip: 0 });
  assert.deepEqual(normalizeAuditPagination({ page: 3, limit: 25 }), { page: 3, limit: 25, skip: 50 });
});

test('paginates 120+ audit log records efficiently in descending timestamp order', () => {
  const base = Date.UTC(2026, 11, 1, 0, 0, 0);
  const logs: OrgAuditEntry[] = Array.from({ length: 120 }, (_, i) => ({
    id: `log-${i}`,
    orgId: 'org-1',
    actorWallet: 'gadmin',
    action: 'ROLE_UPDATED',
    targetWallet: `guser-${i}`,
    previousRole: 'VIEWER',
    newRole: 'EDITOR',
    ipAddress: '127.0.0.1',
    timestamp: new Date(base + i * 60_000)
  }));

  const page1 = paginateAndFilterAuditLogs(logs, { page: 1, limit: 25 });
  assert.equal(page1.items.length, 25);
  assert.equal(page1.pagination.total, 120);
  assert.equal(page1.pagination.totalPages, 5);
  assert.equal(page1.items[0].id, 'log-119');

  const page5 = paginateAndFilterAuditLogs(logs, { page: 5, limit: 25 });
  assert.equal(page5.items.length, 20);
  assert.equal(page5.items[page5.items.length - 1].id, 'log-0');
});

test('filters audit logs by from/to date window', () => {
  const base = Date.UTC(2026, 11, 1, 0, 0, 0);
  const logs: OrgAuditEntry[] = Array.from({ length: 10 }, (_, i) => ({
    id: `log-${i}`,
    orgId: 'org-1',
    actorWallet: 'gadmin',
    action: 'MEMBER_ADDED',
    targetWallet: `guser-${i}`,
    previousRole: null,
    newRole: 'VIEWER',
    ipAddress: null,
    timestamp: new Date(base + i * 3600_000)
  }));

  const filtered = paginateAndFilterAuditLogs(logs, {
    from: new Date(base + 2 * 3600_000),
    to: new Date(base + 5 * 3600_000)
  });
  assert.equal(filtered.pagination.total, 4);
  assert.deepEqual(filtered.items.map((x) => x.id), ['log-5', 'log-4', 'log-3', 'log-2']);
});

console.log(`ALL ${passed} TESTS PASSED`);
