import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creatorIntentSchema, creatorTurnPermissions } from '../src/creator-ai-intent.mjs';

function permissions(action, state = {}) {
  const intent = creatorIntentSchema.parse({
    action,
    searchWeb: true,
    searchSites: [],
    useResearch: false,
    useAttachments: false,
  });
  return creatorTurnPermissions(intent, {
    pendingApproval: false,
    webSearch: true,
    emptyNewDraft: false,
    ...state,
  });
}

test('research and proposing cannot write, even for an empty draft', () => {
  assert.equal(permissions('research', { emptyNewDraft: true }).canWrite, false);
  assert.equal(permissions('propose', { emptyNewDraft: true }).canWrite, false);
  assert.equal(permissions('edit', { emptyNewDraft: true }).canWrite, true);
  assert.equal(permissions('edit').canWrite, false);
  assert.equal(permissions('edit').canPropose, true);
});

test('confirmation requires a pending proposal and cannot start a fresh search', () => {
  assert.equal(permissions('approve').confirming, false);
  assert.equal(permissions('approve').canWrite, false);
  assert.equal(permissions('approve', { pendingApproval: true }).canWrite, true);
  assert.equal(permissions('approve', { pendingApproval: true }).searchAllowed, false);
  assert.equal(permissions('reject', { pendingApproval: true }).canWrite, false);
  assert.equal(permissions('edit', { pendingApproval: true, emptyNewDraft: true }).canWrite, false);
  assert.equal(permissions('research', { webSearch: false }).searchAllowed, false);
});
