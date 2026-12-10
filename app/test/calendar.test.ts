import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, messageDays, monthGrid, shiftMonth } from '../src/core/calendar';

test('day keys use the local date', () => {
  assert.equal(dayKey(new Date(2026, 0, 5, 23, 59).getTime()), '2026-01-05');
  assert.equal(dayKey(new Date(2026, 11, 31, 0, 1).getTime()), '2026-12-31');
});

test('each day points at its first message and counts them; deleted ones are skipped', () => {
  const at = (d: number, h: number) => new Date(2026, 4, d, h).getTime();
  const days = messageDays([
    { id: 'gone', ts: at(1, 8), deleted: true },
    { id: 'a', ts: at(1, 9) },
    { id: 'b', ts: at(1, 22) },
    { id: 'c', ts: at(3, 7) },
  ]);
  assert.deepEqual(days.get('2026-05-01'), { first: 'a', count: 2 });
  assert.deepEqual(days.get('2026-05-03'), { first: 'c', count: 1 });
  assert.equal(days.has('2026-05-02'), false);
});

test('month grid starts on Monday and holds every day once', () => {
  const g = monthGrid(2026, 11); // December 2026 starts on a Tuesday
  assert.deepEqual(g[0], [null, 1, 2, 3, 4, 5, 6]);
  assert.ok(g.every((w) => w.length === 7));
  const all = g.flat().filter((d) => d !== null);
  assert.equal(all.length, 31);
  assert.equal(all[30], 31);
  const feb = monthGrid(2027, 1).flat().filter((d) => d !== null);
  assert.equal(feb.length, 28);
});

test('months step across year ends', () => {
  assert.deepEqual(shiftMonth(2026, 11, 1), { year: 2027, month: 0 });
  assert.deepEqual(shiftMonth(2026, 0, -1), { year: 2025, month: 11 });
});
