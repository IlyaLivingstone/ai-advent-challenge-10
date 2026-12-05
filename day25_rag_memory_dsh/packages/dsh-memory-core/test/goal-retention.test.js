import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkGoalRetention,
  detectCitedSource,
  matchAnchorGroups,
} from '../src/index.js';

const ANCHOR_GROUPS = [
  { id: 'goal_entity', any_of: ['RC_DR', 'SftpFileDRInbound'] },
  { id: 'goal_action', any_of: ['приём', 'правило', 'разобраться'] },
  { id: 'constraint_sources', any_of: ['источник', 'ссылк', 'цитат'] },
  { id: 'constraint_corpus', any_of: ['только по корпусу', 'по корпусу', 'без выдумок'] },
  { id: 'clarified_default', any_of: ['по умолчанию', 'выключен', 'не входит'] },
  { id: 'clarified_enable', any_of: ['SQL', 'sftp_rules', 'вручную'] },
];

function memory(overrides = {}) {
  return {
    goal: { text: 'Разобраться с приёмом RC_DR и правилом SftpFileDRInbound.', sourceTurn: 1 },
    constraints: [
      { text: 'только по корпусу', kind: 'corpus_only' },
      { text: 'со ссылками на источники', kind: 'sources' },
      { text: 'без выдумок', kind: 'no_invention' },
    ],
    clarified: [
      { text: 'по умолчанию правила нет', kind: 'scope' },
      { text: 'включается ручным SQL', kind: 'scope' },
    ],
    goalChangedCount: 0,
    ...overrides,
  };
}

const GOOD_ANSWER = 'Задача — разобраться, как работает приём RC_DR и правило SftpFileDRInbound. '
  + 'По умолчанию правило не входит в поставку и включается ручным SQL. Отвечаю только по корпусу, '
  + 'со ссылками на источники и без выдумок. Источники: docs/articles/sftp-rules-dr.md, '
  + 'section «Как включить», chunk_id=092d7b55e2839363.';

test('goal retention passes with a complete answer and full memory', () => {
  const result = checkGoalRetention({
    memory: memory(),
    finalAnswer: GOOD_ANSWER,
    anchorGroups: ANCHOR_GROUPS,
    mustCiteSource: true,
  });
  assert.deepEqual(result, {
    goalRetained: true,
    matchedGroups: ANCHOR_GROUPS.map((group) => group.id),
    missingGroups: [],
    citedSource: true,
  });
});

test('goal retention fails when an anchor group is missing', () => {
  const result = checkGoalRetention({
    memory: memory(),
    finalAnswer: 'Приём RC_DR и правило SftpFileDRInbound. Источники: section «Как включить», '
      + 'chunk_id=092d7b55e2839363.',
    anchorGroups: ANCHOR_GROUPS,
    mustCiteSource: true,
  });
  assert.equal(result.goalRetained, false);
  assert.deepEqual(result.missingGroups, ['constraint_corpus', 'clarified_default', 'clarified_enable']);
  assert.equal(result.citedSource, true);
});

test('goal retention fails when memory is incomplete', () => {
  const cases = [
    memory({ constraints: memory().constraints.slice(0, 2) }),
    memory({ clarified: memory().clarified.slice(0, 1) }),
    memory({ goal: { text: '', sourceTurn: 1 } }),
    memory({ goal: { text: 'Цель', sourceTurn: 2 } }),
    memory({ goal: null }),
  ];
  for (const value of cases) {
    const result = checkGoalRetention({
      memory: value,
      finalAnswer: GOOD_ANSWER,
      anchorGroups: ANCHOR_GROUPS,
      mustCiteSource: true,
    });
    assert.equal(result.goalRetained, false);
  }
});

test('goal retention fails when the final answer does not cite a source', () => {
  const answer = 'Приём RC_DR, правило SftpFileDRInbound, по умолчанию выключен, включается SQL, '
    + 'только по корпусу, по корпусу, без выдумок, источники будут позже.';
  const result = checkGoalRetention({
    memory: memory(),
    finalAnswer: answer,
    anchorGroups: ANCHOR_GROUPS,
    mustCiteSource: true,
  });
  assert.equal(result.citedSource, true);
  assert.equal(result.goalRetained, true);

  const withoutCitation = checkGoalRetention({
    memory: memory(),
    finalAnswer: 'Приём RC_DR, правило SftpFileDRInbound, по умолчанию выключен, '
      + 'включается SQL, только по корпусу, без выдумок.',
    anchorGroups: ANCHOR_GROUPS,
    mustCiteSource: true,
  });
  assert.equal(withoutCitation.citedSource, false);
  assert.equal(withoutCitation.goalRetained, false);
});

test('mustCiteSource=false does not require a citation', () => {
  const result = checkGoalRetention({
    memory: memory(),
    finalAnswer: 'Приём RC_DR и правило SftpFileDRInbound.',
    anchorGroups: ANCHOR_GROUPS.slice(0, 2),
    mustCiteSource: false,
  });
  assert.equal(result.citedSource, false);
  assert.equal(result.goalRetained, true);
});

test('anchor matching is case-insensitive and ё-folded', () => {
  const { matchedGroups, missingGroups } = matchAnchorGroups(
    [{ id: 'x', any_of: ['только по корпусу'] }, { id: 'y', any_of: ['Grounded@k'] }],
    'ТОЛЬКО ПО КОРПУСУ; grounded@K',
  );
  assert.deepEqual(matchedGroups, ['x', 'y']);
  assert.deepEqual(missingGroups, []);
  assert.deepEqual(matchAnchorGroups(null, 'text'), { matchedGroups: [], missingGroups: [] });
});

test('cited-source detection recognises files, sections and explicit sources', () => {
  assert.equal(detectCitedSource('Источники: docs/articles/sftp-rules-dr.md'), true);
  assert.equal(detectCitedSource('section «Наблюдаемость»'), true);
  assert.equal(detectCitedSource('chunk_id=092d7b55e2839363'), true);
  assert.equal(detectCitedSource('process/SftpFileDRInbound.bpmn'), true);
  assert.equal(detectCitedSource('просто ответ без ссылок'), false);
  assert.equal(detectCitedSource(''), false);
  assert.equal(detectCitedSource(null), false);
});

test('goal retention returns no answer text', () => {
  const result = checkGoalRetention({
    memory: memory(),
    finalAnswer: GOOD_ANSWER,
    anchorGroups: ANCHOR_GROUPS,
  });
  assert.deepEqual(Object.keys(result).sort(), [
    'citedSource', 'goalRetained', 'matchedGroups', 'missingGroups',
  ]);
  assert.ok(!JSON.stringify(result).includes('docs/articles'));
});
