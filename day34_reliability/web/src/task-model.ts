import type { TaskWrite } from '../../contract/generated/ts/api';

const pad = (part: number, width = 2) => String(part).padStart(width, '0');
export const localDay = (date = new Date()) => `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export function validTaskDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return year > 0 && month >= 1 && month <= 12 && day > 0 && day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

export const validTask = (body: TaskWrite) => Boolean(body.title.trim()) && body.title.length <= 2000
  && (body.description?.length ?? 0) <= 10000 && (body.dueDate == null || validTaskDate(body.dueDate));

export function sameTask(a: TaskWrite, b: TaskWrite) {
  return a.title.trim() === b.title.trim() && (a.description || null) === (b.description || null)
    && (a.dueDate ?? null) === (b.dueDate ?? null) && a.done === b.done && a.priority === b.priority
    && (a.noteId ?? null) === (b.noteId ?? null);
}
