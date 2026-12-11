/**
 * Privacy assertions shared by tests. A public run payload must never contain
 * question, answer, quote, chunk text, prompt or expected fields.
 */
export const PRIVATE_PROMPT = /<question>|<chunk |expected_answer|required_facts|<repair>/;

export const FORBIDDEN_PUBLIC_KEYS = Object.freeze([
  'question',
  'answer',
  'quotes',
  'expectedAnswer',
  'requiredFacts',
  'prompt',
  'chunkText',
]);
