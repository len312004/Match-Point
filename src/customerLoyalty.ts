export type CustomerLoyaltyMember = {
  id: string;
  userId?: string;
  name: string;
  phone: string;
  email: string;
  startedAt: string;
  validUntil: string;
  membershipStatus?: 'PendingReview' | 'ApprovedForPayment' | 'Active' | 'Rejected';
  paymentAttemptId?: string;
  approvalStatus?: string;
  paymentMethod?: string;
  paymentStatus?: string;
  refundStatus?: string;
  paymentReference?: string;
  paymentAttemptReference?: string;
  paymentExpiresAt?: string;
  paymentProofRejectedReason?: string;
  refundError?: string;
  proofImage?: string;
  paymentSubmittedAt?: string;
  expectedPaymentAmount?: number;
  membershipDurationMonths?: number;
  paymentApprovedAt?: string;
};

export const LOYALTY_MEMBERSHIP_FEE = 499;
export const LOYALTY_MEMBERSHIP_MONTHS = 3;
export const LOYALTY_REGULAR_RATE = 350;
export const LOYALTY_HOURLY_DISCOUNT = 50;
export const LOYALTY_PROMO_END_DATE = '2026-11-26';

export type LoyaltyProgramSettings = {
  membershipFee: number;
  membershipMonths: number;
  promoStartDate: string;
  promoEndDate: string;
};

export const DEFAULT_LOYALTY_PROGRAM_SETTINGS: LoyaltyProgramSettings = {
  membershipFee: LOYALTY_MEMBERSHIP_FEE,
  membershipMonths: LOYALTY_MEMBERSHIP_MONTHS,
  promoStartDate: '2026-01-01',
  promoEndDate: LOYALTY_PROMO_END_DATE,
};

export const formatLoyaltyAmount = (amount: number) => amount.toLocaleString('en-PH', {
  minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  maximumFractionDigits: 2,
});

const isDateKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
};

const isValidMembershipFee = (amount: number) =>
  Number.isFinite(amount)
  && amount > 0
  && Math.abs(amount * 100 - Math.round(amount * 100)) < 0.000001;

export const isValidLoyaltyProgramSettings = (settings: LoyaltyProgramSettings) =>
  isValidMembershipFee(settings.membershipFee)
  && Number.isInteger(settings.membershipMonths)
  && settings.membershipMonths >= 1
  && settings.membershipMonths <= 36
  && isDateKey(settings.promoStartDate)
  && isDateKey(settings.promoEndDate)
  && settings.promoStartDate <= settings.promoEndDate;

export const validateLoyaltyProgramSettings = (settings: LoyaltyProgramSettings) => {
  if (!isValidLoyaltyProgramSettings(settings)) {
    throw new Error('Enter a valid fee, membership duration, and promo date range.');
  }
  return settings;
};

export const isLoyaltyPromoOpen = (settings: LoyaltyProgramSettings, now = new Date()) => {
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return today >= settings.promoStartDate && today <= settings.promoEndDate;
};

export const addLoyaltyMembershipMonths = (
  start: Date,
  months = LOYALTY_MEMBERSHIP_MONTHS,
) => {
  const end = new Date(start);
  const day = end.getDate();
  end.setDate(1);
  end.setMonth(end.getMonth() + months);
  end.setDate(Math.min(day, new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate()));
  return end;
};

export const isActiveCustomerLoyaltyMember = (member: CustomerLoyaltyMember, now = Date.now()) => {
  const validUntil = new Date(member.validUntil).getTime();
  return member.membershipStatus === 'Active' && Number.isFinite(validUntil) && validUntil >= now;
};

export const normalizeLoyaltyPhone = (phone: string) => {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('63')) return digits.slice(2);
  return digits.startsWith('0') ? digits.slice(1) : digits;
};

export const bookingHasFinished = (date: string, time: string, now = Date.now()) => {
  const bookingDate = new Date(date);
  const [startText, endText] = time.split(/\s+[–-]\s+/);
  const parseMinutes = (value: string) => {
    const match = value.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM|NN|MN)$/i);
    if (!match) return null;
    const period = match[3].toUpperCase();
    let hour = Number(match[1]) % 12;
    if (period === 'PM' || period === 'NN') hour += 12;
    if (period === 'MN') hour = 24;
    return hour * 60 + Number(match[2]);
  };
  const start = startText ? parseMinutes(startText) : null;
  let end = endText ? parseMinutes(endText) : null;
  if (Number.isNaN(bookingDate.getTime()) || start === null || end === null) return false;
  if (end <= start) end += 24 * 60;
  bookingDate.setHours(0, 0, 0, 0);
  bookingDate.setMinutes(end);
  return bookingDate.getTime() <= now;
};

export const findActiveCustomerLoyaltyMember = (
  userId: string,
  phone: string,
  email: string,
  members: CustomerLoyaltyMember[],
) => {
  const normalizedPhone = normalizeLoyaltyPhone(phone);
  const normalizedEmail = email.trim().toLowerCase();
  return members.find((member) => {
    if (!isActiveCustomerLoyaltyMember(member)) return false;
    const userMatches = Boolean(userId && member.userId === userId);
    const phoneMatches = normalizedPhone && normalizeLoyaltyPhone(member.phone) === normalizedPhone;
    const emailMatches = normalizedEmail && member.email.trim().toLowerCase() === normalizedEmail;
    return userMatches || Boolean(phoneMatches || emailMatches);
  });
};

export const findCustomerLoyaltyMember = (
  phone: string,
  email: string,
  userId: string,
  members: CustomerLoyaltyMember[],
) => {
  const normalizedPhone = normalizeLoyaltyPhone(phone);
  const normalizedEmail = email.trim().toLowerCase();
  const matchingMembers = members.filter((member) => {
    if (member.userId && member.userId === userId) return true;
    const phoneMatches = normalizedPhone && normalizeLoyaltyPhone(member.phone) === normalizedPhone;
    const emailMatches = normalizedEmail && member.email.trim().toLowerCase() === normalizedEmail;
    return Boolean(phoneMatches || emailMatches);
  });

  return matchingMembers.find((member) => isActiveCustomerLoyaltyMember(member))
    || matchingMembers.find((member) =>
      member.membershipStatus === 'PendingReview' || member.membershipStatus === 'ApprovedForPayment')
    || [...matchingMembers].sort((first, second) =>
      new Date(second.paymentSubmittedAt || second.startedAt).getTime()
      - new Date(first.paymentSubmittedAt || first.startedAt).getTime())[0];
};
