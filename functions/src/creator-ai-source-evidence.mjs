import { isDeepStrictEqual } from 'node:util';

const filename = /\.(?:pdf|png|jpe?g|webp)\b/iu;
const nameKey = (name) => name?.trim().normalize('NFC').toLowerCase();

export function createSourceEvidence() {
  const records = new Map();
  return {
    remember(name, page) {
      const key = nameKey(name);
      if (!records.has(key)) records.set(key, new Set());
      records.get(key).add(page);
    },
    get found() {
      return records.size > 0;
    },
    async permitsMentions(patch, draft, required, sources) {
      let availableNames;
      for (const mention of patch.mentions ?? []) {
        const previous = draft.mentions?.find(({ id }) => id === mention.id);
        if (isDeepStrictEqual(mention, previous)) continue;
        const name = nameKey(mention.source);
        const pages = records.get(name);
        if (!required && !pages) {
          if (!name || !filename.test(name)) continue;
          availableNames ??= new Set((await sources.list()).map(({ name }) => nameKey(name)));
          if (!availableNames.has(name)) continue;
        }
        if (!mention.description?.trim() || !pages?.size) return false;
        const page = /^(?:s\.\s*|str\.\s*|strona\s+)?(\d+)$/iu.exec(
          mention.sourceNote?.trim() ?? '',
        );
        if (!pages.has(null) && (!page || !pages.has(Number(page[1])))) return false;
      }
      return true;
    },
  };
}
