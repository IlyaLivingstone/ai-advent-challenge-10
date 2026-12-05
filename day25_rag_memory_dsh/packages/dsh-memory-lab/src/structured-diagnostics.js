/**
 * Privacy-safe diagnostics for structured-answer failures.
 *
 * Only a closed stage/shape/field triple (plus optional quote reason/count) is
 * retained. The model response text, prompts, answers, quotes, chunk text and
 * parser messages never enter this structure. `field` is a top-level schema
 * field (or `keys` for the envelope), never a value.
 */
export const STRUCTURED_STAGES = Object.freeze(['parse', 'schema']);
export const STRUCTURED_SHAPES = Object.freeze([
  'empty',
  'whole_object',
  'fenced_object',
  'prose_wrapped',
  'extracted_object',
  'multiple_objects',
  'not_object',
  'non_json',
  'invalid_json',
  'truncated_object',
  'missing_key',
  'unknown_key',
  'invalid_type',
  'required_empty',
  'invalid_value',
  'duplicate',
  'generator_draft',
  'schema',
]);
export const STRUCTURED_REASONS = Object.freeze([
  'max_quotes',
  'not_array',
  'entry_not_object',
  'chunk_id_not_string',
  'quote_empty',
  'answer_empty',
  'answer_too_long',
  'answer_code_fence',
  'answer_json_wrapper',
]);
export const STRUCTURED_FIELDS = Object.freeze([
  'status',
  'answer',
  'clarification',
  'sources',
  'quotes',
  'keys',
  'verdict',
  'covered_facts',
  'contradicted_facts',
  'reason',
]);

export function normalizeStructuredDiagnostic(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const diagnostic = {
    stage: STRUCTURED_STAGES.includes(input.stage) ? input.stage : 'schema',
    shape: STRUCTURED_SHAPES.includes(input.shape) ? input.shape : 'schema',
    field: STRUCTURED_FIELDS.includes(input.field) ? input.field : null,
  };
  if (STRUCTURED_REASONS.includes(input.reason)) diagnostic.reason = input.reason;
  if (Number.isInteger(input.count) && input.count >= 0) diagnostic.count = input.count;
  return diagnostic;
}
