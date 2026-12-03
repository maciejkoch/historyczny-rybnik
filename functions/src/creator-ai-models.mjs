export const CREATOR_MODEL_ID = 'gemini-4-hydrogen';

// Standard global Google Cloud rates in USD per million tokens.
// https://cloud.google.com/model-garden/pricing
export const CREATOR_MODELS = {
  'gemini-4-hydrogen': {
    rates: { input: 1.5, cachedInput: 0.075, output: 7.5 },
    config: { thinkingConfig: { thinkingLevel: 'LOW' } },
  },
  'gemini-3.5-flash-lite': {
    rates: { input: 0.3, cachedInput: 0.03, output: 2.5 },
  },
};
