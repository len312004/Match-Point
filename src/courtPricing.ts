import { LOYALTY_MEMBER_RATE, LOYALTY_REGULAR_RATE } from './customerLoyalty';

export type CourtCustomerType = 'Member' | 'Regular';

export type CourtDailySchedule = {
  start: string;
  end: string;
};

export type CourtPricingSettings = {
  name: string;
  regularDayRate?: number;
  memberDayRate?: number;
  regularNightRate?: number;
  memberNightRate?: number;
  scheduleStart?: string;
  scheduleEnd?: string;
  daySchedules?: Record<string, CourtDailySchedule>;
};

const DEFAULT_RATES = {
  regularDayRate: LOYALTY_REGULAR_RATE,
  memberDayRate: LOYALTY_MEMBER_RATE,
  regularNightRate: LOYALTY_REGULAR_RATE,
  memberNightRate: LOYALTY_MEMBER_RATE,
};

const COURT_RATE_MIGRATION_KEY = 'match-point-loyalty-rates-v1';

export const migrateLoyaltyCourtRates = () => {
  try {
    if (localStorage.getItem(COURT_RATE_MIGRATION_KEY) === 'complete') return;
    const stored = localStorage.getItem('match-point-courts');
    if (stored) {
      const parsed: unknown = JSON.parse(stored);
      if (!Array.isArray(parsed)) throw new Error('Stored courts are not a list.');
      const updated = parsed.map((court) => {
        if (typeof court !== 'object' || court === null || Array.isArray(court)) return court;
        return {
          ...court,
          regularDayRate: LOYALTY_REGULAR_RATE,
          memberDayRate: LOYALTY_MEMBER_RATE,
          regularNightRate: LOYALTY_REGULAR_RATE,
          memberNightRate: LOYALTY_MEMBER_RATE,
        };
      });
      localStorage.setItem('match-point-courts', JSON.stringify(updated));
    }
    localStorage.setItem(COURT_RATE_MIGRATION_KEY, 'complete');
  } catch (error) {
    console.error('Unable to apply founding loyalty court rates.', error);
  }
};

const validRate = (rate: number | undefined, fallback: number) =>
  typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? rate : fallback;

export const getCompletedThreeHourFeeBlocks = (durationHours: number) =>
  Number.isFinite(durationHours) && durationHours > 0 ? Math.floor(durationHours / 3) : 0;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const getCourtScheduleForDate = (court: CourtPricingSettings, date: Date): CourtDailySchedule => {
  const dailySchedule = court.daySchedules?.[WEEKDAYS[date.getDay()]];
  return {
    start: dailySchedule?.start || court.scheduleStart || '06:00',
    end: dailySchedule?.end || court.scheduleEnd || '24:00',
  };
};

const parseScheduleTime = (value: string) => {
  const match = /^([01]?\d|2[0-4]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour === 24 && minute !== 0) return null;
  return hour * 60 + minute;
};

export const isCourtSlotWithinSchedule = (court: CourtPricingSettings, date: Date, hour: number) => {
  const schedule = getCourtScheduleForDate(court, date);
  const start = parseScheduleTime(schedule.start);
  let end = parseScheduleTime(schedule.end);
  if (start === null || end === null || hour < 0 || hour > 23) return false;
  if ((end === 0 || end === 23 * 60 + 59) && start > 0) end = 24 * 60;
  const slotStart = hour * 60;
  return slotStart >= start && slotStart + 60 <= end;
};

export const formatCourtScheduleTime = (value: string) => {
  const minutes = parseScheduleTime(value);
  if (minutes === null) return value;
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  const period = hour >= 12 ? 'PM' : 'AM';
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${period}`;
};

export const getCourtHourlyRate = (
  court: CourtPricingSettings,
  hour: number,
  customerType: CourtCustomerType,
) => {
  const isDayRate = hour >= 6 && hour < 17;
  if (customerType === 'Member') {
    return isDayRate
      ? validRate(court.memberDayRate, DEFAULT_RATES.memberDayRate)
      : validRate(court.memberNightRate, DEFAULT_RATES.memberNightRate);
  }
  return isDayRate
    ? validRate(court.regularDayRate, DEFAULT_RATES.regularDayRate)
    : validRate(court.regularNightRate, DEFAULT_RATES.regularNightRate);
};

export const calculateCourtSubtotal = (
  court: CourtPricingSettings,
  hours: number[],
  customerType: CourtCustomerType,
) => hours.reduce((subtotal, hour) => subtotal + getCourtHourlyRate(court, hour, customerType), 0);
