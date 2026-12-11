import assert from 'node:assert/strict';
import test from 'node:test';

import { verifyCitations } from '../src/rag/quotes.js';
import { CHUNK_ONE_ID, CHUNK_TWO_ID, fixtureHits } from './helpers.js';

function verify(draftSources, draftQuotes, hits = fixtureHits()) {
  return verifyCitations({ draftSources, draftQuotes, hits });
}

const source = (chunkId) => ({
  source: 'docs/fixture-guide.md',
  section: 'Retention',
  chunk_id: chunkId,
});

test('quotes: exact literal substring passes and canonical fields win', () => {
  const quote = 'The fixture corpus keeps raw evidence for 14 days.';
  const result = verify(
    [{ source: 'spoofed.md', section: 'spoofed', chunk_id: CHUNK_ONE_ID }],
    [{ chunk_id: CHUNK_ONE_ID, quote }],
  );
  assert.equal(result.quoteVerification, 'ok');
  assert.equal(result.quoteCount, 1);
  assert.equal(result.sourceCount, 1);
  assert.equal(result.finalUnsupportedQuoteCount, 0);
  assert.equal(result.sources[0].source, 'docs/fixture-guide.md');
  assert.equal(result.sources[0].section, 'Retention');
});

test('quotes: case, whitespace, punctuation and ellipsis changes fail', () => {
  const variants = [
    'the fixture corpus keeps raw evidence for 14 days.',
    'The fixture corpus  keeps raw evidence for 14 days.',
    'The fixture corpus keeps raw evidence for 14 days!',
    'The fixture corpus keeps raw evidence for 14 days…',
  ];
  for (const quote of variants) {
    const result = verify([source(CHUNK_ONE_ID)], [{ chunk_id: CHUNK_ONE_ID, quote }]);
    assert.equal(result.quoteVerification, 'failed', quote);
    assert.equal(result.quoteCount, 0);
  }
});

test('quotes: NFC and CRLF normalization pass', () => {
  const hits = [{
    rank: 1,
    chunk_id: CHUNK_ONE_ID,
    file: 'docs/cafe.md',
    section: 'Cafe',
    lines: '1',
    vector_score: 0.8,
    vector_similarity: 0.6,
    text: 'Caf\u00e9 evidence is retained for exactly fourteen days.\r\nSecond line stays here.',
  }];
  const result = verify(
    [source(CHUNK_ONE_ID)],
    [{
      chunk_id: CHUNK_ONE_ID,
      quote: 'Cafe\u0301 evidence is retained for exactly fourteen days.\nSecond line',
    }],
    hits,
  );
  assert.equal(result.quoteVerification, 'ok');
  assert.equal(result.quoteCount, 1);
});

test('quotes: 20..400 character boundaries', () => {
  const text = `${'a'.repeat(19)} ${'b'.repeat(20)} ${'c'.repeat(401)}`;
  const hits = [{
    rank: 1,
    chunk_id: CHUNK_ONE_ID,
    file: 'docs/limits.md',
    section: 'Limits',
    lines: '1',
    vector_score: 0.8,
    vector_similarity: 0.6,
    text,
  }];
  const tooShort = verify([source(CHUNK_ONE_ID)], [{
    chunk_id: CHUNK_ONE_ID,
    quote: 'a'.repeat(19),
  }], hits);
  assert.equal(tooShort.quoteVerification, 'failed');
  const min = verify([source(CHUNK_ONE_ID)], [{
    chunk_id: CHUNK_ONE_ID,
    quote: 'b'.repeat(20),
  }], hits);
  assert.equal(min.quoteVerification, 'ok');
  const max = verify([source(CHUNK_ONE_ID)], [{
    chunk_id: CHUNK_ONE_ID,
    quote: 'c'.repeat(400),
  }], hits);
  assert.equal(max.quoteVerification, 'ok');
  const tooLong = verify([source(CHUNK_ONE_ID)], [{
    chunk_id: CHUNK_ONE_ID,
    quote: 'c'.repeat(401),
  }], hits);
  assert.equal(tooLong.quoteVerification, 'failed');
});

test('quotes: unknown chunk, quote without source, duplicates and source without quote', () => {
  const unknown = verify(
    [source('deadbeefdeadbeef')],
    [{ chunk_id: 'deadbeefdeadbeef', quote: 'The fixture corpus keeps raw evidence for 14 days.' }],
  );
  assert.equal(unknown.sourceCount, 0);
  assert.ok(unknown.errors.some((entry) => entry.code === 'invalid_unknown_chunk'));

  const noSource = verify(
    [source(CHUNK_TWO_ID)],
    [{ chunk_id: CHUNK_ONE_ID, quote: 'The fixture corpus keeps raw evidence for 14 days.' }],
  );
  assert.equal(noSource.quoteCount, 0);
  assert.ok(noSource.errors.some((entry) => entry.code === 'invalid_quote_without_source'));

  const duplicate = verify(
    [source(CHUNK_ONE_ID)],
    [
      { chunk_id: CHUNK_ONE_ID, quote: 'The fixture corpus keeps raw evidence for 14 days.' },
      { chunk_id: CHUNK_ONE_ID, quote: 'The fixture corpus keeps raw evidence for 14 days.' },
    ],
  );
  assert.equal(duplicate.quoteCount, 1);
  assert.ok(duplicate.errors.some((entry) => entry.code === 'invalid_duplicate_quote'));

  const sourceWithoutQuote = verify(
    [source(CHUNK_ONE_ID), source(CHUNK_TWO_ID)],
    [{ chunk_id: CHUNK_ONE_ID, quote: 'The fixture corpus keeps raw evidence for 14 days.' }],
  );
  assert.equal(sourceWithoutQuote.sourceCount, 1);
  assert.equal(sourceWithoutQuote.sources[0].chunk_id, CHUNK_ONE_ID);
});

test('quotes: more than five valid quotes are capped deterministically', () => {
  const sentences = [
    'Sentence number one stays in the evidence pool.',
    'Sentence number two stays in the evidence pool.',
    'Sentence number three stays in the evidence pool.',
    'Sentence number four stays in the evidence pool.',
    'Sentence number five stays in the evidence pool.',
    'Sentence number six stays in the evidence pool.',
  ];
  const hits = [{
    rank: 1,
    chunk_id: CHUNK_ONE_ID,
    file: 'docs/long.md',
    section: 'Long',
    lines: '1',
    vector_score: 0.8,
    vector_similarity: 0.6,
    text: sentences.join(' '),
  }];
  const quotes = sentences.map((sentence) => ({
    chunk_id: CHUNK_ONE_ID,
    quote: sentence,
  }));
  const result = verify([source(CHUNK_ONE_ID)], quotes, hits);
  assert.equal(result.quoteCount, 5);
  assert.equal(result.quoteVerification, 'partial');
  assert.ok(result.errors.some((entry) => entry.code === 'invalid_too_many_quotes'));
  assert.equal(result.finalUnsupportedQuoteCount, 0);
});
