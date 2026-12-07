import test from 'node:test';
import assert from 'node:assert/strict';
import { listOption, numberOption, parseArgv } from '../src/lib/args.js';

test('parseArgv handles commands, values and boolean flags', () => {
  const parsed = parseArgv([
    'bench',
    '--models',
    'qwen:1.8b,deepseek-r1:8b',
    '--skip-context',
    '--out-dir=reports',
    '--time-budget-min',
    '60',
  ]);
  assert.equal(parsed.command, 'bench');
  assert.equal(parsed.options.models, 'qwen:1.8b,deepseek-r1:8b');
  assert.equal(parsed.options.skipContext, true);
  assert.equal(parsed.options.outDir, 'reports');
  assert.equal(parsed.options.timeBudgetMin, '60');
});

test('parseArgv keeps prompt text with spaces as one value', () => {
  const parsed = parseArgv(['ask', '--model', 'qwen:1.8b', '--prompt', 'What is 17 * 23?']);
  assert.equal(parsed.command, 'ask');
  assert.equal(parsed.options.prompt, 'What is 17 * 23?');
});

test('listOption and numberOption normalize values', () => {
  assert.deepEqual(listOption('a, b,,c'), ['a', 'b', 'c']);
  assert.deepEqual(listOption(undefined), []);
  assert.equal(numberOption('4096', 1), 4096);
  assert.equal(numberOption(undefined, 1), 1);
  assert.equal(numberOption('nope', 7), 7);
});
