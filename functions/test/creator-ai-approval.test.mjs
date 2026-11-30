import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvedDraftPatch } from '../src/creator-ai-approval.mjs';

const draft = { name: 'Miejsce', description: 'Dotychczasowy opis' };
const proposal = {
  baseline: { description: draft.description, historicalAddress: undefined },
  patch: { description: 'Proponowany opis', historicalAddress: 'Rynek' },
};

test('approval saves the stored proposal and supports an approved subset of fields', () => {
  assert.deepEqual(approvedDraftPatch(proposal, draft, []), proposal.patch);
  assert.deepEqual(approvedDraftPatch(proposal, draft, ['historicalAddress']), {
    historicalAddress: 'Rynek',
  });
  assert.equal(approvedDraftPatch(proposal, draft, ['name']), null);
  assert.equal(approvedDraftPatch(null, draft, []), null);
});

test('approval cannot overwrite intervening changes to approved fields', () => {
  const changedDraft = { ...draft, description: 'Ręczna edycja' };
  assert.equal(approvedDraftPatch(proposal, changedDraft, []), null);
  assert.deepEqual(approvedDraftPatch(proposal, changedDraft, ['historicalAddress']), {
    historicalAddress: 'Rynek',
  });
});
