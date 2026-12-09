import test from 'node:test';
import assert from 'node:assert/strict';

import { PromptQueue } from '../src/queue.js';
import { QueueFullError, ValidationError } from '../src/errors.js';

function makeQueue(max = 5) {
  let counter = 0;
  let clock = 1_000;
  const queue = new PromptQueue({
    max,
    now: () => clock,
    idFactory: () => `q-${++counter}`,
  });
  return { queue, advance: ms => { clock += ms; } };
}

test('queue: FIFO with visible 1-based positions', () => {
  const { queue } = makeQueue();
  const first = queue.enqueue({ prompt: 'one', model: 'm' });
  const second = queue.enqueue({ prompt: 'two', model: 'm' });
  assert.equal(first.position, 1);
  assert.equal(second.position, 2);
  assert.deepEqual(queue.list().map(item => [item.position, item.itemId]), [[1, 'q-1'], [2, 'q-2']]);
  assert.equal(queue.shift().id, 'q-1');
  assert.equal(queue.positionOf('q-2'), 1);
});

test('queue: cap 5 and explicit queue_full, no silent drop', () => {
  const { queue } = makeQueue(5);
  for (let index = 0; index < 5; index += 1) {
    queue.enqueue({ prompt: `p${index}`, model: 'm' });
  }
  assert.equal(queue.isFull, true);
  assert.throws(() => queue.enqueue({ prompt: 'six', model: 'm' }), error => {
    assert.ok(error instanceof QueueFullError);
    assert.equal(error.code, 'queue_full');
    assert.match(error.message, /Очередь заполнена \(5\)/);
    return true;
  });
  assert.equal(queue.size, 5);
});

test('queue: remove by itemId, unknown is false, positions recompute', () => {
  const { queue } = makeQueue();
  queue.enqueue({ prompt: 'one', model: 'm' });
  queue.enqueue({ prompt: 'two', model: 'm' });
  queue.enqueue({ prompt: 'three', model: 'm' });
  assert.equal(queue.remove('q-2').id, 'q-2');
  assert.equal(queue.remove('nope'), null);
  assert.deepEqual(queue.list().map(item => [item.position, item.itemId]), [[1, 'q-1'], [2, 'q-3']]);
});

test('queue: prompt preview is truncated and checks input', () => {
  const { queue } = makeQueue();
  const item = queue.enqueue({ prompt: 'x'.repeat(300), model: 'm' }).item;
  assert.equal(item.prompt.length, 300, 'the queued prompt itself is kept intact');
  assert.equal(queue.list()[0].prompt.length, 80, 'preview is truncated for the panel');
  assert.throws(() => queue.enqueue({ prompt: '   ', model: 'm' }), ValidationError);
});

test('queue: waitedMs grows with the clock', () => {
  const { queue, advance } = makeQueue();
  queue.enqueue({ prompt: 'one', model: 'm' });
  advance(750);
  assert.equal(queue.list()[0].waitedMs, 750);
});
