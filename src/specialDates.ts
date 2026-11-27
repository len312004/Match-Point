export type SpecialDateOverride = {
  id: number;
  date: string;
  label: string;
  closedAllDay: boolean;
  start: string;
  end: string;
};

export const SPECIAL_DATES_UPDATED_EVENT = 'match-point-special-dates-updated';

export const formatLocalDateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

export const getSpecialDateOverrides = (): SpecialDateOverride[] => {
  try {
    const stored = localStorage.getItem('match-point-closures');
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) throw new Error('Stored special dates are not a list.');

    const validOverrides = parsed.filter((item): item is SpecialDateOverride =>
      typeof item === 'object'
      && item !== null
      && typeof item.id === 'number'
      && typeof item.date === 'string'
      && typeof item.label === 'string'
      && typeof item.closedAllDay === 'boolean'
      && typeof item.start === 'string'
      && typeof item.end === 'string');
    return validOverrides.filter((item) => !(
      item.id === 1
      && item.date === '2026-11-26'
      && item.label === 'Closed all day'
      && item.closedAllDay
      && item.start === '12:00 PM'
      && item.end === '2:00 PM'));
  } catch (error) {
    console.error('Unable to load venue special dates.', error);
    return [];
  }
};

export const findSpecialDateOverride = (date: string, overrides: SpecialDateOverride[]) =>
  overrides.find((override) => override.date === date);

const parseTimeMinutes = (value: string) => {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!match) return null;

  const minute = Number(match[2]);
  let hour = Number(match[1]);
  if (minute > 59) return null;
  if (!match[3] && hour === 24 && minute === 0) return 24 * 60;
  if (match[3]) {
    if (hour < 1 || hour > 12) return null;
    hour %= 12;
    if (match[3].toUpperCase() === 'PM') hour += 12;
  } else if (hour > 23) {
    return null;
  }
  return hour * 60 + minute;
};

export const isSpecialDateSlotClosed = (override: SpecialDateOverride | undefined, hour: number) => {
  if (!override) return false;
  if (override.closedAllDay) return true;

  const start = parseTimeMinutes(override.start);
  let end = parseTimeMinutes(override.end);
  if (start === null || end === null) return true;
  if (end <= start) end += 24 * 60;

  const slotStart = hour * 60;
  const slotEnd = slotStart + 60;
  return slotStart < end && start < slotEnd;
};
