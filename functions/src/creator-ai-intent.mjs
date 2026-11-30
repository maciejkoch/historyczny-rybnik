import { z } from 'zod';

// The model classifies the task. Access, consent state and available sources still come from the application.
export const creatorIntentSchema = z.strictObject({
  action: z.enum(['answer', 'research', 'propose', 'edit', 'approve', 'reject']),
  searchWeb: z.boolean(),
  searchSites: z.array(z.string().min(1).max(80)).max(5),
  useResearch: z.boolean(),
  useAttachments: z.boolean(),
});

export function creatorTurnPermissions(intent, { pendingApproval, webSearch, emptyNewDraft }) {
  const confirming = pendingApproval && intent.action === 'approve';
  const editingRequested = confirming || ['edit', 'propose'].includes(intent.action);
  return {
    confirming,
    editingRequested,
    canWrite: confirming || (!pendingApproval && emptyNewDraft && intent.action === 'edit'),
    canPropose: ['edit', 'propose'].includes(intent.action),
    searchAllowed: webSearch && intent.searchWeb && !['approve', 'reject'].includes(intent.action),
  };
}
