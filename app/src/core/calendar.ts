// The calendar in the partner panel: which days have messages, and the month grid. Pure maths, easy to test.

/** "2026-12-10" for a moment, in the phone's own time zone. */
export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** For each day that has messages: the id of its first message and how many there were. */
export function messageDays(messages: { id: string; ts: number; deleted?: boolean }[]): Map<string, { first: string; count: number }> {
  const out = new Map<string, { first: string; count: number }>();
  for (const m of messages) {
    if (m.deleted) continue;
    const k = dayKey(m.ts);
    const e = out.get(k);
    if (!e) out.set(k, { first: m.id, count: 1 });
    else e.count += 1; // messages come oldest first, so the first one seen stays the first
  }
  return out;
}

/** The weeks of a month, Monday first; days outside the month are null. month is 0-11. */
export function monthGrid(year: number, month: number): (number | null)[][] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7; // Monday = 0
  const days = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const weeks: (number | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

/** One month on or back, across year ends. */
export function shiftMonth(year: number, month: number, by: number): { year: number; month: number } {
  const d = new Date(year, month + by, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
}
