import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLibrary,
  candidates,
  isPlacement,
  compare,
  maskTitle,
  pairFor,
  seeded,
  shuffle,
} from './minigames';
import type { MediaItem, ProgressLog } from '../types/schema';

const titles = ['Amber', 'Violet', 'Gold', 'Blue', 'Azure'];
const media = titles.map((title, i) => ({
  id: String(i),
  title,
  mediaType: 'Book',
  status: i === 4 ? 'Planning' : 'Active',
  year: 2010 + i,
  genres: [],
  tags: [],
  tropes: [],
  createdAt: '',
  updatedAt: '',
})) as MediaItem[];
const logs: ProgressLog[] = media.map((w, i) => ({
  id: w.id,
  mediaId: w.id,
  timestamp: '2026-03-0' + (i + 1) + 'T04:30:00',
  metricType: 'pagesRead',
  delta: 20 + i,
  note: 'Not my thoughts',
  thoughts: i === 2 ? 'I love Gold!' : '',
}));
const memory = { text: 'Shared memory' };
const list = buildLibrary(
  media,
  [
    ...logs,
    { ...logs[0], isHistoric: true, delta: 200 },
    { ...logs[0], metricType: 'statusChange', delta: 500, note: 'Changed to Completed' },
  ],
  null,
  [],
  {
    '0': { memories: [memory, { text: 'One more line.' }], hints: [] },
    '1': {
      memories: [memory],
      hints: [
        { label: 'Item', name: 'Violet' },
        { label: 'Faction', name: 'Crew' },
        { label: 'Person', name: 'Hero' },
      ],
    },
  },
);
test('arcade uses dated activity, ignores notes and hides ambiguous memories', () => {
  assert.equal(list.length, 4);
  assert.equal(list[0].values['Master Pages'], 20);
  assert.equal(list[0].dates.Completion, '2026-02-28');
  assert.deepEqual(
    candidates(list, 'echo', 'Last seen').map((w) => w.memories),
    [[{ text: 'One more line.' }]],
  );
  assert.equal(candidates(list, 'journal', 'Last seen')[0].title, 'Gold');
  assert.equal(candidates(list, 'journal', 'Last seen').length, 1);
  assert.equal(list[1].hints.length, 2);
  assert.equal(maskTitle('My A+B!', 'A+B'), 'My ▰▰▰!');
});
test('comparison direction, missing metrics and daily seed', () => {
  assert.equal(compare(5, 9), '↑');
  assert.equal(compare(5, 3), '↓');
  assert.equal(compare(undefined, 3), '—');
  assert.equal(pairFor(list, 'a', 'Enjoyment'), null);
  assert.equal(pairFor(list, 'a', 'Logs'), null);
  assert.equal(pairFor(list, 'a')?.key, 'Master Pages');
  assert.deepEqual(shuffle(list, seeded('a')), shuffle(list, seeded('a')));
});
test('timeline accepts all valid slots for ties', () => {
  const line = [list[0], list[2]];
  assert.equal(isPlacement(line, 1, list[1], 'First encounter'), true);
  assert.equal(isPlacement(line, 0, list[1], 'First encounter'), false);
  assert.equal(isPlacement(line, 0, list[0], 'First encounter'), true);
  assert.equal(isPlacement(line, 1, list[0], 'First encounter'), true);
});
