import { isDeepStrictEqual } from 'node:util';

const filename = /\.(?:pdf|png|jpe?g|webp)\b/iu;
const attachment =
  /za[łl][ąa]cz|\b(?:pdf|skan)\b|(?:z|w) (?:tego|tym|dodane\w*) [źz]r[óo]d[łl]|dodane\w* (?:[źz]r[óo]d[łl]|plik|dokument)/iu;
const confirmation = /^(?:zatwierdzam|zgadzam si[ęe]|tak(?:[,.! ]|$)|zapisz|dodaj tylko)/iu;
const explicitAttachment = /za[łl][ąa]cz|dodane\w* (?:[źz]r[óo]d[łl]|plik|dokument)/iu;
const webUrl = /https?:\/\/[^\s<>"\]]+/giu;
const mentionsAttachment = (text, hasRecentLink = false) => {
  const withoutUrls = text.replace(webUrl, '');
  if (filename.test(withoutUrls) || explicitAttachment.test(withoutUrls)) return true;
  return !hasRecentLink && withoutUrls === text && attachment.test(text);
};
const nameKey = (name) => name?.trim().normalize('NFC').toLowerCase();

export function sourceRequested(message, history) {
  const recent = history.slice(-2);
  const hasRecentLink = recent.some(({ text }) => /https?:\/\//iu.test(text));
  if (mentionsAttachment(message, hasRecentLink)) return true;
  if (!confirmation.test(message)) return false;
  return recent.some(({ text }) => mentionsAttachment(text, hasRecentLink));
}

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
