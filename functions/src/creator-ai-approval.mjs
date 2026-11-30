import { isDeepStrictEqual } from 'node:util';

export function approvedDraftPatch(proposal, draft, fields) {
  if (!proposal) return null;
  const approvedFields = fields.length ? fields : Object.keys(proposal.patch);
  if (
    !approvedFields.every(
      (field) =>
        Object.hasOwn(proposal.patch, field) &&
        isDeepStrictEqual(draft[field], proposal.baseline[field]),
    )
  )
    return null;
  return Object.fromEntries(approvedFields.map((field) => [field, proposal.patch[field]]));
}
