import { LOYALTY_HOURLY_DISCOUNT, LOYALTY_REGULAR_RATE } from './customerLoyalty';

export type CourtCustomerType = 'Member' | 'Regular';

export type CourtDailySchedule = {
  start: string;
  end: string;
};

export type CourtPricingSettings = {
  name: string;
  regularDayRate?: number;
  regularNightRate?: number;
  scheduleStart?: string;
  scheduleEnd?: string;
  daySchedules?: Record<string, CourtDailySchedule>;
};

const DEFAULT_RATES = {
  regularDayRate: LOYALTY_REGULAR_RATE,
  regularNightRate: LOYALTY_REGULAR_RATE,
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
  const regularRate = isDayRate
    ? validRate(court.regularDayRate, DEFAULT_RATES.regularDayRate)
    : validRate(court.regularNightRate, DEFAULT_RATES.regularNightRate);
  return customerType === 'Member'
    ? Math.max(0, regularRate - LOYALTY_HOURLY_DISCOUNT)
    : regularRate;
};

export const calculateCourtSubtotal = (
  court: CourtPricingSettings,
  hours: number[],
  customerType: CourtCustomerType,
) => hours.reduce((subtotal, hour) => subtotal + getCourtHourlyRate(court, hour, customerType), 0);
