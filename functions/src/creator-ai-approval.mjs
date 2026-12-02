import { isDeepStrictEqual } from 'node:util';

export function approvedDraftPatch(proposal, draft) {
  if (!proposal) return null;
  if (
    !Object.keys(proposal.patch).every((field) =>
      isDeepStrictEqual(draft[field], proposal.baseline[field]),
    )
  )
    return null;
  return proposal.patch;
}
