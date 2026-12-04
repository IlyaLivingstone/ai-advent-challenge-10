import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeChunkText, verifyCitations } from '../src/quotes.js';

function hit(chunkId, text, rank = 1, file = 'docs/fixture-guide.md', section = 'Retention') {
  return { rank, chunk_id: chunkId, file, section, text };
}

const TEXT_A = 'The fixture corpus keeps raw evidence for 14 days.';
const TEXT_B = 'The synthetic index stores 98 chunks in structured mode.';
const QUOTE_A = 'The fixture corpus keeps raw evidence for 14 days.';

test('an exact substring is verified and sources are canonicalized from the chunk', () => {
  const result = verifyCitations({
    draftSources: [{
      source: 'model-invented-path.md',
      section: 'Invented',
      chunk_id: '0000000000000001',
    }],
    draftQuotes: [{ chunk_id: '0000000000000001', quote: QUOTE_A }],
    hits: [hit('0000000000000001', TEXT_A)],
  });
  assert.equal(result.quoteVerification, 'ok');
  assert.deepEqual(result.sources, [{
    source: 'docs/fixture-guide.md',
    section: 'Retention',
    chunk_id: '0000000000000001',
  }]);
  assert.deepEqual(result.quotes, [{ chunk_id: '0000000000000001', quote: QUOTE_A }]);
  assert.equal(result.draftQuoteCount, 1);
  assert.equal(result.verifiedQuoteCount, 1);
  assert.equal(result.quoteCount, 1);
  assert.equal(result.unsupportedQuoteCount, 0);
  assert.equal(result.finalUnsupportedQuoteCount, 0);
  assert.deepEqual(result.errors, []);
});

test('case, inner whitespace and punctuation changes are not literal', () => {
  const variants = [
    'the fixture corpus keeps raw evidence for 14 days.',
    'The  fixture corpus keeps raw evidence for 14 days.',
    'The fixture corpus keeps raw evidence for 14 days!!',
    'The fixture corpus keeps raw evidence … 14 days.',
    'The fixture corpus keeps raw evidence\nfor 14 days.',
  ];
  for (const quote of variants) {
    const result = verifyCitations({
      draftSources: [{ source: 'x', section: 'y', chunk_id: '0000000000000001' }],
      draftQuotes: [{ chunk_id: '0000000000000001', quote }],
      hits: [hit('0000000000000001', TEXT_A)],
    });
    assert.equal(result.quotes.length, 0, quote);
    assert.equal(result.quoteVerification, 'failed');
    assert.equal(result.unsupportedQuoteCount, 1);
    assert.ok(result.errors.some((entry) => entry.code === 'invalid_not_literal'));
  }
});

test('NFC normalization and CRLF→LF are the only allowed equivalences', () => {
  const composed = 'Café evidence stays raw for 14 days.';
  const decomposed = composed.normalize('NFD');
  const nfc = verifyCitations({
    draftSources: [{ source: 'x', section: 'y', chunk_id: '0000000000000001' }],
    draftQuotes: [{ chunk_id: '0000000000000001', quote: decomposed }],
    hits: [hit('0000000000000001', composed)],
  });
  assert.equal(nfc.quoteVerification, 'ok');

  const crlf = verifyCitations({
    draftSources: [{ source: 'x', section: 'y', chunk_id: '0000000000000001' }],
    draftQuotes: [{ chunk_id: '0000000000000001', quote: 'line one\nline two raw evidence' }],
    hits: [hit('0000000000000001', 'line one\r\nline two raw evidence')],
  });
  assert.equal(crlf.quoteVerification, 'ok');
  assert.equal(normalizeChunkText('a\r\nb\rc'), 'a\nb\nc');
});

test('quote length boundaries are 20..400 characters after trimming', () => {
  const exact20 = 'abcdefghijklmnopqrst';
  const exact400 = 'x'.repeat(400);
  const long401 = 'x'.repeat(401);
  const short19 = 'abcdefghijklmnopqrs';
  const cases = [
    [exact20, 'ok'],
    [`  ${exact20}  `, 'ok'],
    [exact400, 'ok'],
    [short19, 'failed'],
    [long401, 'failed'],
  ];
  for (const [quote, expected] of cases) {
    const result = verifyCitations({
      draftSources: [{ source: 'x', section: 'y', chunk_id: '0000000000000001' }],
      draftQuotes: [{ chunk_id: '0000000000000001', quote }],
      hits: [hit('0000000000000001', `${exact20} ${exact400}`)],
    });
    assert.equal(result.quoteVerification, expected, `${quote.length} chars`);
  }
});

test('unknown chunk and quote without a declared source are dropped', () => {
  const unknown = verifyCitations({
    draftSources: [{ source: 'x', section: 'y', chunk_id: 'ffffffffffffffff' }],
    draftQuotes: [{ chunk_id: 'ffffffffffffffff', quote: QUOTE_A }],
    hits: [hit('0000000000000001', TEXT_A)],
  });
  assert.equal(unknown.quoteCount, 0);
  assert.ok(unknown.errors.some((entry) => entry.code === 'invalid_unknown_chunk'));

  const noSource = verifyCitations({
    draftSources: [],
    draftQuotes: [{ chunk_id: '0000000000000001', quote: QUOTE_A }],
    hits: [hit('0000000000000001', TEXT_A)],
  });
  assert.equal(noSource.quoteCount, 0);
  assert.ok(noSource.errors.some((entry) => entry.code === 'invalid_quote_without_source'));
});

test('duplicate (chunk_id, quote) pairs collapse before metrics', () => {
  const result = verifyCitations({
    draftSources: [{ source: 'x', section: 'y', chunk_id: '0000000000000001' }],
    draftQuotes: [
      { chunk_id: '0000000000000001', quote: QUOTE_A },
      { chunk_id: '0000000000000001', quote: QUOTE_A },
    ],
    hits: [hit('0000000000000001', TEXT_A)],
  });
  assert.equal(result.draftQuoteCount, 1);
  assert.equal(result.verifiedQuoteCount, 1);
  assert.equal(result.quoteCount, 1);
  assert.ok(result.errors.some((entry) => entry.code === 'invalid_duplicate_quote'));
});

test('sources without a verified quote are removed', () => {
  const result = verifyCitations({
    draftSources: [
      { source: 'x', section: 'y', chunk_id: '0000000000000001' },
      { source: 'x', section: 'y', chunk_id: '0000000000000002' },
    ],
    draftQuotes: [{ chunk_id: '0000000000000001', quote: QUOTE_A }],
    hits: [
      hit('0000000000000001', TEXT_A, 1),
      hit('0000000000000002', TEXT_B, 2),
    ],
  });
  assert.deepEqual(result.sources.map((entry) => entry.chunk_id), ['0000000000000001']);
  assert.equal(result.quoteVerification, 'ok');
});

test('cleanup ordering is deterministic by retrieval rank then position', () => {
  const result = verifyCitations({
    draftSources: [
      { source: 'x', section: 'y', chunk_id: '0000000000000002' },
      { source: 'x', section: 'y', chunk_id: '0000000000000001' },
    ],
    draftQuotes: [
      { chunk_id: '0000000000000002', quote: TEXT_B },
      { chunk_id: '0000000000000001', quote: 'Retention applies to synthetic evidence only.' },
      { chunk_id: '0000000000000001', quote: QUOTE_A },
    ],
    hits: [
      hit('0000000000000001', `${TEXT_A} Retention applies to synthetic evidence only.`, 1),
      hit('0000000000000002', TEXT_B, 2),
    ],
  });
  assert.deepEqual(result.sources.map((entry) => entry.chunk_id), [
    '0000000000000001',
    '0000000000000002',
  ]);
  assert.deepEqual(result.quotes.map((entry) => entry.quote), [
    QUOTE_A,
    'Retention applies to synthetic evidence only.',
    TEXT_B,
  ]);
});

test('more than five verified quotes are not accepted as `ok`', () => {
  const text = 'Sentence one is long enough. Sentence two is long enough. Sentence three is long enough. Sentence four is long enough. Sentence five is long enough. Sentence six is long enough.';
  const sentences = text.split(/(?<=\.)\s+/);
  const draftQuotes = sentences.map((quote) => ({ chunk_id: '0000000000000001', quote }));
  const result = verifyCitations({
    draftSources: [{ source: 'x', section: 'y', chunk_id: '0000000000000001' }],
    draftQuotes,
    hits: [hit('0000000000000001', text)],
  });
  assert.equal(result.draftQuoteCount, 6);
  assert.equal(result.quoteCount, 5);
  assert.equal(result.quoteVerification, 'partial');
  assert.ok(result.errors.some((entry) => entry.code === 'invalid_too_many_quotes'));
});
