import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  ClipboardList,
  Clock3,
  Copy,
  ExternalLink,
  Eye,
  Filter,
  Grid2X2,
  Link2,
  LogOut,
  MoreHorizontal,
  MapPin,
  Pencil,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Ticket,
  Trash2,
  Upload,
  UserRoundPlus,
  Users,
  WalletCards,
  X,  
} from 'lucide-react';
import {
  addLoyaltyMembershipMonths,
  bookingHasFinished,
  DEFAULT_LOYALTY_PROGRAM_SETTINGS,
  formatLoyaltyAmount,
  LOYALTY_HOURLY_DISCOUNT,
  LOYALTY_MEMBERSHIP_FEE,
  LOYALTY_MEMBERSHIP_MONTHS,
  LOYALTY_REGULAR_RATE,
  normalizeLoyaltyPhone,
  type LoyaltyProgramSettings,
} from './customerLoyalty';
import { getDefaultCourtName } from './courtNames';
import { getCompletedThreeHourFeeBlocks, getCourtHourlyRate, isCourtSlotWithinSchedule } from './courtPricing';
import type { CourtPricingSettings } from './courtPricing';
import type { CustomerLoyaltyMember } from './customerLoyalty';
import {
  formatLocalDateKey,
  findSpecialDateOverride,
  getSpecialDateOverrides,
  isSpecialDateSlotClosed,
  SPECIAL_DATES_UPDATED_EVENT,
  type SpecialDateOverride,
} from './specialDates';
import { DEFAULT_GCASH_QR_IMAGE, withDefaultGcashQr, type PaymentMethod } from './paymentMethods';
import { supabase } from './supabaseClient';
import {
  loadAdminBookings,
  loadAdminCourts,
  loadAdminLoyaltyMemberships,
  deleteAdminOpenPlaySession,
  loadAdminLoyaltyProgramSettings,
  loadAdminOpenPlaySessions,
  loadAdminSpecialDates,
  loadAdminVenueSettings,
  saveAdminOpenPlaySession,
  saveAdminLoyaltyProgramSettings,
  saveAdminBookingRemarks,
  saveAdminCourts,
  saveAdminSpecialDates,
  saveAdminVenueSettings,
  rescheduleAdminBooking,
  updateAdminOpenPlayPlayerStatus,
  updateAdminOpenPlaySessionStatus,
  updateAdminLoyaltyMembership,
  updateAdminBooking,
  rejectBookingWithRefund,
  requestCustomerProductRefund,
  confirmCustomerManualPayment,
  rejectCustomerManualPaymentProof,
  reviewCustomerBookingRequest,
  reviewCustomerProductRequest,
} from './supabaseData';
import {
  getRefundProofUrl,
  hideAdminBooking,
  loadAdminBookingExtras,
  saveRefundProof,
  saveRequestRemarks,
  validateRefundProofFile,
  type BookingRefund,
} from './refundData';

type View = 'home' | 'bookings' | 'open-plays' | 'courts' | 'loyalty' | 'settings';
type DateRangeLabel = 'All dates' | 'Today' | 'This week' | 'This month' | 'Custom range';
type CustomDateRange = { start: string; end: string };
type Status = 'Pending' | 'Confirmed' | 'Cancelled';
type StatusFilter = 'All' | Status | 'RefundRequested' | 'Refunded';
type CustomerType = 'Member' | 'Regular';

const getVenueName = () => {
  try {
    const settings = JSON.parse(localStorage.getItem('courtflow-settings') || '{}');
    if (typeof settings.venueName === 'string' && settings.venueName.trim()) return settings.venueName.trim();
  } catch {
    // Keep the default venue name if settings are unavailable.
  }
  return 'Match Point';
};

const getVenueInitials = (venueName: string) =>
  venueName.split(/\s+/).filter(Boolean).map((word) => word[0]).join('').slice(0, 2).toUpperCase();

type Booking = {
  reference: string;
  userId?: string;
  date: string;
  customer: string;
  email: string;
  phone?: string;
  notes?: string;
  initials: string;
  customerType: CustomerType;
  court: string;
  time: string;
  duration: string;
  amount: string;
  feeAmount?: number;
  feePayer?: 'player' | 'venue';
  feePlan?: 'per3Hours' | 'perBooking';
  feeBlocks?: number;
  status: Status;
  rejected?: boolean;
  paymentMethod?: string;
  paymentStatus?: string;
  paymentAttemptId?: string;
  approvalStatus?: string;
  paymentExpiresAt?: string;
  paymentProofRejectedReason?: string;
  refundStatus?: string;
  refundError?: string;
  proofImage?: string;
  paymentReference?: string;
  bookingDate?: string;
  startTime?: string;
  endTime?: string;
  remarks?: string;
  createdAt?: string;
  conflict?: 'reserved' | 'earlier' | 'first';
  fullReject?: boolean;
};

const isBookingRecord = (value: Record<string, unknown>): value is Booking =>
  typeof value.reference === 'string'
  && typeof value.date === 'string'
  && typeof value.customer === 'string'
  && typeof value.email === 'string'
  && typeof value.initials === 'string'
  && (value.customerType === 'Member' || value.customerType === 'Regular')
  && typeof value.court === 'string'
  && typeof value.time === 'string'
  && typeof value.duration === 'string'
  && typeof value.amount === 'string'
  && (value.status === 'Pending' || value.status === 'Confirmed' || value.status === 'Cancelled');

const parseBookingTime = (value: string) => {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM|NN|MN)$/i);
  if (!match) return null;
  const period = match[3].toUpperCase();
  let hour = Number(match[1]) % 12;
  if (period === 'PM') hour += 12;
  if (period === 'MN') hour = 24;
  return hour * 60 + Number(match[2]);
};

const isCourtPricingSettings = (value: unknown): value is CourtPricingSettings =>
  typeof value === 'object'
  && value !== null
  && !Array.isArray(value)
  && 'name' in value
  && typeof value.name === 'string';

const getCourtPricingSettings = (courtName: string): CourtPricingSettings => {
  try {
    const stored = localStorage.getItem('match-point-courts');
    if (!stored) return { name: courtName };
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) throw new Error('Stored courts are not a list.');
    return parsed.find((court): court is CourtPricingSettings =>
      isCourtPricingSettings(court)
      && court.name.trim().toLowerCase() === courtName.trim().toLowerCase()) || { name: courtName };
  } catch (error) {
    console.error('Unable to load court pricing for booking totals.', error);
    return { name: courtName };
  }
};

const calculateBookingAmount = (time: string, customerType: CustomerType, courtName: string) => {
  const [startText, endText] = time.split(/\s+[–-]\s+/);
  if (!startText || !endText) return 0;
  const start = parseBookingTime(startText);
  let end = parseBookingTime(endText);
  if (start === null || end === null) return 0;
  if (end <= start) end += 24 * 60;

  const court = getCourtPricingSettings(courtName);
  let amount = 0;
  for (let hourIndex = Math.floor(start / 60); hourIndex < Math.ceil(end / 60); hourIndex += 1) {
    const hourStart = hourIndex * 60;
    const minutes = Math.min(end, hourStart + 60) - Math.max(start, hourStart);
    const hourOfDay = ((hourIndex % 24) + 24) % 24;
    amount += getCourtHourlyRate(court, hourOfDay, customerType) * minutes / 60;
  }
  return amount;
};

const formatCurrency = (amount: number) => `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const formatBookingCreatedAt = (value?: string) => {
  if (!value) return 'Booking date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Booking date unavailable'
    : `Booked ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
};

const getBookingCourtAmount = (booking: Booking) =>
  calculateBookingAmount(booking.time, booking.customerType, booking.court);

const getBookingDuration = (time: string) => {
  const [startText, endText] = time.split(/\s+[–-]\s+/);
  if (!startText || !endText) return '(0h)';
  const start = parseBookingTime(startText);
  let end = parseBookingTime(endText);
  if (start === null || end === null) return '(0h)';
  if (end <= start) end += 24 * 60;
  const hours = (end - start) / 60;
  return `(${Number.isInteger(hours) ? hours : hours.toFixed(1)}h)`;
};

// Convenience fee, driven by Settings > Convenience fee.
// The per-3-hour plan charges only for completed 3-hour blocks.
const FEE_PER_3_HOURS = 5;
const FEE_PER_BOOKING = 18;
const getFeeSettings = (): { plan: 'per3Hours' | 'perBooking'; payer: 'player' | 'venue' } => {
  try {
    const settings = JSON.parse(localStorage.getItem('courtflow-settings') || '{}');
    return {
      plan: settings.feePlan === 'perBooking' ? 'perBooking' : 'per3Hours',
      payer: settings.feePayer === 'venue' ? 'venue' : 'player',
    };
  } catch {
    return { plan: 'per3Hours', payer: 'player' };
  }
};
const getConvenienceFee = (time: string, booking?: Booking) => {
  const settings = getFeeSettings();
  const [startText, endText] = time.split(/\s+[–-]\s+/);
  const start = startText ? parseBookingTime(startText) : null;
  let end = endText ? parseBookingTime(endText) : null;
  if (start === null || end === null) return { blocks: 0, amount: 0, plan: settings.plan, payer: settings.payer };
  if (end <= start) end += 24 * 60;
  const calculatedBlocks = getCompletedThreeHourFeeBlocks((end - start) / 60);
  const plan = booking?.feePlan ?? settings.plan;
  const payer = booking?.feePayer ?? settings.payer;
  const blocks = calculatedBlocks;
  const amount = plan === 'perBooking'
    ? booking?.feeAmount ?? FEE_PER_BOOKING
    : calculatedBlocks * FEE_PER_3_HOURS;
  return { blocks, amount, plan, payer };
};

const getBookingTotalAmount = (booking: Booking) => {
  const courtAmount = getBookingCourtAmount(booking);
  const fee = getConvenienceFee(booking.time, booking);
  return courtAmount + (fee.payer === 'player' ? fee.amount : 0);
};

const refreshLegacyBooking = (booking: Booking): Booking => {
  const customerType = booking.customerType === 'Member' ? 'Member' : 'Regular';
  const amount = formatCurrency(calculateBookingAmount(booking.time, customerType, booking.court));
  return { ...booking, customerType, time: booking.time.replace(/\s+-\s+/g, ' – '), duration: getBookingDuration(booking.time), amount };
};
// Money counted as received: confirmed bookings, paid bookings, and bookings later refunded.

const bookingWasCollected = (booking: Booking, refund?: BookingRefund) =>
  booking.status === 'Confirmed' || booking.paymentStatus === 'Paid' || refund?.status === 'refunded';

const getRevenueTotals = (bookings: Booking[], refunds: Record<string, BookingRefund>) => {
  let collected = 0;
  let refunded = 0;
  let upcoming = 0;
  let pendingRefunds = 0;
  let pendingRefundCount = 0;
  bookings.forEach((booking) => {
    const refund = refunds[booking.reference];
    const total = getBookingTotalAmount(booking);
    if (bookingWasCollected(booking, refund)) collected += total;
    else if (booking.status === 'Pending') upcoming += total;
    if (refund?.status === 'refunded') refunded += refund.amount ?? total;
    else if (refund?.status === 'requested') {
      pendingRefunds += total;
      pendingRefundCount += 1;
    }
  });
   return { collected, refunded, net: Math.max(0, collected - refunded), upcoming, pendingRefunds, pendingRefundCount };
};

const getRequestConflicts = (bookings: Booking[]) => {
  const result: Record<string, 'reserved' | 'earlier' | 'first'> = {};
    const isWaiting = (booking: Booking) => booking.paymentAttemptId
    && (booking.paymentStatus === 'AwaitingApproval' || booking.paymentStatus === 'PaymentSubmitted');
  const overlaps = (first: Booking, second: Booking) =>
    first.court === second.court
    && Boolean(first.bookingDate && first.bookingDate === second.bookingDate)
    && Boolean(first.startTime && first.endTime && second.startTime && second.endTime)
    && first.startTime! < second.endTime!
    && second.startTime! < first.endTime!;
  bookings.filter(isWaiting).forEach((request) => {
    const others = bookings.filter((other) =>
      other.reference !== request.reference && other.status !== 'Cancelled' && overlaps(request, other));
    if (others.some((other) => !isWaiting(other))) result[request.reference] = 'reserved';
    else if (others.some((other) => (other.createdAt || '') < (request.createdAt || ''))) result[request.reference] = 'earlier';
    else if (others.length) result[request.reference] = 'first';
  });
  return result;
};
const navItems: { label: string; icon: typeof Grid2X2; view?: View; badge?: string }[] = [
  { label: 'Home', icon: Grid2X2, view: 'home' },
  { label: 'Bookings', icon: Ticket, view: 'bookings' },
  { label: 'Open Plays', icon: Users, view: 'open-plays' },
  { label: 'Courts', icon: Sparkles, view: 'courts' },
  { label: 'Loyalty', icon: Ticket, view: 'loyalty' },
  { label: 'Settings', icon: Settings, view: 'settings' },
];

function App() {
  const [view, setView] = useState<View>('home');
  const [venueName, setVenueName] = useState(() => getVenueName());
  const [range, setRange] = useState<DateRangeLabel>('All dates');
  const [customDateRange, setCustomDateRange] = useState<CustomDateRange | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('All');
  const [customerTypeFilter, setCustomerTypeFilter] = useState<'All' | CustomerType>('All');
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [bookingRows, setBookingRows] = useState<Booking[]>([]);
  const [bookingDataError, setBookingDataError] = useState('');
  const [refunds, setRefunds] = useState<Record<string, BookingRefund>>({});
  const [hiddenRefs, setHiddenRefs] = useState<Set<string>>(() => new Set());
  const [requestNotes, setRequestNotes] = useState<Record<string, string>>({});
  const [extrasError, setExtrasError] = useState('');
  const [confirmBooking, setConfirmBooking] = useState<Booking | null>(null);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState(false);
  const [adminSignOutError, setAdminSignOutError] = useState('');
  const [liveOpenPlay, setLiveOpenPlay] = useState<OpenPlaySession | null>(null);
  const [rejectBooking, setRejectBooking] = useState<Booking | null>(null);
  const [remarksBooking, setRemarksBooking] = useState<Booking | null>(null);
  const [receiptBooking, setReceiptBooking] = useState<Booking | null>(null);
  const [rescheduleBooking, setRescheduleBooking] = useState<Booking | null>(null);
  const [proofBooking, setProofBooking] = useState<Booking | null>(null);
  const [refundBooking, setRefundBooking] = useState<Booking | null>(null);
  const [deleteBooking, setDeleteBooking] = useState<Booking | null>(null);
  const [courtModalOpen, setCourtModalOpen] = useState(false);
  const [customRangeOpen, setCustomRangeOpen] = useState(false);

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setBookingDataError('The shared Supabase database is not configured.');
      return undefined;
    }

    let active = true;
    const refreshBookings = async () => {
      try {
        const [courts, settings] = await Promise.all([
          loadAdminCourts<CourtSettings>(client),
          loadAdminVenueSettings(client),
        ]);
        localStorage.setItem('match-point-courts', JSON.stringify(courts));
        localStorage.setItem('courtflow-settings', JSON.stringify(settings));
        if (typeof settings.venueName === 'string' && settings.venueName.trim()) setVenueName(settings.venueName.trim());
        const records = await loadAdminBookings(client);
        const validated = records.map((record) => {
          if (!isBookingRecord(record)) throw new Error('A booking record has an invalid shape.');
          return refreshLegacyBooking(record);
        });
        if (!active) return;
        setBookingRows(validated);
        setBookingDataError('');
      } catch (error) {
        console.error('Unable to load shared admin booking data.', error);
        if (active) setBookingDataError(error instanceof Error ? error.message : 'Bookings could not be loaded.');
      }

      try {
        const extras = await loadAdminBookingExtras(client);
        if (!active) return;
        setRefunds(extras.refunds);
        setHiddenRefs(extras.hidden);
        setRequestNotes(extras.notes);
        setExtrasError('');
      } catch (error) {
        console.error('Unable to load refund and deleted-booking records.', error);
        if (active) setExtrasError(error instanceof Error ? error.message : 'Refund records could not be loaded.');
      }
    };

    void refreshBookings();
    const timer = window.setInterval(() => { void refreshBookings(); }, 10000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    document.title = venueName;
  }, [venueName]);

  useEffect(() => {
    const updateVenueName = () => setVenueName(getVenueName());
    window.addEventListener('storage', updateVenueName);
    updateVenueName();
    return () => window.removeEventListener('storage', updateVenueName);
  }, [view]);
  const requestConflicts = useMemo(() => getRequestConflicts(bookingRows), [bookingRows]);
  const filteredBookings = useMemo(
    () => bookingRows
      .filter((booking) => !hiddenRefs.has(booking.reference))
      .map((booking) => ({ ...booking, conflict: requestConflicts[booking.reference] }))
      .map((booking) => (booking.remarks || !requestNotes[booking.reference]
        ? booking
        : { ...booking, remarks: requestNotes[booking.reference] }))
      .filter((booking) => {
        const refund = refunds[booking.reference];
        const matchesSearch = `${booking.reference} ${booking.customer} ${booking.email} ${booking.court} ${booking.customerType}`.toLowerCase().includes(search.toLowerCase());
        const matchesStatus = statusFilter === 'All'
          || (statusFilter === 'RefundRequested'
            ? refund?.status === 'requested'
            : statusFilter === 'Refunded'
              ? refund?.status === 'refunded'
              : booking.status === statusFilter);
        const matchesCustomerType = customerTypeFilter === 'All' || booking.customerType === customerTypeFilter;
        const matchesRange = bookingMatchesDateRange(booking, range, customDateRange, new Date());
        return matchesSearch && matchesStatus && matchesCustomerType && matchesRange;
      }),
    [bookingRows, customDateRange, customerTypeFilter, hiddenRefs, range, refunds, requestNotes, search, statusFilter],
  );

  const handleConfirmBooking = async (booking: Booking) => {
    if (!supabase) return;
    if (booking.refundStatus === 'submitting' || booking.refundStatus === 'processing' || booking.refundStatus === 'review_required') {
      setBookingDataError('This booking cannot be confirmed while its refund is being processed or reviewed.');
      return;
    }
    try {
      if (booking.paymentAttemptId) {
        if (booking.paymentStatus === 'PaymentSubmitted') {
          await confirmCustomerManualPayment(supabase, 'booking', booking.paymentAttemptId);
        } else {
          await reviewCustomerBookingRequest(supabase, booking.paymentAttemptId, true);
        }
        setBookingRows((await loadAdminBookings(supabase)).filter(isBookingRecord));
      } else {
        await updateAdminBooking(supabase, booking.reference, { status: 'Confirmed' });
        setBookingRows((current) => current.map((row) =>
          row.reference === booking.reference ? { ...row, status: 'Confirmed' } : row,
        ));
      }
      setConfirmBooking(null);
      setMenuOpen(null);
    } catch (error) {
      console.error('Unable to confirm the booking.', error);
      setBookingDataError(error instanceof Error ? error.message : 'The booking could not be confirmed.');
    }
  };

  const handleRejectBooking = async (booking: Booking) => {
    if (!supabase) return;
    try {
      if (booking.paymentAttemptId) {
               if (booking.paymentStatus === 'PaymentSubmitted' && !booking.fullReject) {
          await rejectCustomerManualPaymentProof(supabase, 'booking', booking.paymentAttemptId);
          await rejectCustomerManualPaymentProof(supabase, 'booking', booking.paymentAttemptId);
        } else {
          await reviewCustomerBookingRequest(supabase, booking.paymentAttemptId, false);
        }
        setBookingRows((await loadAdminBookings(supabase)).filter(isBookingRecord));
        if (booking.fullReject || booking.paymentProofRejectedReason) {
          setBookingDataError('The request was rejected. The customer already paid. Send the refund manually, then use "Upload refund proof" in the booking menu.');
        }
        setRejectBooking(null);
        setMenuOpen(null);
        return;
      }
      if (booking.paymentStatus === 'Paid' && !/paymongo/i.test(booking.paymentMethod || '')) {
        await updateAdminBooking(supabase, booking.reference, {
          status: 'Cancelled',
          refundStatus: 'manual_required',
        });
        setBookingRows((await loadAdminBookings(supabase)).filter(isBookingRecord));
        setBookingDataError('The booking was cancelled. Send the refund manually, then use "Upload refund proof" in the booking menu.');
        setRejectBooking(null);
        setMenuOpen(null);
        return;
      }
      const result = await rejectBookingWithRefund(supabase, booking.reference);
      setBookingRows((current) => current.map((row) =>
        row.reference === booking.reference
          ? {
            ...row,
            status: result.bookingStatus,
            rejected: result.bookingStatus === 'Cancelled',
            refundStatus: result.refundStatus,
          }
          : row,
      ));
      setRejectBooking(null);
      setMenuOpen(null);
      if (result.message && ['manual_required', 'review_required', 'failed'].includes(result.refundStatus)) {
        setBookingDataError(result.message);
      }
    } catch (error) {
      console.error('Unable to reject the booking or process its refund.', error);
      setBookingDataError(error instanceof Error ? error.message : 'The booking refund could not be processed.');
      try {
        setBookingRows((await loadAdminBookings(supabase)).filter(isBookingRecord));
      } catch (refreshError) {
        console.error('Unable to refresh booking refund status.', refreshError);
      }
    }
  };

  const handleSaveBookingRemarks = async (booking: Booking, remarks: string) => {
    if (!supabase) {
      setBookingDataError('The shared Supabase database is not configured.');
      return;
    }
    try {
      if (booking.paymentAttemptId) {
        const savedRemarks = await saveRequestRemarks(supabase, booking.reference, remarks);
        setRequestNotes((current) => ({ ...current, [booking.reference]: savedRemarks }));
      } else {
        const savedRemarks = await saveAdminBookingRemarks(supabase, booking.reference, remarks);
        setBookingRows((current) => current.map((row) =>
          row.reference === booking.reference ? { ...row, remarks: savedRemarks } : row,
        ));
      }
      setRemarksBooking(null);
      setBookingDataError('');
    } catch (error) {
      console.error('Unable to save booking remarks.', error);
      setBookingDataError(error instanceof Error ? error.message : 'Booking remarks could not be saved.');
    }
  };

  const handleSaveRefundProof = async (booking: Booking, amount: number, note: string, file: File | null) => {
    if (!supabase) throw new Error('The shared Supabase database is not configured.');
    const existing = refunds[booking.reference];
    const saved = await saveRefundProof(supabase, {
      reference: booking.reference,
      userId: booking.userId || existing?.userId || null,
      customerEmail: booking.email,
      amount,
      note,
      file,
      existingProofPath: existing?.proofPath ?? null,
    });
    setRefunds((current) => ({ ...current, [booking.reference]: saved }));
    setRefundBooking(null);
  };

  const handleDeleteBooking = async (booking: Booking) => {
    if (!supabase) throw new Error('The shared Supabase database is not configured.');
    if (refunds[booking.reference]?.status === 'requested') {
      throw new Error('This customer is waiting for a refund. Upload the refund proof before deleting the booking.');
    }
    await hideAdminBooking(supabase, booking.reference);
    setHiddenRefs((current) => new Set(current).add(booking.reference));
    setDeleteBooking(null);
  };

  const handleRescheduleBooking = async (
    booking: Booking,
    date: string,
    dateLabel: string,
    time: string,
    startAt: string,
    endAt: string,
  ) => {
    if (!supabase) {
      setBookingDataError('The shared Supabase database is not configured.');
      return;
    }
    const updated = refreshLegacyBooking({ ...booking, bookingDate: date, date: dateLabel, time });
    try {
      await rescheduleAdminBooking(supabase, booking.reference, date, startAt, endAt, {
        date: dateLabel,
        time: updated.time,
        duration: updated.duration,
        amount: updated.amount,
      });
      setBookingRows((current) => current.map((row) => row.reference === booking.reference ? updated : row));
      setRescheduleBooking(null);
      setBookingDataError('');
    } catch (error) {
      console.error('Unable to reschedule booking.', error);
      setBookingDataError(error instanceof Error ? error.message : 'The booking schedule could not be updated.');
    }
  };

  const handleCopy = async () => {
    const bookingUrl = new URL('/court/court', window.location.origin).toString();
    await navigator.clipboard?.writeText(bookingUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleNav = (nextView?: View) => {
    if (nextView) setView(nextView);
    else setToast(true);
    window.setTimeout(() => setToast(false), 2200);
  };

  const signOutAdmin = async () => {
    if (!supabase) {
      setAdminSignOutError('Administrator authentication is not configured.');
      return;
    }
    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.error('Unable to sign out of the admin dashboard.', error);
        setAdminSignOutError('Unable to sign out. Please try again.');
        return;
      }
      window.location.assign('/admin-login');
    } catch (error) {
      console.error('Unable to sign out of the admin dashboard.', error);
      setAdminSignOutError('Unable to sign out. Please try again.');
    }
  };

  const dataError = bookingDataError || extrasError;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <img className="brand-logo" src="/match-point-logo.jpg" alt="Match Point Pickle Court" />
          <span className="brand-name">Match <span>Point</span></span>
        </div>
        <nav className="main-nav" aria-label="Main navigation">
          {navItems.map(({ label, icon: Icon, view: nextView }) => (
            <button key={label} aria-label={label} title={label} className={`nav-item ${view === nextView ? 'active' : ''}`} onClick={() => handleNav(nextView)}>
              <Icon size={16} strokeWidth={1.8} /><span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="admin-account-control">
          <div className="profile-mark">{getVenueInitials(venueName)}<span /></div>
          <button className="admin-sign-out" type="button" onClick={() => { void signOutAdmin(); }} aria-label="Sign out of admin dashboard" title="Sign out">
            <LogOut size={15} /><span>Sign out</span>
          </button>
        </div>
      </header>
      {adminSignOutError && <div className="admin-session-error" role="alert">{adminSignOutError}</div>}
      {dataError && <div className="admin-session-error" role="alert">{dataError}</div>}

      <main className="page-content">
        {view === 'home' ? (
          <HomeView range={range} customDateRange={customDateRange} setRange={setRange} onCopy={handleCopy} copied={copied} onAction={handleNav} onReviewPending={() => { setStatusFilter('Pending'); setView('bookings'); }} onAddCourt={() => setCourtModalOpen(true)} onManageCourts={() => setView('courts')} onCustomRange={() => setCustomRangeOpen(true)} bookings={bookingRows} refunds={refunds} />
        ) : view === 'bookings' ? (
          <BookingsView range={range} setRange={setRange} search={search} setSearch={setSearch} statusFilter={statusFilter} setStatusFilter={setStatusFilter} customerTypeFilter={customerTypeFilter} setCustomerTypeFilter={setCustomerTypeFilter} bookings={filteredBookings} refunds={refunds} menuOpen={menuOpen} setMenuOpen={setMenuOpen} onConfirm={setConfirmBooking} onReject={setRejectBooking} onRemarks={setRemarksBooking} onReceipt={setReceiptBooking} onReschedule={setRescheduleBooking} onProof={setProofBooking} onRefund={setRefundBooking} onDelete={setDeleteBooking} onCustomRange={() => setCustomRangeOpen(true)} />
        ) : view === 'open-plays' ? (
          <OpenPlaysView liveOpenPlay={liveOpenPlay} onSetLive={(session) => setLiveOpenPlay(session)} />
        ) : view === 'courts' ? (
          <CourtsView bookings={bookingRows} refunds={refunds} />
        ) : view === 'loyalty' ? (
          <LoyaltyView bookings={bookingRows} />
        ) : (
          <SettingsView />
        )}
      </main>
      {confirmBooking && <ConfirmBookingModal booking={confirmBooking} onKeep={() => setConfirmBooking(null)} onConfirm={() => { void handleConfirmBooking(confirmBooking); }} />}
      {rejectBooking && <RejectBookingModal booking={rejectBooking} onKeep={() => setRejectBooking(null)} onReject={() => { void handleRejectBooking(rejectBooking); }} />}
      {remarksBooking && <RemarksModal booking={remarksBooking} onClose={() => setRemarksBooking(null)} onSave={(remarks) => { void handleSaveBookingRemarks(remarksBooking, remarks); }} />}
      {receiptBooking && <ReceiptModal booking={receiptBooking} onClose={() => setReceiptBooking(null)} />}
      {rescheduleBooking && <RescheduleModal booking={rescheduleBooking} onClose={() => setRescheduleBooking(null)} onSave={(date, dateLabel, time, startAt, endAt) => { void handleRescheduleBooking(rescheduleBooking, date, dateLabel, time, startAt, endAt); }} />}
      {proofBooking && <ProofModal booking={proofBooking} onClose={() => setProofBooking(null)} />}
      {refundBooking && <RefundProofModal booking={refundBooking} refund={refunds[refundBooking.reference]} onClose={() => setRefundBooking(null)} onSave={(amount, note, file) => handleSaveRefundProof(refundBooking, amount, note, file)} />}
      {deleteBooking && <DeleteBookingModal booking={deleteBooking} refund={refunds[deleteBooking.reference]} onKeep={() => setDeleteBooking(null)} onDelete={() => handleDeleteBooking(deleteBooking)} />}
      {courtModalOpen && <CourtModal onClose={() => setCourtModalOpen(false)} />}
      {customRangeOpen && <CustomRangeModal initialRange={customDateRange} onClose={() => setCustomRangeOpen(false)} onApply={(selectedRange) => { setCustomDateRange(selectedRange); setRange('Custom range'); setCustomRangeOpen(false); }} />}
      {liveOpenPlay && <LiveOpenPlayModal session={liveOpenPlay} onClose={() => setLiveOpenPlay(null)} onManageRoster={() => { setLiveOpenPlay(null); setView('open-plays'); }} />}
      {toast && <div className="toast"><CircleHelp size={17} /><span>That workspace tool is coming soon</span><button onClick={() => setToast(false)}><X size={15} /></button></div>}
    </div>
  );
}

function DateFilters({ range, setRange, onCustomRange }: { range: DateRangeLabel; setRange: (value: DateRangeLabel) => void; onCustomRange?: () => void }) {
  const options: DateRangeLabel[] = ['All dates', 'Today', 'This week', 'This month'];
  return <div className="date-filters">{options.map((item) => <button key={item} className={range === item ? 'selected' : ''} onClick={() => setRange(item)}>{item}</button>)}<button className={range === 'Custom range' ? 'selected' : ''} onClick={() => onCustomRange ? onCustomRange() : setRange('Custom range')}><CalendarDays size={14} /> Custom range</button></div>;
}

function BookingLink({ onCopy, copied }: { onCopy: () => void; copied: boolean }) {
  return <div className="booking-link"><div className="link-icon"><Link2 size={17} /></div><div><small>BOOKING LINK</small><strong>matchpoint.cc/court/court</strong></div><button onClick={onCopy}><Copy size={15} />{copied ? 'Copied' : 'Copy'}</button><button className="link-external" aria-label="Open booking link" onClick={() => window.open('/court/court', '_blank', 'noopener,noreferrer')}><ExternalLink size={16} /></button></div>;
}

function HomeView({ range, customDateRange, setRange, onCopy, copied, onAction, onReviewPending, onAddCourt, onManageCourts, onCustomRange, bookings, refunds }: { range: DateRangeLabel; customDateRange: CustomDateRange | null; setRange: (value: DateRangeLabel) => void; onCopy: () => void; copied: boolean; onAction: (view?: View) => void; onReviewPending: () => void; onAddCourt: () => void; onManageCourts: () => void; onCustomRange: () => void; bookings: Booking[]; refunds: Record<string, BookingRefund> }) {
  const [now, setNow] = useState(() => new Date());
  const [typedGreeting, setTypedGreeting] = useState('');
  const [dashboardCourts, setDashboardCourts] = useState(readDashboardCourts);
  const [closures, setClosures] = useState(getSpecialDateOverrides);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const syncStorage = (event: StorageEvent) => {
      if (event.key === 'match-point-courts') setDashboardCourts(readDashboardCourts());
      if (event.key === 'match-point-closures') setClosures(getSpecialDateOverrides());
    };
    const syncCourts = () => setDashboardCourts(readDashboardCourts());
    const syncClosures = () => setClosures(getSpecialDateOverrides());
    window.addEventListener('storage', syncStorage);
    window.addEventListener('match-point-court-rates-updated', syncCourts);
    window.addEventListener(SPECIAL_DATES_UPDATED_EVENT, syncClosures);
    return () => {
      window.removeEventListener('storage', syncStorage);
      window.removeEventListener('match-point-court-rates-updated', syncCourts);
      window.removeEventListener(SPECIAL_DATES_UPDATED_EVENT, syncClosures);
    };
  }, []);

  const selectedBookings = useMemo(
    () => bookings.filter((booking) => bookingMatchesDateRange(booking, range, customDateRange, now)),
    [bookings, customDateRange, now, range],
  );
  const activeSelectedBookings = selectedBookings.filter((booking) => booking.status !== 'Cancelled');
  const customerCount = new Set(activeSelectedBookings.map((booking) => {
    const userId = (booking.userId || '').trim();
    const email = booking.email.trim().toLowerCase();
    const phone = (booking.phone || '').replace(/\D/g, '');
    const name = booking.customer.trim().toLowerCase();
    return userId ? `user:${userId}` : email ? `email:${email}` : phone ? `phone:${phone}` : `name:${name}`;
  })).size;
  const occupancy = useMemo(
    () => getOccupancyMetrics(bookings, getDateRangeBounds(range, customDateRange, now), dashboardCourts, closures),
    [bookings, closures, customDateRange, dashboardCourts, now, range],
  );
  const customRangeLabel = customDateRange
    ? `${new Date(`${customDateRange.start}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} – ${new Date(`${customDateRange.end}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
    : 'Custom range';
  const rangeDetail = range === 'Custom range' ? customRangeLabel : range;

  const hour = now.getHours();
  const period = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  const dateLabel = now.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).toUpperCase();
  const venueName = getVenueName();
  const greeting = `Good ${period}, ${venueName}.`;

  useEffect(() => {
    let characterIndex = 0;
    let deleting = false;
    let timer: number;

    const runTypewriter = () => {
      if (!deleting) {
        characterIndex += 1;
        setTypedGreeting(greeting.slice(0, characterIndex));
        if (characterIndex === greeting.length) {
          deleting = true;
          timer = window.setTimeout(runTypewriter, 2200);
          return;
        }
      } else {
        characterIndex -= 1;
        setTypedGreeting(greeting.slice(0, characterIndex));
        if (characterIndex === 0) {
          deleting = false;
          timer = window.setTimeout(runTypewriter, 500);
          return;
        }
      }
      timer = window.setTimeout(runTypewriter, deleting ? 35 : 55);
    };

    setTypedGreeting('');
    timer = window.setTimeout(runTypewriter, 250);
    return () => window.clearTimeout(timer);
  }, [greeting]);

  return <>
    <section className="hero-row"><div><div className="eyebrow"><span /> {venueName.toUpperCase()} · {dateLabel}</div><h1 className="typewriter-greeting">{typedGreeting}<span className="typewriter-caret" /></h1></div></section>
    <div className="toolbar-row"><DateFilters range={range} setRange={setRange} onCustomRange={onCustomRange} /><BookingLink onCopy={onCopy} copied={copied} /></div>
    <section className="dashboard-grid"><RevenueCard bookings={bookings} refunds={refunds} onAction={() => onAction('bookings')} /><CourtTimeline bookings={bookings} /></section>
    <div className="quick-actions"><ActionCard icon={Plus} label="Add court" onClick={onAddCourt} /><ActionCard icon={Grid2X2} label="Manage courts" onClick={onManageCourts} /><ActionCard icon={Eye} label="View bookings" onClick={() => onAction('bookings')} /><ActionCard icon={ClipboardList} label="Review pending" onClick={onReviewPending} /></div>
    <section className="stats-grid"><StatCard label="BOOKINGS" value={String(activeSelectedBookings.length)} detail={rangeDetail} icon={Ticket} /><StatCard label="CUSTOMERS" value={String(customerCount)} detail={rangeDetail} icon={Users} /><StatCard label="OCCUPANCY" value={occupancy ? `${occupancy.percentage}%` : '—'} detail={occupancy ? `${occupancy.reservedSlots} / ${occupancy.totalSlots} reserved slots` : 'Pick a date range'} icon={CircleHelp} /><button className="review-card" onClick={onReviewPending}><small>NEEDS REVIEW</small><strong>Approve or decline</strong><ArrowRight size={18} /></button></section>
  </>;
}

function RevenueCard({ bookings, refunds, onAction }: { bookings: Booking[]; refunds: Record<string, BookingRefund>; onAction: () => void }) {
  const totals = getRevenueTotals(bookings, refunds);
  return <div className="revenue-card">
    <div className="eyebrow"><span /> NET REVENUE · ALL DATES</div>
    <strong>{formatCurrency(totals.net)}</strong>
    <div className="revenue-line" />
    <div className="revenue-split three">
      <div><small><span /> Collected</small><b>{formatCurrency(totals.collected)}</b></div>
      <div><small><span className="refund-dot" /> Refunded</small><b>−{formatCurrency(totals.refunded)}</b></div>
      <div><small><span className="orange-dot" /> Upcoming</small><b>{formatCurrency(totals.upcoming)}</b></div>
    </div>
    {totals.pendingRefundCount > 0 && <small className="revenue-refund-alert">{totals.pendingRefundCount} refund request{totals.pendingRefundCount === 1 ? '' : 's'} waiting · {formatCurrency(totals.pendingRefunds)}</small>}
    <button className="view-all" onClick={onAction}>View all bookings <ArrowRight size={15} /></button>
  </div>;
}

function CourtTimeline({ bookings }: { bookings: Booking[] }) {
  const today = toISODate(new Date());
  const todaysBookings = bookings.filter((booking) =>
    booking.status !== 'Cancelled'
    && (booking.bookingDate || toISODate(parseBookingDate(booking.date))) === today,
  );
  return <div className="timeline-card">
    <div className="timeline-header"><strong>Today’s reservations</strong><span>{new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span></div>
    <div className="timeline-body">
      {todaysBookings.length ? todaysBookings.map((booking) => (
        <div className="court-row" key={booking.reference}>
          <strong>{booking.court}</strong>
          <div className="court-track"><span>{booking.time} · {booking.customer} · {booking.status}</span></div>
        </div>
      )) : <p>No bookings for today.</p>}
    </div>
  </div>;
}

function ActionCard({ icon: Icon, label, onClick }: { icon: typeof Plus; label: string; onClick: () => void }) { return <button className="action-card" onClick={onClick}><span><Icon size={18} /></span><strong>{label}</strong><ChevronRight size={15} /></button>; }
function StatCard({ label, value, detail, icon: Icon }: { label: string; value: string; detail: string; icon: typeof Ticket }) { return <div className="stat-card"><small><Icon size={14} /> {label}</small><strong>{value}</strong><span>{detail}</span></div>; }

function BookingsView({ range, setRange, search, setSearch, statusFilter, setStatusFilter, customerTypeFilter, setCustomerTypeFilter, bookings: rows, refunds, menuOpen, setMenuOpen, onConfirm, onReject, onRemarks, onReceipt, onReschedule, onProof, onRefund, onDelete, onCustomRange }: { range: DateRangeLabel; setRange: (value: DateRangeLabel) => void; search: string; setSearch: (value: string) => void; statusFilter: StatusFilter; setStatusFilter: (value: StatusFilter) => void; customerTypeFilter: 'All' | CustomerType; setCustomerTypeFilter: (value: 'All' | CustomerType) => void; bookings: Booking[]; refunds: Record<string, BookingRefund>; menuOpen: string | null; setMenuOpen: (value: string | null) => void; onConfirm: (booking: Booking) => void; onReject: (booking: Booking) => void; onRemarks: (booking: Booking) => void; onReceipt: (booking: Booking) => void; onReschedule: (booking: Booking) => void; onProof: (booking: Booking) => void; onRefund: (booking: Booking) => void; onDelete: (booking: Booking) => void; onCustomRange: () => void }) {
  const [viewMode, setViewMode] = useState<'Table' | 'Day' | 'Week'>('Table');
  const confirmed = rows.filter((booking) => booking.status === 'Confirmed').length;
  const totalBookings = rows.length;
  const cancelled = rows.filter((booking) => booking.status === 'Cancelled').length;
  const pending = rows.filter((booking) => booking.status === 'Pending').length;
  const totals = getRevenueTotals(rows, refunds);
  const percent = (count: number) => totalBookings === 0 ? '0% of total' : `${Math.round((count / totalBookings) * 100)}% of total`;
  return <>
    <section className="bookings-heading"><div><div className="eyebrow">MATCH POINT · RESERVATIONS</div><h1>Bookings</h1><p>Manage reservations, confirm payments, and send refunds.</p></div><div className="view-toggle">{(['Table', 'Day', 'Week'] as const).map((mode) => <button key={mode} className={viewMode === mode ? 'selected' : ''} onClick={() => setViewMode(mode)}>{mode}</button>)}</div></section>
    <DateFilters range={range} setRange={setRange} onCustomRange={onCustomRange} />
    <div className="booking-summary">
      <SummaryCard label="TOTAL CONFIRMED" value={String(confirmed)} detail="Confirmed bookings only" color="green" />
      <SummaryCard label="CANCELLED" value={String(cancelled)} detail={percent(cancelled)} color="red" />
      <SummaryCard label="PENDING" value={String(pending)} detail={percent(pending)} color="orange" />
      <SummaryCard label="REFUNDED" value={formatCurrency(totals.refunded)} detail={totals.pendingRefundCount ? `${totals.pendingRefundCount} refund request${totals.pendingRefundCount === 1 ? '' : 's'} waiting` : 'No refund requests waiting'} color="red" />
      <SummaryCard label="NET REVENUE" value={formatCurrency(totals.net)} detail="Collected minus refunds" color="purple" />
    </div>
    <div className="table-tools"><div className="table-filter-group"><div className="status-select"><Filter size={15} /><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}><option value="All">Status · All</option><option value="Pending">Pending</option><option value="Confirmed">Confirmed</option><option value="Cancelled">Cancelled</option><option value="RefundRequested">Refund requested</option><option value="Refunded">Refunded</option></select><ChevronDown size={14} /></div><div className="status-select customer-filter"><Users size={15} /><select value={customerTypeFilter} onChange={(event) => setCustomerTypeFilter(event.target.value as 'All' | CustomerType)}><option value="All">Customer · All</option><option value="Member">Member</option><option value="Regular">Regular</option></select><ChevronDown size={14} /></div></div><label className="search-box"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search bookings..." /></label></div>
    {viewMode === 'Table'
      ? <div className="table-wrap"><table><thead><tr><th>REF</th><th>CUSTOMER</th><th>COURT</th><th>DATE</th><th>TIME</th><th>AMOUNT</th><th>STATUS</th><th /></tr></thead><tbody>{rows.map((booking) => <BookingRow key={booking.reference} booking={booking} refund={refunds[booking.reference]} menuOpen={menuOpen} setMenuOpen={setMenuOpen} onConfirm={onConfirm} onReject={onReject} onRemarks={onRemarks} onReceipt={onReceipt} onReschedule={onReschedule} onProof={onProof} onRefund={onRefund} onDelete={onDelete} />)}</tbody></table>{rows.length === 0 && <div className="empty-state">No bookings match your filters.</div>}</div>
      : <div className="booking-calendar-view"><div className="booking-calendar-heading"><strong>{viewMode} view - bookings in the selected date range</strong><span>{rows.length} bookings</span></div>{rows.map((booking) => <button className="booking-calendar-card" key={booking.reference} onClick={() => onProof(booking)}><span>{booking.time}</span><strong>{booking.customer}</strong><small>{booking.court} · {booking.status}</small><b>{booking.amount}</b></button>)}{rows.length === 0 && <div className="empty-state">No bookings match your filters.</div>}</div>}
    <div className="table-footer">Showing 1–{rows.length} of {rows.length} entries ({rows.length} bookings)</div>
  </>;
}

function BookingRow({ booking, refund, menuOpen, setMenuOpen, onConfirm, onReject, onRemarks, onReceipt, onReschedule, onProof, onRefund, onDelete }: { booking: Booking; refund?: BookingRefund; menuOpen: string | null; setMenuOpen: (value: string | null) => void; onConfirm: (booking: Booking) => void; onReject: (booking: Booking) => void; onRemarks: (booking: Booking) => void; onReceipt: (booking: Booking) => void; onReschedule: (booking: Booking) => void; onProof: (booking: Booking) => void; onRefund: (booking: Booking) => void; onDelete: (booking: Booking) => void }) {
  const courtAmount = getBookingCourtAmount(booking);
  const fee = getConvenienceFee(booking.time, booking);
  const total = courtAmount + (fee.payer === 'player' ? fee.amount : 0);
  const canApproveRequest = booking.paymentAttemptId
    && (booking.paymentStatus === 'AwaitingApproval' || booking.paymentStatus === 'PaymentExpired');
  const paymentSubmitted = booking.paymentStatus === 'PaymentSubmitted';
  const canRejectRequest = !booking.paymentAttemptId || booking.paymentStatus !== 'PaymentPending';
  const isClosed = booking.status === 'Cancelled';
  const refundRequested = refund?.status === 'requested';
  const refunded = refund?.status === 'refunded';
  const runAction = (action: (target: Booking) => void) => {
    setMenuOpen(null);
    action(booking);
  };

  return <tr>
    <td data-label="Reference"><strong className="reference">{booking.reference}</strong><small>{formatBookingCreatedAt(booking.createdAt)}</small><small>{booking.paymentAttemptId ? `Payment: ${booking.paymentStatus || 'Awaiting approval'}` : `${fee.payer === 'player' ? '+' : 'Venue covers'} ₱${fee.amount} convenience fee${fee.plan === 'per3Hours' ? ` (${fee.blocks} × 3h)` : ''}`}</small>{booking.remarks && <small className="booking-remark">Remark: {booking.remarks}</small>}{booking.conflict === 'reserved' && <small className="booking-conflict">⚠ This time is already reserved. Approving will fail.</small>}
    {booking.conflict === 'reserved' && <small className="booking-conflict">⚠ This time is already booked. Verifying will fail. Reject &amp; refund this customer.</small>}
    {booking.conflict === 'earlier' && <small className="booking-conflict">⚠ Another customer sent payment earlier for this time.</small>}
    {booking.conflict === 'first' && <small className="booking-conflict">First in line. Other customers also paid for this time.</small>}<div className="row-total"><small>TOTAL</small><b>{formatCurrency(total)}</b></div></td>
    <td data-label="Customer"><div className="customer"><span>{booking.initials}</span><div><strong>{booking.customer}</strong><span className={`customer-type ${booking.customerType.toLowerCase()}`}>{booking.customerType}</span><small>{booking.email}</small>{booking.phone && <small>{booking.phone}</small>}{booking.notes && <small>Note: {booking.notes}</small>}{(booking.proofImage || !booking.paymentAttemptId) && <button className="proof-button" onClick={() => onProof(booking)}><ShieldCheck size={12} /> {booking.proofImage ? 'View payment proof' : 'View payment'}</button>}</div></div></td>
    <td data-label="Court">{booking.court}</td>
    <td data-label="Date"><CalendarDays size={14} /> {booking.date}</td>
    <td data-label="Time">{booking.time}<small>{booking.duration}</small></td>
    <td data-label="Amount"><strong>{formatCurrency(courtAmount)}</strong></td>
    <td data-label="Status">
      <span className={`status ${booking.status.toLowerCase()}`}><i /> {booking.status.toUpperCase()}</span>
      {refundRequested && <span className="refund-badge requested">REFUND REQUESTED</span>}
      {refunded && <span className="refund-badge refunded">REFUNDED · {formatCurrency(refund?.amount ?? total)}</span>}
      {refund?.reason && <small>Reason: {refund.reason}</small>}
      {!refund && booking.refundStatus && booking.refundStatus !== 'none' && <small className="refund-state">Refund {booking.refundStatus.replace(/_/g, ' ')}</small>}
    </td>
        <td className="row-menu">
      <button aria-label={`Actions for booking ${booking.reference}`} onClick={() => setMenuOpen(menuOpen === booking.reference ? null : booking.reference)}><MoreHorizontal size={17} /></button>
      {menuOpen === booking.reference && <div className="context-menu">
        <button onClick={() => runAction(onReceipt)}><WalletCards size={15} /> Show receipt</button>
        <button onClick={() => runAction(onRemarks)}><ClipboardList size={15} /> Add remarks</button>
        {!booking.paymentAttemptId && !isClosed && <button onClick={() => runAction(onReschedule)}><CalendarDays size={15} /> Reschedule</button>}
        {canApproveRequest && <button className="confirm" onClick={() => onConfirm(booking)}><Check size={15} /> Approve &amp; send payment details</button>}
        {paymentSubmitted && <button className="confirm" onClick={() => onConfirm(booking)}><Check size={15} /> Verify payment</button>}
        {!booking.paymentAttemptId && booking.status === 'Pending' && <button className="confirm" onClick={() => onConfirm(booking)}><Check size={15} /> Confirm booking</button>}
        {!isClosed && canRejectRequest && <button className="reject" onClick={() => onReject(booking)}><X size={15} /> {paymentSubmitted ? 'Return proof for correction' : booking.paymentAttemptId ? 'Reject request' : 'Reject booking'}</button>}
        {!isClosed && paymentSubmitted && <button className="reject" onClick={() => onReject({ ...booking, fullReject: true })}><X size={15} /> Reject &amp; refund</button>}
        {isClosed && <button className={refundRequested ? 'confirm' : undefined} onClick={() => runAction(onRefund)}>{refunded ? <><ShieldCheck size={15} /> View refund proof</> : <><Upload size={15} /> {refundRequested ? 'Send refund proof' : 'Upload refund proof'}</>}</button>}
        {isClosed && !refundRequested && <button className="reject" onClick={() => runAction(onDelete)}><Trash2 size={15} /> Delete booking</button>}
      </div>}
    </td>
  </tr>;
}
function SummaryCard({ label, value, detail, color }: { label: string; value: string; detail: string; color: string }) { return <div className="summary-card"><small className={color}><i /> {label}</small><strong>{value}</strong><span>{detail}</span></div>; }
function ConfirmBookingModal({ booking, onKeep, onConfirm }: { booking: Booking; onKeep: () => void; onConfirm: () => void }) {
  const [paymentVerified, setPaymentVerified] = useState(false);
  const payMongoVerified = booking.paymentStatus === 'Paid' && /paymongo/i.test(booking.paymentMethod || '');
  const paymentSubmitted = booking.paymentStatus === 'PaymentSubmitted';
  const approvalRequest = Boolean(booking.paymentAttemptId) && !paymentSubmitted;
  const canConfirm = payMongoVerified || paymentVerified;

  return <div className="modal-backdrop confirm-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onKeep(); }}>
    <div className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirm-booking-title">
      <h2 id="confirm-booking-title">{approvalRequest ? 'Approve booking request?' : 'Confirm this booking?'}</h2>
      <p>{approvalRequest
        ? 'The customer will receive the venue’s payment instructions after approval. The court time will be held for 24 hours while they send payment and upload proof.'
        : paymentSubmitted
        ? 'Check the venue account directly and confirm the exact amount was received before marking this booking paid.'
        : payMongoVerified
        ? `${booking.reference}: PayMongo confirmed the exact GCash payment amount.`
        : `${booking.reference}: verify the payment reference and exact amount in the official payment account. Uploaded screenshots alone do not prove that payment was received.`}</p>
      {!approvalRequest && !payMongoVerified && <label className="loyalty-amount-verification">
        <input type="checkbox" checked={paymentVerified} onChange={(event) => setPaymentVerified(event.target.checked)} />
        <span>{paymentSubmitted ? 'I verified the exact transfer in the venue account.' : 'I verified the payment reference and exact amount in the official account.'}</span>
      </label>}
      <div className="confirm-actions">
        <button className="keep-button" onClick={onKeep}>Keep</button>
        <button className="confirm-button" disabled={!approvalRequest && !canConfirm} onClick={onConfirm}>{approvalRequest ? 'Approve & send payment details' : paymentSubmitted ? 'Confirm payment & booking' : 'Confirm booking'}</button>
      </div>
    </div>
  </div>;
}

function RejectBookingModal({ booking, onKeep, onReject }: { booking: Booking; onKeep: () => void; onReject: () => void }) {
  if (booking.paymentAttemptId) {
    const proofSubmitted = booking.paymentStatus === 'PaymentSubmitted' && !booking.fullReject;
    const previouslyReturned = Boolean(booking.fullReject || booking.paymentProofRejectedReason);
    return <div className="modal-backdrop confirm-backdrop"><div className="confirm-modal" role="dialog" aria-modal="true"><h2>{proofSubmitted ? 'Return this proof for correction?' : 'Reject this request?'}</h2><p>{proofSubmitted
      ? 'This returns the request to the customer for corrected proof; it does not verify or refund any transfer. Check the venue account before taking action on funds.'
      : previouslyReturned
        ? 'No payment was taken through Courtflow, but proof was previously submitted. Verify whether a direct transfer arrived and arrange any refund manually before closing the request.'
        : 'No payment has been taken through Courtflow. The customer will be notified that the request was not approved.'}</p><div className="confirm-actions"><button className="keep-button" onClick={onKeep}>Keep</button><button className="reject-confirm-button" onClick={onReject}>{proofSubmitted ? 'Return proof' : 'Reject request'}</button></div></div></div>;
  }
  const hasPayMongoPayment = booking.paymentStatus === 'Paid' && /paymongo/i.test(booking.paymentMethod || '');
  const hasManualPayment = booking.paymentStatus === 'Paid' && !hasPayMongoPayment;
  return <div className="modal-backdrop confirm-backdrop"><div className="confirm-modal" role="dialog" aria-modal="true"><h2>Reject this booking?</h2><p>{hasPayMongoPayment
    ? 'PayMongo will refund the paid amount to the customer’s original GCash wallet. The booking stays pending until PayMongo confirms the refund.'
    : hasManualPayment
      ? 'This direct payment cannot be refunded automatically. You will need to arrange the refund through the venue account.'
      : 'No payment has been taken for this booking request.'}</p><div className="confirm-actions"><button className="keep-button" onClick={onKeep}>Keep</button><button className="reject-confirm-button" onClick={onReject}>Reject booking</button></div></div></div>;
}

function RemarksModal({ booking, onClose, onSave }: { booking: Booking; onClose: () => void; onSave: (remarks: string) => void }) {
  const [remarks, setRemarks] = useState(booking.remarks || '');
  return <div className="modal-backdrop"><div className="action-modal"><button className="modal-close" onClick={onClose}><X size={17} /></button><h2>Booking remarks</h2><p>{booking.reference}</p><textarea value={remarks} onChange={(event) => setRemarks(event.target.value)} placeholder="Add an internal note..." /><div className="confirm-actions"><button className="keep-button" onClick={onClose}>Cancel</button><button className="confirm-button" onClick={() => onSave(remarks)}>Save remark</button></div></div></div>;
}

function ReceiptModal({ booking, onClose }: { booking: Booking; onClose: () => void }) {
  const fee = getConvenienceFee(booking.time, booking);
  const feeLabel = fee.plan === 'per3Hours'
    ? fee.blocks > 0 ? `Convenience fee (${fee.blocks} x 3h)` : 'Convenience fee (under 3h: no charge)'
    : 'Convenience fee';
  const feeValue = fee.payer === 'player' ? formatCurrency(fee.amount) : 'Covered by venue';
  const downloadReceipt = () => {
    const receipt = `MATCH POINT RECEIPT\n\nInvoice: ${booking.reference}\nCustomer: ${booking.customer}\nCustomer type: ${booking.customerType}\nCourt: ${booking.court}\nDate: ${booking.date}\nTime: ${booking.time}\nAmount: ${booking.amount}\n${feeLabel}: ${feeValue}\nPayment status: ${booking.paymentStatus || 'Not recorded'}\nRefund status: ${booking.refundStatus || 'Not applicable'}\nStatus: ${booking.status}\n`;
    const url = URL.createObjectURL(new Blob([receipt], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${booking.reference}-receipt.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };
  return <div className="modal-backdrop"><div className="action-modal"><button className="modal-close" onClick={onClose}><X size={17} /></button><h2>Booking receipt</h2><div className="receipt-details"><span><b>{booking.reference}</b><em>{booking.status}</em></span><span>Customer<b>{booking.customer}</b></span><span>Customer type<b>{booking.customerType}</b></span><span>Court<b>{booking.court}</b></span><span>Schedule<b>{booking.date}, {booking.time}</b></span><span>Amount<b>{booking.amount}</b></span><span>{feeLabel}<b>{feeValue}</b></span><span>Payment status<b>{booking.paymentStatus || 'Not recorded'}</b></span><span>Refund status<b>{booking.refundStatus || 'Not applicable'}</b></span></div><button className="confirm-button receipt-download" onClick={downloadReceipt}>Download receipt</button></div></div>;
}

function ProofModal({ booking, onClose }: { booking: Booking; onClose: () => void }) {
  return <div className="modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="action-modal proof-modal">
      <button className="modal-close" onClick={onClose} aria-label="Close"><X size={17} /></button>
      <h2>Payment proof</h2>
      <p>{booking.reference} · {booking.customer}</p>
      <p>Payment method: {booking.paymentMethod || 'Not provided'}</p>
      <p>Transfer reference: {booking.paymentReference || 'Not provided'}</p>
      <p>Check that the transfer arrived in the venue account; the screenshot alone does not confirm payment.</p>
      {booking.proofImage
        ? <div className="proof-preview"><img src={booking.proofImage} alt={`Payment proof for ${booking.reference}`} /><span>{booking.amount} · {booking.paymentMethod || 'Payment'}</span></div>
        : <p>No payment proof image was uploaded for this booking.</p>}
      <button className="confirm-button" onClick={onClose}>Done</button>
    </div>
  </div>;
}

function RescheduleModal({ booking, onClose, onSave }: { booking: Booking; onClose: () => void; onSave: (date: string, dateLabel: string, time: string, startAt: string, endAt: string) => void }) {
  const [startText, endText] = booking.time.split(/\s+[–-]\s+/);
  const toTimeInput = (value: string) => {
    const minutes = parseBookingTime(value);
    if (minutes === null) return '09:00';
    const hour = minutes >= 1440 ? 0 : Math.floor(minutes / 60);
    return `${String(hour).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  };
  const formatTimeInput = (value: string, isEnd: boolean) => {
    if (value === '00:00' && isEnd) return '12 MN';
    const [hoursText, minutes] = value.split(':');
    let hours = Number(hoursText);
    const period = hours >= 12 ? 'PM' : 'AM';
    hours %= 12;
    if (hours === 0) hours = 12;
    return `${hours}:${minutes} ${period}`;
  };
  const initialDate = booking.bookingDate && /^\d{4}-\d{2}-\d{2}$/.test(booking.bookingDate)
    ? booking.bookingDate
    : toISODate(parseBookingDate(booking.date));
  const [date, setDate] = useState(initialDate);
  const [startTime, setStartTime] = useState(toTimeInput(startText || ''));
  const [endTime, setEndTime] = useState(toTimeInput(endText || ''));
  const formatDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  return <div className="modal-backdrop"><div className="action-modal"><button className="modal-close" onClick={onClose}><X size={17} /></button><h2>Reschedule booking</h2><p>{booking.reference}</p><label className="action-field">Date<input type="date" min={toISODate(new Date())} value={date} onChange={(event) => setDate(event.target.value)} /></label><div className="range-fields"><label className="action-field">Start time<input type="time" step="3600" value={startTime} onChange={(event) => setStartTime(event.target.value)} /></label><label className="action-field">End time<input type="time" step="3600" value={endTime} onChange={(event) => setEndTime(event.target.value)} /></label></div><div className="confirm-actions"><button className="keep-button" onClick={onClose}>Cancel</button><button className="confirm-button" disabled={!date || !startTime || !endTime} onClick={() => {
    const endValue = endTime === '00:00' ? '24:00' : endTime;
    onSave(date, formatDate(date), `${formatTimeInput(startTime, false)} – ${formatTimeInput(endTime, true)}`, startTime, endValue);
  }}>Save schedule</button></div></div></div>;
}

function RefundProofModal({ booking, refund, onClose, onSave }: { booking: Booking; refund?: BookingRefund; onClose: () => void; onSave: (amount: number, note: string, file: File | null) => Promise<void> }) {
  const total = getBookingTotalAmount(booking);
  const [amount, setAmount] = useState(() => (refund?.amount ?? total).toFixed(2));
  const [note, setNote] = useState(refund?.adminNote || '');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [savedProofUrl, setSavedProofUrl] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const proofPath = refund?.proofPath;
  const isRefunded = refund?.status === 'refunded';

  useEffect(() => {
    const client = supabase;
    if (!proofPath || !client) return undefined;
    let active = true;
    getRefundProofUrl(client, proofPath)
      .then((url) => { if (active) setSavedProofUrl(url); })
      .catch((loadError: unknown) => {
        console.error('Unable to load the saved refund proof.', loadError);
        if (active) setError('The saved refund photo could not be loaded.');
      });
    return () => { active = false; };
  }, [proofPath]);

  useEffect(() => {
    if (!file) {
      setPreview('');
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const chooseFile = (selected?: File) => {
    setError('');
    if (!selected) return;
    const problem = validateRefundProofFile(selected);
    if (problem) {
      setError(problem);
      return;
    }
    setFile(selected);
  };

  const numericAmount = Number(amount);
  const amountValid = Number.isFinite(numericAmount) && numericAmount > 0;
  const canSave = amountValid && Boolean(file || proofPath) && !saving;

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      await onSave(numericAmount, note, file);
    } catch (saveError) {
      console.error('Unable to save the refund proof.', saveError);
      setError(saveError instanceof Error ? saveError.message : 'The refund could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return <div className="modal-backdrop"><div className="action-modal refund-modal" role="dialog" aria-modal="true" aria-labelledby="refund-modal-title">
    <button className="modal-close" onClick={onClose} aria-label="Close"><X size={17} /></button>
    <h2 id="refund-modal-title">{isRefunded ? 'Refund proof' : 'Send refund proof'}</h2>
    <p>{booking.reference} · {booking.customer} · Booking total {formatCurrency(total)}</p>
    {refund?.status === 'requested' && <div className="refund-warning"><strong>The customer requested a refund</strong>{refund.requestedAt && <span> on {new Date(refund.requestedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>}{refund.reason && <p>“{refund.reason}”</p>}</div>}
    <p className="refund-note">Send the money back manually through your GCash or bank account first, then upload a screenshot of the completed transfer. The customer will see this photo in My Bookings, and the amount is deducted from your revenue.</p>
    <label className="action-field">Amount refunded (₱)<input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
    {amountValid && numericAmount > total && <small className="refund-note">This is more than the booking total.</small>}
    <label className="court-photo-upload"><Upload size={15} /><span>{file || proofPath ? 'Replace refund photo' : 'Upload refund photo'}</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => chooseFile(event.target.files?.[0])} /></label>
    {(preview || savedProofUrl) && <div className="proof-preview"><img src={preview || savedProofUrl} alt={`Refund proof for ${booking.reference}`} />{refund?.refundedAt && !preview && <span>Refunded {new Date(refund.refundedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>}</div>}
    <label className="action-field">Note to customer (optional)<textarea value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} placeholder="e.g. Refunded via GCash, ref. 1234567890" /></label>
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="confirm-actions"><button className="keep-button" onClick={onClose}>Cancel</button><button className="confirm-button" disabled={!canSave} onClick={() => { void submit(); }}>{saving ? 'Saving…' : isRefunded ? 'Update refund' : 'Save & mark refunded'}</button></div>
  </div></div>;
}

function DeleteBookingModal({ booking, refund, onKeep, onDelete }: { booking: Booking; refund?: BookingRefund; onKeep: () => void; onDelete: () => Promise<void> }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const paidWithoutRefund = booking.paymentStatus === 'Paid' && refund?.status !== 'refunded';
  const confirmDelete = async () => {
    setDeleting(true);
    setError('');
    try {
      await onDelete();
    } catch (deleteError) {
      console.error('Unable to delete the booking.', deleteError);
      setError(deleteError instanceof Error ? deleteError.message : 'The booking could not be deleted.');
    } finally {
      setDeleting(false);
    }
  };
  return <div className="modal-backdrop confirm-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onKeep(); }}>
    <div className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-booking-title">
      <h2 id="delete-booking-title">Delete this booking?</h2>
      <p>{booking.reference} · {booking.customer} will be removed from your bookings list. The record is kept in the database, so your Home revenue and refund totals stay correct.</p>
      {paidWithoutRefund && <p className="refund-warning">This booking shows a payment, but no refund has been recorded. If you sent money back, upload the refund proof first.</p>}
      {error && <p className="modal-error" role="alert">{error}</p>}
      <div className="confirm-actions">
        <button className="keep-button" onClick={onKeep}>Keep</button>
        <button className="reject-confirm-button" disabled={deleting} onClick={() => { void confirmDelete(); }}><Trash2 size={14} /> {deleting ? 'Deleting…' : 'Delete booking'}</button>
      </div>
    </div>
  </div>;
}

type CourtSettings = {
  name: string;
  description: string;
  image?: string;
  surface: string;
  environment: string;
  published: boolean;
  hourlyRate: number;
  regularDayRate: number;
  regularNightRate: number;
  advanceLimit: number;
  scheduleStart?: string;
  scheduleEnd?: string;
  daySchedules?: Record<string, { start: string; end: string }>;
};

type DashboardCourt = CourtPricingSettings & { published: boolean };

const DEFAULT_COURT_SETTINGS: CourtSettings = {
  name: 'Court',
  description: 'Premium Pickleball Court · Play above the ordinary.',
  image: '/court-1.jpg',
  surface: 'Silica Sand',
  environment: 'Indoor',
  published: true,
  hourlyRate: 550,
  regularDayRate: LOYALTY_REGULAR_RATE,
  regularNightRate: LOYALTY_REGULAR_RATE,
  advanceLimit: 0,
};

const readDashboardCourts = (): DashboardCourt[] => {
  try {
    const stored = localStorage.getItem('match-point-courts');
    if (!stored) return [{ name: 'Court', published: true }];
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) throw new Error('Stored courts are not a list.');
    return parsed.filter((court): court is DashboardCourt =>
      typeof court === 'object'
      && court !== null
      && typeof court.name === 'string'
      && typeof court.published === 'boolean');
  } catch (error) {
    console.error('Unable to load courts for dashboard occupancy.', error);
    return [];
  }
};

const getWeekdayCountInRange = (start: Date, end: Date, weekday: number) => {
  const startOrdinal = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
  const endOrdinal = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  const dayCount = Math.floor((endOrdinal - startOrdinal) / (24 * 60 * 60 * 1000)) + 1;
  const offset = (weekday - start.getDay() + 7) % 7;
  return offset >= dayCount ? 0 : Math.floor((dayCount - 1 - offset) / 7) + 1;
};

const getOccupancyMetrics = (
  bookings: Booking[],
  bounds: DateRangeBounds | null | undefined,
  courts: DashboardCourt[],
  closures: SpecialDateOverride[],
) => {
  if (!bounds) return null;
  const startDate = parseLocalDateKey(bounds.start);
  const endDate = parseLocalDateKey(bounds.end);
  if (!startDate || !endDate) return { percentage: 0, reservedSlots: 0, totalSlots: 0 };

  const publishedCourts = courts.filter((court) => court.published);
  let totalSlots = 0;
  for (let weekday = 0; weekday < 7; weekday += 1) {
    const occurrences = getWeekdayCountInRange(startDate, endDate, weekday);
    if (!occurrences) continue;
    const weekdayOffset = (weekday - startDate.getDay() + 7) % 7;
    const date = new Date(startDate);
    date.setDate(date.getDate() + weekdayOffset);
    let dailySlots = 0;
    publishedCourts.forEach((court) => {
      for (let hour = 0; hour < 24; hour += 1) {
        if (isCourtSlotWithinSchedule(court, date, hour)) dailySlots += 1;
      }
    });
    totalSlots += dailySlots * occurrences;
  }

  const specialDateKeys = new Set(closures.map((closure) => closure.date));
  specialDateKeys.forEach((dateKey) => {
    if (dateKey < bounds.start || dateKey > bounds.end) return;
    const date = parseLocalDateKey(dateKey);
    const override = findSpecialDateOverride(dateKey, closures);
    if (!date || !override) return;
    publishedCourts.forEach((court) => {
      for (let hour = 0; hour < 24; hour += 1) {
        if (isCourtSlotWithinSchedule(court, date, hour) && isSpecialDateSlotClosed(override, hour)) {
          totalSlots -= 1;
        }
      }
    });
  });

  const reservedSlots = new Set<string>();
  bookings.forEach((booking) => {
    if (booking.status === 'Cancelled') return;
    const date = parseBookingDate(booking.date);
    if (Number.isNaN(date.getTime())) return;
    const dateKey = formatLocalDateKey(date);
    if (dateKey < bounds.start || dateKey > bounds.end) return;
    const court = publishedCourts.find((item) => item.name === booking.court);
    if (!court) return;
    const [startText, endText] = booking.time.split(/\s+[–-]\s+/);
    if (!startText || !endText) return;
    const start = parseBookingTime(startText);
    let end = parseBookingTime(endText);
    if (start === null || end === null) return;
    if (end <= start) end += 24 * 60;
    const override = findSpecialDateOverride(dateKey, closures);
    for (let hour = 0; hour < 24; hour += 1) {
      if (isCourtSlotWithinSchedule(court, date, hour)
        && !isSpecialDateSlotClosed(override, hour)
        && start < (hour + 1) * 60
        && end > hour * 60) {
        reservedSlots.add(`${dateKey}:${court.name}:${hour}`);
      }
    }
  });

  return {
    percentage: totalSlots > 0 ? Math.round((reservedSlots.size / totalSlots) * 100) : 0,
    reservedSlots: reservedSlots.size,
    totalSlots: Math.max(0, totalSlots),
  };
};

function CourtsView({ bookings, refunds }: { bookings: Booking[]; refunds: Record<string, BookingRefund> }) {
  const [courts, setCourts] = useState<CourtSettings[]>(() => {
    const stored = localStorage.getItem('match-point-courts');
    if (stored) {
      const parsed = JSON.parse(stored) as CourtSettings[];
      if (!parsed.length) return [DEFAULT_COURT_SETTINGS];
      return parsed.map((court) => ({
        ...court,
        image: court.image || (court.name === 'Court' ? '/court-1.jpg' : ''),
        regularDayRate: court.regularDayRate ?? LOYALTY_REGULAR_RATE,
        regularNightRate: court.regularNightRate ?? LOYALTY_REGULAR_RATE,
      }));
    }
    return [DEFAULT_COURT_SETTINGS];
  });
  const [editing, setEditing] = useState(false);
  const [editingCourtName, setEditingCourtName] = useState<string | null>(null);
  const [name, setName] = useState(courts[0].name);
  const [description, setDescription] = useState(courts[0].description);
  const [courtImage, setCourtImage] = useState(courts[0].image || '');
  const [surface, setSurface] = useState('Concrete');
  const [environment, setEnvironment] = useState('Indoor');
  const [published, setPublished] = useState(courts[0].published);
  const [hourlyRate, setHourlyRate] = useState(courts[0].hourlyRate);
  const [regularDayRate, setRegularDayRate] = useState(String(courts[0].regularDayRate));
  const [regularNightRate, setRegularNightRate] = useState(String(courts[0].regularNightRate));
  const [advanceLimit, setAdvanceLimit] = useState(courts[0].advanceLimit);
  const [scheduleStart, setScheduleStart] = useState('06:00');
  const [scheduleEnd, setScheduleEnd] = useState('24:00');
  const [selectedDay, setSelectedDay] = useState('Monday');
  const [daySchedules, setDaySchedules] = useState<Record<string, { start: string; end: string }>>({
    Monday: { start: '06:00', end: '23:59' },
    Tuesday: { start: '06:00', end: '23:59' },
    Wednesday: { start: '06:00', end: '23:59' },
    Thursday: { start: '06:00', end: '23:59' },
    Friday: { start: '06:00', end: '23:59' },
    Saturday: { start: '06:00', end: '23:59' },
    Sunday: { start: '06:00', end: '23:59' },
  });
  const [copyScheduleTarget, setCopyScheduleTarget] = useState('All days');
  const [closures, setClosures] = useState<SpecialDateOverride[]>([]);
  const [selectedClosureDate, setSelectedClosureDate] = useState(() => formatLocalDateKey(new Date()));
  const [calendarMonth, setCalendarMonth] = useState(() => new Date().getMonth());
  const [calendarYear, setCalendarYear] = useState(() => new Date().getFullYear());
  const [saveMessage, setSaveMessage] = useState('');
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setSaveMessage('The shared Supabase database is not configured.');
      return undefined;
    }

    let active = true;
    const refresh = async () => {
      try {
        const [storedCourts, storedClosures] = await Promise.all([
          loadAdminCourts<CourtSettings>(client),
          loadAdminSpecialDates(client),
        ]);
        if (!active) return;
        const loadedCourts = storedCourts.length ? storedCourts : [DEFAULT_COURT_SETTINGS];
        setCourts(loadedCourts);
        setClosures(storedClosures);
        localStorage.setItem('match-point-courts', JSON.stringify(loadedCourts));
        localStorage.setItem('match-point-closures', JSON.stringify(storedClosures));
      } catch (error) {
        console.error('Unable to load shared court configuration.', error);
        if (active) setSaveMessage(error instanceof Error ? error.message : 'Court settings could not be loaded.');
      }
    };

    void refresh();
    return () => { active = false; };
  }, []);

  const { activeTodayBookings, todayRevenue, occupancy, publishedCourtCount } = useMemo(() => {
    const todayKey = formatLocalDateKey(now);
    const todayBookings = bookings.filter((booking) => {
      const date = parseBookingDate(booking.date);
      return !Number.isNaN(date.getTime()) && formatLocalDateKey(date) === todayKey;
    });
    const activeBookings = todayBookings.filter((booking) => booking.status !== 'Cancelled');
    const revenue = getRevenueTotals(todayBookings, refunds).net;
    const publishedCourts = courts.filter((court) => court.published);
    const specialDate = findSpecialDateOverride(todayKey, closures);
    const openSlots = new Set<string>();
    const bookedSlots = new Set<string>();

    publishedCourts.forEach((court) => {
      for (let hour = 0; hour < 24; hour += 1) {
        if (isCourtSlotWithinSchedule(court, now, hour) && !isSpecialDateSlotClosed(specialDate, hour)) {
          openSlots.add(`${court.name}:${hour}`);
        }
      }
    });

    activeBookings.forEach((booking) => {
      const court = publishedCourts.find((item) => item.name === booking.court);
      if (!court) return;
      const [startText, endText] = booking.time.split(/\s+[–-]\s+/);
      if (!startText || !endText) return;
      const start = parseBookingTime(startText);
      let end = parseBookingTime(endText);
      if (start === null || end === null) return;
      if (end <= start) end += 24 * 60;

      for (let hour = 0; hour < 24; hour += 1) {
        const slot = `${court.name}:${hour}`;
        if (openSlots.has(slot) && start < (hour + 1) * 60 && end > hour * 60) {
          bookedSlots.add(slot);
        }
      }
    });

    return {
      activeTodayBookings: activeBookings,
      todayRevenue: revenue,
      occupancy: openSlots.size ? Math.round((bookedSlots.size / openSlots.size) * 100) : 0,
      publishedCourtCount: publishedCourts.length,
    };
   }, [bookings, courts, closures, now, refunds]); 
  const saveCourt = async () => {
    const court = {
      name,
      description,
      image: courtImage,
      surface,
      environment,
      published,
      hourlyRate,
      regularDayRate: Math.max(0, Number(regularDayRate) || 0),
      regularNightRate: Math.max(0, Number(regularNightRate) || 0),
      advanceLimit,
      scheduleStart,
      scheduleEnd,
      daySchedules,
    };
    const updated = editingCourtName
      ? courts.map((item) => item.name === editingCourtName ? court : item)
      : [...courts, court];
    try {
      if (!supabase) throw new Error('The shared Supabase database is not configured.');
      await saveAdminCourts(supabase, updated);
      await saveAdminSpecialDates(supabase, closures);
      setCourts(updated);
      localStorage.setItem('match-point-courts', JSON.stringify(updated));
      localStorage.setItem('match-point-closures', JSON.stringify(closures));
      window.dispatchEvent(new Event('match-point-court-rates-updated'));
      window.dispatchEvent(new Event(SPECIAL_DATES_UPDATED_EVENT));
      setEditingCourtName(court.name);
      setSaveMessage('Changes saved');
    } catch (error) {
      console.error('Unable to save shared court configuration.', error);
      setSaveMessage(error instanceof Error ? error.message : 'Court settings could not be saved.');
    }
    window.setTimeout(() => setSaveMessage(''), 1800);
  };

  const addClosure = () => {
    setClosures((current) => [...current, { id: Date.now(), date: selectedClosureDate, label: 'Closed all day', closedAllDay: true, start: '12:00 PM', end: '2:00 PM' }]);
  };
  const removeClosure = (id: number) => setClosures((current) => current.filter((item) => item.id !== id));
  const selectScheduleDay = (day: string) => {
    setSelectedDay(day);
    const schedule = daySchedules[day];
    if (schedule) {
      setScheduleStart(schedule.start);
      setScheduleEnd(schedule.end);
    }
  };
  const updateSelectedDaySchedule = (field: 'start' | 'end', value: string) => {
    setDaySchedules((current) => ({
      ...current,
      [selectedDay]: { ...current[selectedDay], [field]: value },
    }));
    if (field === 'start') setScheduleStart(value);
    else setScheduleEnd(value);
  };
  const copySchedule = () => {
    const source = daySchedules[selectedDay];
    setDaySchedules((current) => {
      const updated = { ...current };
      const targets = copyScheduleTarget === 'All days'
        ? ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday']
        : copyScheduleTarget === 'Weekdays'
          ? ['Monday','Tuesday','Wednesday','Thursday','Friday']
          : copyScheduleTarget === 'Weekends'
            ? ['Saturday','Sunday']
            : [copyScheduleTarget];
      targets.forEach((day) => { updated[day] = { ...source }; });
      return updated;
    });
  };
  const updateCourtImage = (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/') || file.size > 3 * 1024 * 1024) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setCourtImage(reader.result);
    };
    reader.readAsDataURL(file);
  };
  const beginAddCourt = () => {
    setEditingCourtName(null);
    setName(`Court ${courts.length + 1}`);
    setDescription('Premium Pickleball Court · Play above the ordinary.');
    setCourtImage('');
    setSurface('Concrete');
    setEnvironment('Indoor');
    setPublished(true);
    setHourlyRate(550);
    setRegularDayRate(String(LOYALTY_REGULAR_RATE));
    setRegularNightRate(String(LOYALTY_REGULAR_RATE));
    setAdvanceLimit(0);
    setScheduleStart('06:00');
    setScheduleEnd('24:00');
    setEditing(true);
  };
  const beginEditCourt = (court: CourtSettings) => {
    setEditingCourtName(court.name);
    setName(court.name);
    setDescription(court.description);
    setCourtImage(court.image || (court.name === 'Court' ? '/court-1.jpg' : ''));
    setSurface('Concrete');
    setEnvironment('Indoor');
    setPublished(court.published);
    setHourlyRate(court.hourlyRate);
    setRegularDayRate(String(court.regularDayRate));
    setRegularNightRate(String(court.regularNightRate));
    setAdvanceLimit(court.advanceLimit);
    setScheduleStart(court.scheduleStart || '06:00');
    setScheduleEnd(court.scheduleEnd || '24:00');
    setDaySchedules(court.daySchedules || {
      Monday: { start: court.scheduleStart || '06:00', end: court.scheduleEnd === '24:00' ? '23:59' : (court.scheduleEnd || '23:59') },
      Tuesday: { start: court.scheduleStart || '06:00', end: court.scheduleEnd === '24:00' ? '23:59' : (court.scheduleEnd || '23:59') },
      Wednesday: { start: court.scheduleStart || '06:00', end: court.scheduleEnd === '24:00' ? '23:59' : (court.scheduleEnd || '23:59') },
      Thursday: { start: court.scheduleStart || '06:00', end: court.scheduleEnd === '24:00' ? '23:59' : (court.scheduleEnd || '23:59') },
      Friday: { start: court.scheduleStart || '06:00', end: court.scheduleEnd === '24:00' ? '23:59' : (court.scheduleEnd || '23:59') },
      Saturday: { start: court.scheduleStart || '06:00', end: court.scheduleEnd === '24:00' ? '23:59' : (court.scheduleEnd || '23:59') },
      Sunday: { start: court.scheduleStart || '06:00', end: court.scheduleEnd === '24:00' ? '23:59' : (court.scheduleEnd || '23:59') },
    });
    setEditing(true);
  };

  const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const firstDay = new Date(calendarYear, calendarMonth, 1).getDay();
  const daysInMonth = new Date(calendarYear, calendarMonth + 1, 0).getDate();
  const calendarCells = [...Array(firstDay).fill(null), ...Array.from({ length: daysInMonth }, (_, index) => index + 1)];

  if (!editing) return <div className="courts-page">
    <div className="courts-heading"><div><h1>Courts</h1><p>Manage your courts, pricing, schedules and bookings.</p></div><button onClick={beginAddCourt}>＋ New court</button></div>
    <div className="court-stats"><div><span>≡</span><small>Total Courts</small><strong>{courts.length}</strong><em>{publishedCourtCount} Active</em></div><div><span>▣</span><small>Bookings Today</small><strong>{activeTodayBookings.length}</strong><em>Pending + confirmed</em></div><div><span>₱</span><small>Revenue Today</small><strong>{formatCurrency(todayRevenue)}</strong><em>Confirmed bookings</em></div><div><span>↗</span><small>Occupancy Today</small><strong>{occupancy}%</strong><em>Reserved open slots</em></div></div>
    <p className="court-drag-note">⋮⋮ Drag the handle to reorder — this is the order players see when booking.</p>
    <div className="court-card-grid">{courts.map((court, index) => <article className="court-card" key={court.name}>
      <div className="court-card-photo">{court.image ? <img src={court.image} alt={`${court.name} court photo`} /> : null}<span className="court-index">{index + 1}</span><span className="court-active">{court.published ? '● Active' : '○ Hidden'}</span></div>
      <div className="court-card-body"><h3>{court.name}</h3><div className="court-tags"><span>{court.environment}</span><span>{court.surface}</span></div><p>{court.description}</p><div className="court-rate-summary"><strong>6 AM–5 PM</strong><span>₱{court.regularDayRate}/hr · Loyalty members save up to ₱{LOYALTY_HOURLY_DISCOUNT}/hr</span><strong>5 PM–12 MN</strong><span>₱{court.regularNightRate}/hr · Loyalty members save up to ₱{LOYALTY_HOURLY_DISCOUNT}/hr</span></div><button onClick={() => beginEditCourt(court)}><Pencil size={13} /> Edit</button></div>
    </article>)}</div>
  </div>;

  return <div className="court-editor">
    <button className="court-back" onClick={() => setEditing(false)}>‹ Courts</button>
    <div className="court-editor-heading"><div><h1>{name}</h1><span>✓ {published ? 'Active' : 'Inactive'}</span><p>Court</p></div><label className="published-toggle"><span><strong>Published</strong><small>Visible &amp; bookable</small></span><button className={`switch ${published ? 'on' : ''}`} onClick={() => setPublished((current) => !current)}><i /></button></label></div>
    <div className="court-editor-layout">
      <aside className="court-player-preview"><small>PLAYER PREVIEW</small><div className="court-preview-photo">{courtImage ? <img src={courtImage} alt={`${name} court photo`} /> : null}</div><div className="court-tags"><span>{environment}</span><span>{surface}</span></div><p>{description}</p></aside>
      <main className="court-editor-content">
        <section className="court-editor-card"><div className="court-editor-card-title"><span>01</span><div><h3>Identity</h3><p>Name the court and describe it for players.</p></div></div><label>Court name<input value={name} onChange={(event) => setName(event.target.value)} /></label><label>Description<textarea value={description} maxLength={500} onChange={(event) => setDescription(event.target.value)} /><small>{description.length} / 500</small></label></section>
        <section className="court-editor-card"><div className="court-editor-card-title"><span>02</span><div><h3>Surface &amp; environment</h3><p>Choose the court surface and playing environment.</p></div></div><div className="court-editor-grid"><label>Surface type<select value={surface} onChange={(event) => setSurface(event.target.value)}>{['Concrete','Silica Sand','Acrylic','Wood'].map((item) => <option key={item}>{item}</option>)}</select></label><label>Environment<select value={environment} onChange={(event) => setEnvironment(event.target.value)}>{['Indoor','Outdoor','Covered'].map((item) => <option key={item}>{item}</option>)}</select></label></div><label className="court-photo-upload"><Pencil size={15} /><span>{courtImage ? 'Replace court photo' : 'Add court photo'}</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => updateCourtImage(event.target.files?.[0])} /></label></section>
        <section className="court-editor-card"><div className="court-editor-card-title"><span>03</span><div><h3>Availability</h3><p>Set open hours, hourly rates, and how far ahead players can book.</p></div></div><div className="advance-row"><button onClick={() => setAdvanceLimit(Math.max(0, advanceLimit - 1))}>−</button><strong>{advanceLimit}</strong><button onClick={() => setAdvanceLimit(advanceLimit + 1)}>＋</button><span>days ahead</span></div>
          <div className="day-copy"><span>Applies to selected day</span><label>Copy schedule<select value={copyScheduleTarget} onChange={(event) => setCopyScheduleTarget(event.target.value)}>{['All days','Weekdays','Weekends','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].map((item) => <option key={item}>{item}</option>)}</select><button type="button" onClick={copySchedule}>Copy</button></label></div>
          <div className="week-tabs">{['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].map((day) => <button key={day} className={selectedDay === day ? 'active' : ''} onClick={() => selectScheduleDay(day)}>{day.slice(0,3)}</button>)}</div>
          <div className="schedule-row"><strong>{selectedDay}</strong><label>Start<input type="time" value={scheduleStart} onChange={(event) => updateSelectedDaySchedule('start', event.target.value)} /></label><span>to</span><label>End<input type="time" value={scheduleEnd === '24:00' ? '23:59' : scheduleEnd} onChange={(event) => updateSelectedDaySchedule('end', event.target.value)} /></label></div>
          <p className="settings-help">Active loyalty members save up to ₱{LOYALTY_HOURLY_DISCOUNT} per booked hour.</p>
          <div className="booking-rate-grid">
            <div><strong>6 AM – 5 PM</strong><label>Regular ₱/hour<input type="number" min="0" value={regularDayRate} onChange={(event) => setRegularDayRate(event.target.value)} /></label></div>
            <div><strong>5 PM – 12 MN</strong><label>Regular ₱/hour<input type="number" min="0" value={regularNightRate} onChange={(event) => setRegularNightRate(event.target.value)} /></label></div>
          </div>
        </section>
        <section className="court-editor-card"><div className="court-editor-card-title"><span>04</span><div><h3>Special dates</h3><p>Close dates or set custom hours that override the weekly schedule.</p></div></div><div className="special-layout"><div className="court-calendar"><div className="court-calendar-heading"><button onClick={() => calendarMonth === 0 ? (setCalendarMonth(11), setCalendarYear((year) => year - 1)) : setCalendarMonth((month) => month - 1)}>‹</button><strong>{monthNames[calendarMonth]} {calendarYear}</strong><button onClick={() => calendarMonth === 11 ? (setCalendarMonth(0), setCalendarYear((year) => year + 1)) : setCalendarMonth((month) => month + 1)}>›</button></div><div className="court-calendar-grid"><span>Su</span><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span>{calendarCells.map((day, index) => day ? <button key={`${day}-${index}`} className={selectedClosureDate === `${calendarYear}-${String(calendarMonth + 1).padStart(2,'0')}-${String(day).padStart(2,'0')}` ? 'selected' : ''} onClick={() => setSelectedClosureDate(`${calendarYear}-${String(calendarMonth + 1).padStart(2,'0')}-${String(day).padStart(2,'0')}`)}>{day}</button> : <i key={`blank-${index}`} />)}</div></div><div className="closure-list">{closures.map((closure) => <div className="closure-card" key={closure.id}><span><i />{closure.date}</span><strong>{closure.closedAllDay ? 'Closed all day' : `${closure.start} – ${closure.end}`}</strong><button onClick={() => removeClosure(closure.id)}><X size={13} /></button></div>)}<button className="add-closure" onClick={addClosure}>＋ Add override</button></div></div></section>
      </main>
      <div className="court-editor-footer"><button onClick={() => setEditing(false)}>Cancel</button><button onClick={saveCourt}>Save Changes ✓</button></div>
    </div>
    {saveMessage && <div className="toast" role="status" aria-live="polite"><Check size={17} /><span>{saveMessage}</span></div>}
  </div>;
}

function CourtModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState(() => {
    try {
      const courts = JSON.parse(localStorage.getItem('match-point-courts') || '[]') as CourtSettings[];
      return getDefaultCourtName(courts.length);
    } catch {
      return 'Court';
    }
  });
  const [regularDayRate, setRegularDayRate] = useState(String(LOYALTY_REGULAR_RATE));
  const [regularNightRate, setRegularNightRate] = useState(String(LOYALTY_REGULAR_RATE));
  const [courtImage, setCourtImage] = useState('');
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const updateCourtImage = (file?: File) => {
    if (!file || !file.type.startsWith('image/') || file.size > 3 * 1024 * 1024) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setCourtImage(reader.result);
    };
    reader.readAsDataURL(file);
  };
  const addCourt = async () => {
    try {
      if (!supabase) throw new Error('The shared Supabase database is not configured.');
      const courts = await loadAdminCourts<CourtSettings>(supabase);
      const court: CourtSettings = {
        name: name.trim() || getDefaultCourtName(courts.length),
        description: 'Premium Pickleball Court · Play above the ordinary.',
        image: courtImage,
        surface: 'Silica Sand',
        environment: 'Indoor',
        published: true,
        hourlyRate: 550,
        regularDayRate: Number(regularDayRate),
        regularNightRate: Number(regularNightRate),
        advanceLimit: 0,
      };
      if (courts.some((item) => item.name.trim().toLowerCase() === court.name.trim().toLowerCase())) {
        throw new Error('A court with this name already exists.');
      }
      const updated = [...courts, court];
      await saveAdminCourts(supabase, updated);
      localStorage.setItem('match-point-courts', JSON.stringify(updated));
      window.dispatchEvent(new Event('match-point-court-rates-updated'));
      setSaved(true);
      setSaveError('');
    } catch (error) {
      console.error('Unable to add a shared court.', error);
      setSaveError(error instanceof Error ? error.message : 'The court could not be added.');
    }
  };
  return <div className="modal-backdrop"><div className="action-modal"><button className="modal-close" onClick={onClose}><X size={17} /></button><h2>{saved ? 'Court added' : 'Add court'}</h2><p>Set regular hourly rates. Active loyalty members save up to ₱{LOYALTY_HOURLY_DISCOUNT} per booked hour.</p><label className="action-field">Court name<input value={name} onChange={(event) => setName(event.target.value)} /></label><label className="court-photo-upload"><Pencil size={15} /><span>{courtImage ? 'Replace court photo' : 'Add court photo'}</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => updateCourtImage(event.target.files?.[0])} /></label>{courtImage && <img className="court-photo-modal-preview" src={courtImage} alt="New court preview" />}<div className="range-fields"><label className="action-field">Regular · 6 AM–5 PM<input type="number" min="0" value={regularDayRate} onChange={(event) => setRegularDayRate(event.target.value)} /></label><label className="action-field">Regular · 5 PM–12 MN<input type="number" min="0" value={regularNightRate} onChange={(event) => setRegularNightRate(event.target.value)} /></label></div>{saveError && <p className="checkout-error" role="alert">{saveError}</p>}<div className="confirm-actions"><button className="keep-button" onClick={onClose}>Close</button><button className="confirm-button" disabled={saved} onClick={() => { void addCourt(); }}>{saved ? 'Added' : 'Add court'}</button></div></div></div>;
}

function CustomRangeModal({ initialRange, onClose, onApply }: { initialRange: CustomDateRange | null; onClose: () => void; onApply: (range: CustomDateRange) => void }) {
  const today = formatLocalDateKey(new Date());
  const [start, setStart] = useState(initialRange?.start || today);
  const [end, setEnd] = useState(initialRange?.end || today);
  const validRange = Boolean(start && end && start <= end);
  return <div className="modal-backdrop"><div className="action-modal"><button className="modal-close" onClick={onClose}><X size={17} /></button><h2>Custom date range</h2><p>Select the dates to display.</p><div className="range-fields"><label className="action-field">Start date<input type="date" value={start} onChange={(event) => setStart(event.target.value)} /></label><label className="action-field">End date<input type="date" min={start} value={end} onChange={(event) => setEnd(event.target.value)} /></label></div><div className="confirm-actions"><button className="keep-button" onClick={onClose}>Cancel</button><button className="confirm-button" disabled={!validRange} onClick={() => { if (validRange) onApply({ start, end }); }}>Apply range</button></div></div></div>;
}

type LoyaltyStatus = 'New member' | 'Active' | 'Expiring soon' | 'Renewal due' | 'Renewed';

type LoyaltyMember = {
  id: string;
  registrationId: string;
  name: string;
  email: string;
  phone: string;
  initials: string;
  memberSince: Date;
  periodStart: Date;
  validUntil: Date;
  daysLeft: number;
  membershipExpired: boolean;
  renewals: number;
  totalStamps: number;
  stamps: number;
  freePlays: number;
  status: LoyaltyStatus;
};

const LOYALTY_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const parseBookingDate = (value: string) => {
  const match = value.match(/([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})/);
  return match ? new Date(`${match[1]} ${match[2]}, ${match[3]} 12:00:00`) : new Date(NaN);
};

type DateRangeBounds = { start: string; end: string };

const parseLocalDateKey = (value: string) => {
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) || formatLocalDateKey(date) !== value ? null : date;
};

const getDateRangeBounds = (
  range: DateRangeLabel,
  customRange: CustomDateRange | null,
  now: Date,
): DateRangeBounds | null | undefined => {
  if (range === 'All dates') return null;
  if (range === 'Custom range') {
    if (!customRange || customRange.start > customRange.end
      || !parseLocalDateKey(customRange.start) || !parseLocalDateKey(customRange.end)) return undefined;
    return customRange;
  }

  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  if (range === 'This week') {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  } else if (range === 'This month') {
    start.setDate(1);
  }
  const end = range === 'This week'
    ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 12)
    : range === 'This month'
      ? new Date(start.getFullYear(), start.getMonth() + 1, 0, 12)
      : start;
  return { start: formatLocalDateKey(start), end: formatLocalDateKey(end) };
};

const bookingMatchesDateRange = (
  booking: Booking,
  range: DateRangeLabel,
  customRange: CustomDateRange | null,
  now: Date,
) => {
  if (range === 'All dates') return true;
  const bounds = getDateRangeBounds(range, customRange, now);
  if (!bounds) return false;
  const bookingDate = parseBookingDate(booking.date);
  if (Number.isNaN(bookingDate.getTime())) return false;
  const bookingKey = formatLocalDateKey(bookingDate);
  return bookingKey >= bounds.start && bookingKey <= bounds.end;
};

const getBookingHours = (time: string) => {
  const [startText, endText] = time.split(/\s+[–-]\s+/);
  const start = startText ? parseBookingTime(startText) : null;
  let end = endText ? parseBookingTime(endText) : null;
  if (start === null || end === null) return 0;
  if (end <= start) end += 24 * 60;
  return (end - start) / 60;
};

// Loyalty stamps are awarded after a confirmed member booking has ended.
const buildLoyaltyMembers = (
  bookings: Booking[],
  now: number,
  registrations: CustomerLoyaltyMember[],
): LoyaltyMember[] => {
  const today = new Date(now);
  today.setHours(12, 0, 0, 0);
  const rank: Record<LoyaltyStatus, number> = { 'Renewal due': 0, 'Expiring soon': 1, 'New member': 2, 'Renewed': 3, 'Active': 4 };
  const members: LoyaltyMember[] = [];
  const registrationsByContact = new Map<string, CustomerLoyaltyMember[]>();
  registrations.filter((registration) => registration.membershipStatus === 'Active').forEach((registration) => {
    const contactKey = normalizeLoyaltyPhone(registration.phone) || registration.email.trim().toLowerCase();
    if (!contactKey) return;
    registrationsByContact.set(contactKey, [...(registrationsByContact.get(contactKey) ?? []), registration]);
  });

  registrationsByContact.forEach((registrations) => {
    const ordered = [...registrations].sort((first, second) => first.startedAt.localeCompare(second.startedAt));
    const firstRegistration = ordered[0];
    const currentRegistration = ordered[ordered.length - 1];
    const memberSince = new Date(firstRegistration.startedAt);
    const periodStart = new Date(currentRegistration.startedAt);
    const validUntil = new Date(currentRegistration.validUntil);
    if ([memberSince, periodStart, validUntil].some((date) => Number.isNaN(date.getTime()))) return;

    const phone = normalizeLoyaltyPhone(currentRegistration.phone);
    const email = currentRegistration.email.trim().toLowerCase();
    const matchesContact = (booking: Booking) => booking.customerType === 'Member'
      && Boolean(
        (phone && booking.phone && normalizeLoyaltyPhone(booking.phone) === phone)
        || (email && booking.email.trim().toLowerCase() === email),
      );
    const registrationBookings = bookings.filter(matchesContact);
    const startDay = new Date(periodStart);
    startDay.setHours(0, 0, 0, 0);
    const validDay = new Date(validUntil);
    validDay.setHours(23, 59, 59, 999);
    const membershipExpired = validUntil.getTime() < now;
    const totalStamps = membershipExpired ? 0 : registrationBookings.reduce((total, booking) => {
      if (booking.status !== 'Confirmed' || !bookingHasFinished(booking.date, booking.time, now)) return total;
      const bookingDay = parseBookingDate(booking.date);
      if (Number.isNaN(bookingDay.getTime())) return total;
      bookingDay.setHours(0, 0, 0, 0);
      if (bookingDay < startDay || bookingDay > validDay) return total;
      return total + Math.floor(getBookingHours(booking.time) / 3);
    }, 0);
    const matchedMembers = members.filter((item) =>
      (phone && item.phone && normalizeLoyaltyPhone(item.phone) === phone)
      || (email && item.email.trim().toLowerCase() === email));
    const matchingMember = matchedMembers[0];
    const retainedMembers = members.filter((item) => !matchedMembers.includes(item));
    members.splice(0, members.length, ...retainedMembers);

    const daysLeft = Math.ceil((validUntil.getTime() - today.getTime()) / DAY_MS);
    const daysSinceStart = Math.floor((today.getTime() - periodStart.getTime()) / DAY_MS);
    const renewals = ordered.length - 1;
    let status: LoyaltyStatus = 'Active';
    if (membershipExpired) status = 'Renewal due';
    else if (daysLeft <= LOYALTY_WINDOW_DAYS) status = 'Expiring soon';
    else if (daysSinceStart <= LOYALTY_WINDOW_DAYS) status = renewals > 0 ? 'Renewed' : 'New member';

    members.push({
      id: '',
      registrationId: currentRegistration.id,
      name: currentRegistration.name || matchingMember?.name || 'Loyalty member',
      email: currentRegistration.email || matchingMember?.email || '',
      phone: currentRegistration.phone,
      initials: (currentRegistration.name || matchingMember?.name || 'LM')
        .split(/\s+/).filter(Boolean).map((part) => part[0]).join('').slice(0, 2).toUpperCase(),
      memberSince,
      periodStart,
      validUntil,
      daysLeft,
      membershipExpired,
      renewals,
      totalStamps,
      stamps: totalStamps % 10,
      freePlays: Math.floor(totalStamps / 10),
      status,
    });
  });

  return members
    .sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name))
    .map((member, index) => ({ ...member, id: `LOY-${String(index + 1).padStart(3, '0')}` }));
};

const formatLoyaltyDate = (date: Date) => date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const describeDaysLeft = (daysLeft: number) =>
  daysLeft < 0 ? `expired ${Math.abs(daysLeft)} day${Math.abs(daysLeft) === 1 ? '' : 's'} ago` : daysLeft === 0 ? 'expires today' : `${daysLeft} day${daysLeft === 1 ? '' : 's'} left`;

type LoyaltyTab = 'All' | 'New' | 'Expiring soon' | 'Renewals';
type LoyaltyProgramSettingsDraft = Omit<LoyaltyProgramSettings, 'membershipFee' | 'membershipMonths'> & {
  membershipFee: string;
  membershipMonths: string;
};

type PhysicalCardClaim = CustomerLoyaltyMember & { source?: string; cardNumber?: string };
const isPhysicalCard = (member: CustomerLoyaltyMember) => (member as PhysicalCardClaim).source === 'physical_card';

function LoyaltyView({ bookings }: { bookings: Booking[] }) {
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<LoyaltyTab>('All');
  const [selectedRegistrationKey, setSelectedRegistrationKey] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const [applications, setApplications] = useState<CustomerLoyaltyMember[]>([]);
  const [verifiedPayments, setVerifiedPayments] = useState<string[]>([]);
  const [cardExpiry, setCardExpiry] = useState<Record<string, string>>({});
  const [reviewError, setReviewError] = useState('');
  const [reviewNotice, setReviewNotice] = useState('');
  const [programDraft, setProgramDraft] = useState<LoyaltyProgramSettingsDraft>(() => {
  const settings = DEFAULT_LOYALTY_PROGRAM_SETTINGS;
    return { ...settings, membershipFee: String(settings.membershipFee), membershipMonths: String(settings.membershipMonths) };
  });
  const [programSettingsError, setProgramSettingsError] = useState('');
  const [programSettingsNotice, setProgramSettingsNotice] = useState('');
  const [expiryDateDraft, setExpiryDateDraft] = useState('');
  const members = useMemo(() => buildLoyaltyMembers(bookings, now, applications), [applications, bookings, now]);
  const physicalClaims = applications.filter((application) =>
    isPhysicalCard(application) && application.membershipStatus === 'PendingReview');
  const pendingApplications = applications.filter((application) =>
    !isPhysicalCard(application) && (
      application.membershipStatus === 'PendingReview'
      || application.membershipStatus === 'ApprovedForPayment'
      || application.refundStatus === 'manual_required'));

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    const refreshApplications = async () => {
      if (!supabase) {
        setReviewError('The shared Supabase database is not configured.');
        return;
      }
      try {
        setApplications(await loadAdminLoyaltyMemberships(supabase));
        setReviewError('');
      } catch (error) {
        console.error('Unable to load shared loyalty memberships.', error);
        setReviewError(error instanceof Error ? error.message : 'Loyalty memberships could not be loaded.');
      }
    };
    const loadProgramSettings = async () => {
      if (!supabase) return;
      try {
        const settings = await loadAdminLoyaltyProgramSettings(supabase);
        setProgramDraft({
          ...settings,
          membershipFee: String(settings.membershipFee),
          membershipMonths: String(settings.membershipMonths),
        });
      } catch (error) {
        console.error('Unable to load loyalty offer settings.', error);
        setProgramSettingsError(error instanceof Error ? error.message : 'Loyalty offer settings could not be loaded.');
      }
    };
    void refreshApplications();
    void loadProgramSettings();
    const refreshTimer = window.setInterval(() => { void refreshApplications(); }, 15000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(refreshTimer);
    };
  }, []);

  const saveProgramSettings = async () => {
    setProgramSettingsError('');
    setProgramSettingsNotice('');
    const nextSettings: LoyaltyProgramSettings = {
      membershipFee: Number(programDraft.membershipFee),
      membershipMonths: Number(programDraft.membershipMonths),
      promoStartDate: programDraft.promoStartDate,
      promoEndDate: programDraft.promoEndDate,
    };
    if (!supabase) {
      setProgramSettingsError('The shared Supabase database is not configured.');
      return;
    }
    try {
      await saveAdminLoyaltyProgramSettings(supabase, nextSettings);
      setProgramDraft({
        ...nextSettings,
        membershipFee: String(nextSettings.membershipFee),
        membershipMonths: String(nextSettings.membershipMonths),
      });
      setProgramSettingsNotice('Loyalty offer settings saved. Pending payment requests keep their original amount and duration.');
    } catch (error) {
      console.error('Unable to save loyalty offer settings.', error);
      setProgramSettingsError(error instanceof Error ? error.message : 'Loyalty offer settings could not be saved.');
    }
  };

  const reviewApplication = async (application: CustomerLoyaltyMember, approve: boolean, amountVerified = false) => {
    setReviewError('');
    setReviewNotice('');
    if (!supabase) {
      setReviewError('The shared Supabase database is not configured.');
      return;
    }
    try {
      const currentApplications = await loadAdminLoyaltyMemberships(supabase);
      const target = currentApplications.find((item) => item.id === application.id);
      if (!target || !['PendingReview', 'ApprovedForPayment'].includes(target.membershipStatus || '')) {
        throw new Error('This membership request is no longer awaiting payment review.');
      }
      if (target.paymentAttemptId) {
        if (target.paymentStatus === 'CheckoutPending') {
          throw new Error('The customer has started checkout. Wait for the payment result before changing this request.');
        }
        if (target.paymentStatus === 'PaymentSubmitted') {
          if (approve) {
            if (!amountVerified) throw new Error('Confirm that the transfer arrived in the venue account before activating this membership.');
            await confirmCustomerManualPayment(supabase, 'loyalty_membership', target.paymentAttemptId);
          } else {
            await rejectCustomerManualPaymentProof(supabase, 'loyalty_membership', target.paymentAttemptId);
          }
          setApplications(await loadAdminLoyaltyMemberships(supabase));
          setReviewNotice(approve
            ? `${target.name}'s payment was verified and the membership is active.`
            : `${target.name}'s proof was returned for correction. The customer has 24 hours to resubmit.`);
          return;
        }
        await reviewCustomerProductRequest(supabase, 'loyalty_membership', target.paymentAttemptId, approve);
        setApplications(await loadAdminLoyaltyMemberships(supabase));
        setVerifiedPayments((current) => current.filter((id) => id !== target.id));
        setReviewNotice(approve
          ? `${target.name}'s request was approved. The customer can now pay using the venue's payment instructions and upload proof within 24 hours.`
          : target.paymentProofRejectedReason
            ? `${target.name}'s request was rejected. Because proof was previously submitted, verify whether a direct transfer arrived and arrange any refund manually.`
            : `${target.name}'s request was rejected before payment; no refund is needed.`);
        return;
      }
      const paymentVerified = target.paymentStatus === 'Paid';
      if (approve && !paymentVerified && !amountVerified) {
        throw new Error('Confirm that the exact expected amount was received before approving this legacy manual payment.');
      }
      if (!approve && paymentVerified && /paymongo/i.test(target.paymentMethod || '')) {
        const refund = await requestCustomerProductRefund(supabase, 'loyalty_membership', target.id);
        const updatedApplications = await loadAdminLoyaltyMemberships(supabase);
        setApplications(updatedApplications);
        setVerifiedPayments((current) => current.filter((id) => id !== target.id));
        setReviewNotice(refund.message || `Refund status: ${refund.refundStatus}.`);
        return;
      }
      const reviewedAt = new Date();
      const reviewed = approve
        ? {
          ...target,
          membershipStatus: 'Active' as const,
          startedAt: reviewedAt.toISOString(),
          validUntil: addLoyaltyMembershipMonths(
            reviewedAt,
            target.membershipDurationMonths ?? LOYALTY_MEMBERSHIP_MONTHS,
          ).toISOString(),
          paymentApprovedAt: reviewedAt.toISOString(),
        }
        : { ...target, membershipStatus: 'Rejected' as const, refundStatus: 'manual_required' };
      const saved = await updateAdminLoyaltyMembership(supabase, reviewed);
      const updatedApplications = applications.map((item) => item.id === target.id
        ? { ...saved, proofImage: target.proofImage }
        : item);
      setApplications(updatedApplications);
      setVerifiedPayments((current) => current.filter((id) => id !== target.id));
      setReviewNotice(approve
        ? `${target.name}'s membership is active for ${target.membershipDurationMonths ?? LOYALTY_MEMBERSHIP_MONTHS} months.`
        : `${target.name}'s request was rejected. Arrange any manual refund through the original payment account.`);
    } catch (error) {
      console.error('Unable to review the loyalty membership payment.', error);
      setReviewError(error instanceof Error ? error.message : 'The membership request could not be updated.');
    }
  };
    const reviewPhysicalCard = async (claim: CustomerLoyaltyMember, approve: boolean) => {
    setReviewError('');
    setReviewNotice('');
    if (!supabase) {
      setReviewError('The shared Supabase database is not configured.');
      return;
    }
    try {
      const current = await loadAdminLoyaltyMemberships(supabase);
      const target = current.find((item) => item.id === claim.id);
      if (!target || target.membershipStatus !== 'PendingReview') {
        throw new Error('This card claim was already reviewed.');
      }
      if (approve) {
        const now = new Date();
        const fallback = formatLocalDateKey(addLoyaltyMembershipMonths(now, LOYALTY_MEMBERSHIP_MONTHS));
        const expiry = new Date(`${cardExpiry[claim.id] || fallback}T23:59:59.999`);
        if (Number.isNaN(expiry.getTime()) || expiry.getTime() <= now.getTime()) {
          throw new Error('Choose a valid-until date in the future.');
        }
        await updateAdminLoyaltyMembership(supabase, {
          ...target,
          membershipStatus: 'Active' as const,
          startedAt: now.toISOString(),
          validUntil: expiry.toISOString(),
          paymentApprovedAt: now.toISOString(),
        });
        setReviewNotice(`${target.name}'s card was verified. The ₱50 per hour discount is now active.`);
      } else {
        await updateAdminLoyaltyMembership(supabase, { ...target, membershipStatus: 'Rejected' as const });
        setReviewNotice(`${target.name}'s card claim was rejected.`);
      }
      setApplications(await loadAdminLoyaltyMemberships(supabase));
      setVerifiedPayments((list) => list.filter((id) => id !== claim.id));
    } catch (error) {
      console.error('Unable to review the physical loyalty card.', error);
      setReviewError(error instanceof Error ? error.message : 'The card claim could not be updated.');
    }
  };
  const updateMemberExpiry = async (registrationId: string) => {
    setReviewError('');
    setReviewNotice('');
    const expiry = new Date(`${expiryDateDraft}T23:59:59.999`);
    if (!expiryDateDraft || Number.isNaN(expiry.getTime())) {
      setReviewError('Choose a valid membership expiry date.');
      return;
    }
    if (!supabase) {
      setReviewError('The shared Supabase database is not configured.');
      return;
    }
    try {
      const currentApplications = await loadAdminLoyaltyMemberships(supabase);
      const target = currentApplications.find((item) => item.id === registrationId && item.membershipStatus === 'Active');
      if (!target) throw new Error('This membership is no longer active.');
      const updatedMember = { ...target, validUntil: expiry.toISOString() };
      const saved = await updateAdminLoyaltyMembership(supabase, updatedMember);
      const updatedApplications = applications.map((item) => item.id === registrationId
        ? { ...saved, proofImage: target.proofImage }
        : item);
      setApplications(updatedApplications);
      setReviewNotice(`${target.name}'s membership expiry was updated.`);
    } catch (error) {
      console.error('Unable to update the loyalty membership expiry.', error);
      setReviewError(error instanceof Error ? error.message : 'The membership expiry could not be updated.');
    }
  };

  const inTab = (member: LoyaltyMember, item: LoyaltyTab) =>
    item === 'All' ||
    (item === 'New' && member.status === 'New member') ||
    (item === 'Expiring soon' && member.status === 'Expiring soon') ||
    (item === 'Renewals' && (member.status === 'Renewal due' || member.status === 'Renewed'));
  const count = (item: LoyaltyTab) => members.filter((member) => inTab(member, item)).length;

  const filtered = members.filter((member) =>
    inTab(member, tab) && `${member.name} ${member.email} ${member.id}`.toLowerCase().includes(search.toLowerCase()),
  );
  const selected = members.find((member) => member.registrationId === selectedRegistrationKey) ?? filtered[0] ?? null;
  const selectedRegistrationId = selected?.registrationId;
  const selectedExpiryDate = selected ? formatLocalDateKey(selected.validUntil) : '';
  useEffect(() => {
    setExpiryDateDraft(selectedExpiryDate);
  }, [selectedRegistrationId, selectedExpiryDate]);
  const slug = (status: LoyaltyStatus) => status.toLowerCase().replace(/\s+/g, '-');

  return <div className="loyalty-page">
    <div className="loyalty-heading"><div><div className="eyebrow">MATCH POINT · MEMBERSHIP</div><h1>Loyalty Card</h1><p>Review membership requests before payment, then track active cards, stamps, and expiry dates.</p></div></div>
    <div className="loyalty-summary">
      <div><small>TOTAL MEMBERS</small><strong>{members.length}</strong></div>
      <div><small>NEW MEMBERS</small><strong>{count('New')}</strong></div>
      <div><small>EXPIRING SOON</small><strong>{count('Expiring soon')}</strong></div>
      <div><small>RENEWALS</small><strong>{count('Renewals')}</strong></div>
    </div>
    <section className="loyalty-payment-review loyalty-program-settings">
      <div className="loyalty-payment-review-heading"><div><h2>Membership offer settings</h2><p>Changes apply to new applications. Existing pending payments keep the amount and duration shown when submitted.</p></div></div>
      <div className="loyalty-program-fields">
        <label>Membership amount (₱)<input type="number" min="0.01" step="0.01" value={programDraft.membershipFee} onChange={(event) => setProgramDraft((current) => ({ ...current, membershipFee: event.target.value }))} /></label>
        <label>Validity (months)<input type="number" min="1" max="36" step="1" value={programDraft.membershipMonths} onChange={(event) => setProgramDraft((current) => ({ ...current, membershipMonths: event.target.value }))} /></label>
        <label>Promo starts<input type="date" value={programDraft.promoStartDate} onChange={(event) => setProgramDraft((current) => ({ ...current, promoStartDate: event.target.value }))} /></label>
        <label>Promo ends<input type="date" value={programDraft.promoEndDate} onChange={(event) => setProgramDraft((current) => ({ ...current, promoEndDate: event.target.value }))} /></label>
        <button type="button" onClick={saveProgramSettings}>Save offer settings</button>
      </div>
      {programSettingsError && <p className="loyalty-review-message error" role="alert">{programSettingsError}</p>}
      {programSettingsNotice && <p className="loyalty-review-message" role="status">{programSettingsNotice}</p>}
      <small className="loyalty-review-warning">Customers pay directly using the venue&apos;s payment details after approval. Verify received funds before confirming.</small>
    </section>
        {physicalClaims.length > 0 && <section className="loyalty-payment-review">
      <div className="loyalty-payment-review-heading"><div><h2>Physical loyalty card claims</h2><p>Customers who already own a physical card sent a photo. Check the photo, set how long the card is valid, then verify it to start their ₱50 per hour discount.</p></div><b>{physicalClaims.length} items</b></div>
      {physicalClaims.map((claim) => {
        const card = claim as PhysicalCardClaim;
        const defaultExpiry = formatLocalDateKey(addLoyaltyMembershipMonths(new Date(), LOYALTY_MEMBERSHIP_MONTHS));
        return <article className="loyalty-payment-application" key={claim.id}>
          <div className="loyalty-payment-applicant">
            <strong>{claim.name}</strong>
            <span>{claim.email || claim.phone}</span>
            <small>Phone: {claim.phone}</small>
            <b>{card.cardNumber ? `Card number: ${card.cardNumber}` : 'No card number given'}</b>
            <small>Sent {claim.paymentSubmittedAt ? formatLoyaltyDate(new Date(claim.paymentSubmittedAt)) : 'date unavailable'}</small>
          </div>
          {claim.proofImage
            ? <a href={claim.proofImage} target="_blank" rel="noreferrer"><img src={claim.proofImage} alt={`Loyalty card photo from ${claim.name}`} /></a>
            : <span className="loyalty-missing-proof">Card photo could not be opened</span>}
          <div className="loyalty-payment-actions">
            <label className="loyalty-amount-verification">Valid until<input type="date" value={cardExpiry[claim.id] ?? defaultExpiry} onChange={(event) => setCardExpiry((current) => ({ ...current, [claim.id]: event.target.value }))} /></label>
            <label className="loyalty-amount-verification"><input type="checkbox" checked={verifiedPayments.includes(claim.id)} onChange={(event) => setVerifiedPayments((current) => event.target.checked ? [...current, claim.id] : current.filter((id) => id !== claim.id))} /><span>I checked that the photo shows a valid Match Point loyalty card</span></label>
            <button disabled={!verifiedPayments.includes(claim.id) || !claim.proofImage} onClick={() => { void reviewPhysicalCard(claim, true); }}>Verify card &amp; activate discount</button>
            <button onClick={() => { void reviewPhysicalCard(claim, false); }}>Reject</button>
          </div>
        </article>;
      })}
    </section>}
    {(pendingApplications.length > 0 || reviewError || reviewNotice) && <section className="loyalty-payment-review">
      <div className="loyalty-payment-review-heading"><div><h2>Membership requests &amp; payment status</h2><p>Approve requests to share the payment instructions. Customers have 24 hours to submit proof. Direct transfers that may need a manual refund stay listed for follow-up.</p></div><b>{pendingApplications.length} items</b></div>
      {reviewError && <p className="loyalty-review-message error" role="alert">{reviewError}</p>}
      {reviewNotice && <p className="loyalty-review-message" role="status">{reviewNotice}</p>}
      {pendingApplications.map((application) => <article className="loyalty-payment-application" key={application.id}>
        <div className="loyalty-payment-applicant"><strong>{application.name}</strong><span>{application.email || application.phone}</span><small>Submitted {application.paymentSubmittedAt ? formatLoyaltyDate(new Date(application.paymentSubmittedAt)) : 'date unavailable'}</small><b>Amount due: ₱{formatLoyaltyAmount(application.expectedPaymentAmount ?? LOYALTY_MEMBERSHIP_FEE)}</b><b>{application.paymentAttemptId ? `Request reference: ${application.paymentAttemptReference}` : `Payment reference: ${application.paymentReference || application.paymentAttemptReference || 'Missing'}`}</b><b>{application.paymentAttemptId
          ? application.refundStatus === 'manual_required'
            ? 'Rejected · verify direct transfer and arrange any manual refund'
            : application.paymentStatus === 'PaymentExpired'
            ? 'Previous payment window expired · reapproval needed'
            : application.paymentStatus === 'PaymentSubmitted'
              ? 'Proof submitted · verify funds in the venue account'
            : application.membershipStatus === 'ApprovedForPayment'
              ? 'Approved · awaiting customer payment proof'
              : 'No payment taken · awaiting review'
          : application.paymentStatus === 'Paid' ? 'Payment confirmed' : 'Legacy manual payment'}</b>{application.paymentMethod && <b>Method: {application.paymentMethod}</b>}{application.paymentReference && <b>Transfer reference: {application.paymentReference}</b>}{application.paymentProofRejectedReason && <small>Previous proof returned: {application.paymentProofRejectedReason}</small>}{application.refundStatus && application.refundStatus !== 'none' && <b>Refund: {application.refundStatus.replace(/_/g, ' ')}</b>}{application.refundError && <small role="alert">Refund: {application.refundError}</small>}</div>
        {application.proofImage ? <a href={application.proofImage} target="_blank" rel="noreferrer"><img src={application.proofImage} alt={`Payment proof submitted by ${application.name}`} /></a> : <span className="loyalty-missing-proof">{application.refundStatus === 'manual_required' ? 'Check for a direct transfer; arrange any refund manually' : application.paymentAttemptId ? 'No payment proof submitted' : application.paymentStatus === 'Paid' ? 'Payment confirmed' : 'Legacy manual payment'}</span>}
        {(application.membershipStatus === 'PendingReview' || application.paymentStatus === 'PaymentSubmitted' || application.paymentStatus === 'PaymentExpired') && <div className="loyalty-payment-actions">
          {application.paymentStatus === 'PaymentSubmitted' && <label className="loyalty-amount-verification"><input type="checkbox" checked={verifiedPayments.includes(application.id)} onChange={(event) => setVerifiedPayments((current) => event.target.checked ? [...current, application.id] : current.filter((id) => id !== application.id))} /><span>I verified the exact transfer in the venue account</span></label>}
          {!application.paymentAttemptId && application.paymentStatus !== 'Paid' && <label className="loyalty-amount-verification"><input type="checkbox" checked={verifiedPayments.includes(application.id)} onChange={(event) => setVerifiedPayments((current) => event.target.checked ? [...current, application.id] : current.filter((id) => id !== application.id))} /><span>I verified this legacy payment reference and exact amount</span></label>}
          <button disabled={application.paymentStatus === 'PaymentSubmitted' && !verifiedPayments.includes(application.id) || !application.paymentAttemptId && application.paymentStatus !== 'Paid' && (!application.paymentReference || !application.proofImage || !verifiedPayments.includes(application.id))} onClick={() => reviewApplication(application, true, verifiedPayments.includes(application.id))}>{application.paymentStatus === 'PaymentSubmitted' ? 'Verify payment & activate' : application.paymentStatus === 'PaymentExpired' ? 'Reapprove & resend details' : application.paymentAttemptId ? 'Approve & send payment details' : 'Approve & activate'}</button>
          <button onClick={() => reviewApplication(application, false)}>{application.paymentStatus === 'PaymentSubmitted' ? 'Return proof for correction' : application.paymentAttemptId ? application.paymentProofRejectedReason ? 'Reject & check for transfer' : 'Reject request' : application.paymentStatus === 'Paid' ? /paymongo/i.test(application.paymentMethod || '') ? 'Reject & refund' : 'Reject & arrange manual refund' : 'Reject'}</button>
        </div>}
      </article>)}
      <small className="loyalty-review-warning">Verify the transfer in the venue account. An uploaded screenshot alone does not confirm receipt.</small>
    </section>}
    <div className="loyalty-layout">
      <section className="loyalty-list">
        <label className="loyalty-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search member name or email..." /></label>
        <div className="loyalty-tabs">{(['All', 'New', 'Expiring soon', 'Renewals'] as const).map((item) => <button key={item} className={tab === item ? 'active' : ''} onClick={() => setTab(item)}>{item} <b>{count(item)}</b></button>)}</div>
        {filtered.map((member) => <button key={member.registrationId} className={`loyalty-member ${selected?.registrationId === member.registrationId ? 'selected' : ''}`} onClick={() => setSelectedRegistrationKey(member.registrationId)}><span>{member.initials}</span><div><strong>{member.name}</strong><small>{member.email || 'No email'}</small><em className={`loyalty-status ${slug(member.status)}`}>{member.status}</em></div><b>{member.stamps}/10</b></button>)}
        {filtered.length === 0 && <div className="empty-state">{members.length === 0 ? 'No paid memberships have been approved yet.' : 'No members match this filter.'}</div>}
      </section>
      <section className="loyalty-card-panel">
        {selected ? <>
          <div className={`loyalty-alert ${slug(selected.status)}`}>
            <strong>{selected.status}</strong>
            <span>{selected.status === 'Renewal due' ? `Membership ${selected.membershipExpired ? 'has expired; the loyalty discount and unused rewards are no longer active.' : `${describeDaysLeft(selected.daysLeft)}. Waiting for the customer to renew.`}`
              : selected.status === 'Expiring soon' ? `Membership expires on ${formatLoyaltyDate(selected.validUntil)} (${describeDaysLeft(selected.daysLeft)}).`
              : selected.status === 'Renewed' ? `Membership renewed on ${formatLoyaltyDate(selected.periodStart)}. New card started.`
              : selected.status === 'New member' ? `Joined on ${formatLoyaltyDate(selected.memberSince)}.`
              : `Membership is in good standing (${describeDaysLeft(selected.daysLeft)}).`}</span>
          </div>
          <table className="loyalty-member-table">
            <thead><tr><th scope="col">Membership detail</th><th scope="col">Value</th></tr></thead>
            <tbody>
              <tr><th scope="row">Customer</th><td>{selected.name}</td></tr>
              <tr><th scope="row">Stamps</th><td>{selected.stamps}/10 · {10 - selected.stamps} to go</td></tr>
              <tr><th scope="row">Free plays earned</th><td>{selected.freePlays}</td></tr>
              <tr><th scope="row">Member since</th><td>{formatLoyaltyDate(selected.memberSince)}</td></tr>
              <tr><th scope="row">Card started</th><td>{formatLoyaltyDate(selected.periodStart)}</td></tr>
              <tr><th scope="row">Valid until (auto)</th><td>{formatLoyaltyDate(selected.validUntil)}</td></tr>
              <tr><th scope="row">Times renewed</th><td>{selected.renewals}</td></tr>
            </tbody>
          </table>
          <div className="loyalty-expiry-editor">
            <label>Update this member's valid-until date<input type="date" value={expiryDateDraft} onChange={(event) => setExpiryDateDraft(event.target.value)} /></label>
            <button type="button" disabled={!selected.registrationId} onClick={() => updateMemberExpiry(selected.registrationId)}>Save expiry date</button>
          </div>
        </> : <div className="loyalty-empty"><Ticket size={38} /><h3>No member selected</h3><p>Members appear here once a customer books as a Member.</p></div>}
      </section>
    </div>
  </div>;
}

type SettingsTab = 'Venue' | 'Amenities' | 'Payments' | 'Convenience fee' | 'Booking rules' | 'Notifications';

function SettingsView() {
  const [tab, setTab] = useState<SettingsTab>('Venue');
  const [saved, setSaved] = useState(true);
  const [saveError, setSaveError] = useState('');
  const [venueName, setVenueName] = useState('Match Point');
  const [venueProfileImage, setVenueProfileImage] = useState('');
  const [venueImageName, setVenueImageName] = useState('');
  const [venueImageError, setVenueImageError] = useState('');
  const [address, setAddress] = useState('Sitio Lipgutan, Borongan City');
  const [phone, setPhone] = useState('09558156693');
  const [description, setDescription] = useState('Match Point has elite-grade pickleball courts in Sitio Lipgutan, Borongan City. Every court is built for comfort, consistent bounce, and serious play.');
  const [feePlan, setFeePlan] = useState<'per3Hours' | 'perBooking'>('per3Hours');
  const [feePayer, setFeePayer] = useState<'player' | 'venue'>('player');
  const [reservationHold, setReservationHold] = useState(5);
  const [expiredReservations, setExpiredReservations] = useState(3);
  const [bookingStart, setBookingStart] = useState('4 AM');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [customSound, setCustomSound] = useState('');
  const [amenities, setAmenities] = useState(['Parking', 'Restroom', 'Lighting', 'Covered Courts', 'Water Station', 'Seating Area', 'Locker Room', 'Showers', 'Pro Shop', 'Equipment Rental', 'Wi-Fi', 'Food & Drinks']);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([
    { id: 1, label: 'G-cash', accountName: '', accountNumber: '', note: 'Pay the exact amount, then upload proof of the completed transfer.', qrImage: DEFAULT_GCASH_QR_IMAGE },
  ]);
  const [paymentQrError, setPaymentQrError] = useState('');

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setSaveError('The shared Supabase database is not configured.');
      return undefined;
    }

    let active = true;
    const loadSettings = async () => {
      try {
        const values = await loadAdminVenueSettings(client);
        if (!active) return;
        if (typeof values.venueName === 'string') setVenueName(values.venueName.replace(/Royal Motion/gi, 'Match Point'));
        if (typeof values.venueProfileImage === 'string') setVenueProfileImage(values.venueProfileImage);
        if (typeof values.venueImageName === 'string') setVenueImageName(values.venueImageName);
        if (typeof values.address === 'string') {
          setAddress(/novaliches proper,?\s*quezon city/i.test(values.address)
            ? 'Sitio Lipgutan, Borongan City'
            : values.address);
        }
        if (typeof values.phone === 'string') setPhone(values.phone === '09763124177' ? '09558156693' : values.phone);
        if (typeof values.description === 'string') setDescription(values.description);
        if (values.feePlan === 'perBooking' || values.feePlan === 'per3Hours') setFeePlan(values.feePlan);
        if (values.feePayer === 'venue' || values.feePayer === 'player') setFeePayer(values.feePayer);
        if (typeof values.reservationHold === 'number') setReservationHold(values.reservationHold);
        if (typeof values.expiredReservations === 'number') setExpiredReservations(values.expiredReservations);
        if (typeof values.bookingStart === 'string') setBookingStart(values.bookingStart);
        if (typeof values.soundEnabled === 'boolean') setSoundEnabled(values.soundEnabled);
        if (typeof values.customSound === 'string') setCustomSound(values.customSound);
        if (Array.isArray(values.amenities) && values.amenities.every((item) => typeof item === 'string')) setAmenities(values.amenities);
        if (Array.isArray(values.paymentMethods)) setPaymentMethods(withDefaultGcashQr(values.paymentMethods as PaymentMethod[]));
        localStorage.setItem('courtflow-settings', JSON.stringify(values));
        setSaveError('');
      } catch (error) {
        console.error('Unable to load shared venue settings.', error);
        if (active) setSaveError(error instanceof Error ? error.message : 'Venue settings could not be loaded.');
      }
    };

    void loadSettings();
    return () => { active = false; };
  }, []);

  const markChanged = () => setSaved(false);
  const saveChanges = async () => {
    const values = {
      venueName, venueProfileImage, venueImageName, address, phone, description, feePlan, feePayer, reservationHold, expiredReservations, bookingStart, soundEnabled, customSound, amenities, paymentMethods,
    };
    try {
      if (!supabase) throw new Error('The shared Supabase database is not configured.');
      await saveAdminVenueSettings(supabase, values);
      localStorage.setItem('courtflow-settings', JSON.stringify(values));
      document.title = venueName;
      window.dispatchEvent(new Event('storage'));
      window.dispatchEvent(new Event('match-point-venue-settings-updated'));
      setSaved(true);
      setSaveError('');
    } catch (error) {
      console.error('Unable to save shared venue settings.', error);
      setSaveError(error instanceof Error ? error.message : 'Venue settings could not be saved.');
    }
  };
  const previewSound = () => {
    const AudioContextClass = window.AudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 880;
    gain.gain.value = 0.08;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.18);
  };
  const updateVenueProfileImage = (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setVenueImageError('Please choose an image file.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setVenueImageError('Image must be 2 MB or smaller.');
      return;
    }
    setVenueImageError('');
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      setVenueProfileImage(reader.result);
      setVenueImageName(file.name);
      markChanged();
    };
    reader.readAsDataURL(file);
  };

  const tabs: { label: SettingsTab; icon: typeof MapPin }[] = [
    { label: 'Venue', icon: MapPin },
    { label: 'Amenities', icon: Check },
    { label: 'Payments', icon: WalletCards },
    { label: 'Convenience fee', icon: WalletCards },
    { label: 'Booking rules', icon: Clock3 },
    { label: 'Notifications', icon: CircleHelp },
  ];
  const amenityOptions = ['Parking', 'Restroom', 'Lighting', 'Covered Courts', 'Water Station', 'Seating Area', 'Locker Room', 'Showers', 'Pro Shop', 'Equipment Rental', 'Wi-Fi', 'Food & Drinks'];

  const toggleAmenity = (name: string) => {
    markChanged();
    setAmenities((current) => current.includes(name) ? current.filter((item) => item !== name) : [...current, name]);
  };
  const updatePayment = (id: number, field: keyof Omit<PaymentMethod, 'id'>, value: string) => {
    markChanged();
    setPaymentMethods((current) => current.map((method) => method.id === id ? { ...method, [field]: value } : method));
  };
  const updatePaymentQr = (id: number, file?: File) => {
    setPaymentQrError('');
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setPaymentQrError('Choose a JPG, PNG, or WebP QR image.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setPaymentQrError('Payment QR images must be 2 MB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        setPaymentQrError('The selected QR image could not be read.');
        return;
      }
      updatePayment(id, 'qrImage', reader.result);
    };
    reader.onerror = () => setPaymentQrError('The selected QR image could not be read.');
    reader.readAsDataURL(file);
  };

  return <div className="settings-page">
    <div className="settings-heading"><div><div className="eyebrow">VENUE SETTINGS</div><h1>Settings</h1><p>Manage your venue, payments, notifications, and booking rules.</p></div></div>
    <div className="settings-layout">
      <aside className="settings-tabs">
        <small>ON THIS PAGE</small>
        {tabs.map(({ label, icon: Icon }) => <button key={label} className={tab === label ? 'active' : ''} onClick={() => setTab(label)}><Icon size={16} />{label}</button>)}
      </aside>
      <div className="settings-content">
        {tab === 'Venue' && <section className="settings-grid-two">
          <div className="settings-card venue-card">
            <SettingsCardTitle icon={MapPin} title="Venue profile" description="This is the information players see about your venue." />
            <div className="venue-form">
              <div className="venue-photo">
                {venueProfileImage
                  ? <img src={venueProfileImage} alt={`${venueName} profile`} />
                  : null}
                <strong>{venueName}</strong>
                <label className="edit-profile-image">
                  <Pencil size={13} />
                  <span>Edit profile</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(event) => updateVenueProfileImage(event.target.files?.[0])}
                  />
                </label>
                {venueImageName && <small className="venue-image-name">{venueImageName}</small>}
                {venueImageError && <small className="venue-image-error">{venueImageError}</small>}
              </div>
              <div className="venue-fields">
                <label>Venue name<input value={venueName} onChange={(event) => { markChanged(); setVenueName(event.target.value); }} /></label>
                <label>Address<div className="input-with-icon"><MapPin size={14} /><input value={address} onChange={(event) => { markChanged(); setAddress(event.target.value); }} /></div></label>
                <label>Phone (optional)<input value={phone} onChange={(event) => { markChanged(); setPhone(event.target.value); }} /></label>
                <label>Description (optional)<textarea value={description} onChange={(event) => { markChanged(); setDescription(event.target.value); }} /></label>
                <SettingsSaveRow saved={saved} onSave={() => { void saveChanges(); }} />
              </div>
            </div>
          </div>
        </section>}

        {tab === 'Amenities' && <section className="settings-card">
          <SettingsCardTitle icon={Check} title="Amenities" description="Select what your venue offers — this helps players choose you." />
          <div className="amenity-list">{amenityOptions.map((amenity) => <button key={amenity} className={amenities.includes(amenity) ? 'selected' : ''} onClick={() => toggleAmenity(amenity)}><Check size={14} />{amenity}</button>)}</div>
          <SettingsSaveRow saved={saved} onSave={() => { void saveChanges(); }} />
        </section>}

        {tab === 'Payments' && <section className="settings-card payment-card">
          <SettingsCardTitle icon={WalletCards} title="Payment methods" description="Customers pay at checkout using these details and upload proof." />
          {paymentMethods.map((method) => <div className="payment-method" key={method.id}>
            <div className="qr-placeholder"><span>{method.label}</span>{method.qrImage ? <img className="settings-payment-qr" src={method.qrImage} alt={`${method.label} payment QR`} /> : <div>QR CODE</div>}<label className="qr-replace-button"><Plus size={13} /> {method.qrImage ? 'Replace QR' : 'Add QR'}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => updatePaymentQr(method.id, event.target.files?.[0])} /></label></div>
            <div className="payment-fields">
              <label>Label<input value={method.label} onChange={(event) => updatePayment(method.id, 'label', event.target.value)} /></label>
              <label>Account name<input value={method.accountName} onChange={(event) => updatePayment(method.id, 'accountName', event.target.value)} /></label>
              <label>Account number / handle<input value={method.accountNumber} onChange={(event) => updatePayment(method.id, 'accountNumber', event.target.value)} /></label>
              <label>Note to customer (optional)<textarea value={method.note} onChange={(event) => updatePayment(method.id, 'note', event.target.value)} /></label>
              <div className="payment-actions"><button type="button" className="venue-save-button" onClick={() => { void saveChanges(); }}>Save</button><button className="remove-button" onClick={() => { markChanged(); setPaymentMethods((current) => current.filter((item) => item.id !== method.id)); }}><X size={14} />Remove</button></div>
            </div>
          </div>)}
          {paymentQrError && <p className="settings-payment-error">{paymentQrError}</p>}
          <button className="add-method" onClick={() => { markChanged(); setPaymentMethods((current) => [...current, { id: Date.now(), label: 'Paymaya', accountName: '', accountNumber: '', note: '' }]); }}>＋ Add payment method</button>
          <SettingsSaveRow saved={saved} onSave={() => { void saveChanges(); }} />
        </section>}

        {tab === 'Convenience fee' && <section className="settings-grid-two">
          <div className="settings-card">
            <SettingsCardTitle icon={WalletCards} title="Convenience fee" description="Choose how the platform fee is calculated, and whether players pay it or you cover it." />
            <h4>Fee plan</h4><p className="settings-help">How the convenience fee is calculated per booking.</p>
            <div className="option-grid">
              <button className={feePlan === 'per3Hours' ? 'selected' : ''} onClick={() => { markChanged(); setFeePlan('per3Hours'); }}><b>₱5 per completed 3 hours</b><span>Under 3h = no fee; 3–5h = ₱5; 6–8h = ₱10.</span>{feePlan === 'per3Hours' && <Check size={15} />}</button>
              <button className={feePlan === 'perBooking' ? 'selected' : ''} onClick={() => { markChanged(); setFeePlan('perBooking'); }}><b>₱18 per booking</b><span>One fee per booking, whatever the length.</span>{feePlan === 'perBooking' && <Check size={15} />}</button>
            </div>
            <h4>Who pays the convenience fee</h4><p className="settings-help">Your choice changes whether it is added to the player's total or billed to the player's court fee.</p>
            <div className="option-grid">
              <button className={feePayer === 'player' ? 'selected' : ''} onClick={() => { markChanged(); setFeePayer('player'); }}><b>Players pay</b><span>Players see the convenience fee at checkout.</span>{feePayer === 'player' && <Check size={15} />}</button>
              <button className={feePayer === 'venue' ? 'selected' : ''} onClick={() => { markChanged(); setFeePayer('venue'); }}><b>I’ll cover it</b><span>Players pay only your court rate.</span></button>
            </div>
            <div className="fee-example">{feePlan === 'per3Hours'
              ? `Example — a 3-hr booking at ₱550/hr: court ₱1,650 + ₱5 fee = ${feePayer === 'player' ? 'player pays ₱1,655' : 'player pays ₱1,650 (you cover ₱5)'}`
              : `Example — a 2-hr booking at ₱550/hr: court ₱1,100 + ₱18 fee = ${feePayer === 'player' ? 'player pays ₱1,118' : 'player pays ₱1,100 (you cover ₱18)'}`}</div>
            <SettingsSaveRow saved={saved} onSave={() => { void saveChanges(); }} />
          </div>
        </section>}

        {tab === 'Booking rules' && <section className="settings-card booking-rules-card">
          <SettingsCardTitle icon={Clock3} title="Booking rules" description="Control how reservations and bookings behave." />
          <div className="rule-row"><div><b>Reservation hold</b><span>How long a customer's selected slots are held.</span></div><div className="stepper"><button onClick={() => { markChanged(); setReservationHold(Math.max(1, reservationHold - 1)); }}>−</button><strong>{reservationHold}</strong><button onClick={() => { markChanged(); setReservationHold(reservationHold + 1); }}>＋</button><em>minutes</em></div></div>
          <div className="rule-row"><div><b>Max expired reservations/day</b><span>How many times a customer can let a reservation expire.</span></div><div className="stepper"><button onClick={() => { markChanged(); setExpiredReservations(Math.max(1, expiredReservations - 1)); }}>−</button><strong>{expiredReservations}</strong><button onClick={() => { markChanged(); setExpiredReservations(expiredReservations + 1); }}>＋</button></div></div>
          <label className="booking-start">Booking day starts at<select value={bookingStart} onChange={(event) => { markChanged(); setBookingStart(event.target.value); }}>{['12 AM','1 AM','2 AM','3 AM','4 AM','5 AM','6 AM'].map((time) => <option key={time}>{time}</option>)}</select></label>
          <SettingsSaveRow saved={saved} onSave={() => { void saveChanges(); }} />
        </section>}

        {tab === 'Notifications' && <section className="settings-card">
          <SettingsCardTitle icon={CircleHelp} title="Notifications" description="Play an audible alert when a new booking arrives." />
          <div className="notification-toggle"><span><CircleHelp size={16} /><div><b>Play sound on new bookings</b><small>On — you’ll hear a sound.</small></div></span><button className={`switch ${soundEnabled ? 'on' : ''}`} onClick={() => { markChanged(); setSoundEnabled((current) => !current); }}><i /></button></div>
          <div className="sound-panel"><small>CURRENT SOUND</small><div className="sound-row"><button onClick={previewSound}><ArrowRight size={14} />Ping</button><span>▁ ▃ ▅ ▇ ▅ ▃ ▁</span></div><div className="sound-actions"><button onClick={previewSound}>▷ Preview default</button><label>↥ Upload custom sound<input type="file" accept="audio/mp3,audio/wav,audio/ogg" onChange={(event) => { const file = event.target.files?.[0]; if (file) { markChanged(); setCustomSound(file.name); } }} /></label></div>{customSound && <small className="uploaded-sound">Custom: {customSound}</small>}<small className="file-help">Accepts MP3, WAV, or OGG · Max 500 KB</small></div>
          <SettingsSaveRow saved={saved} onSave={() => { void saveChanges(); }} />
        </section>}
      </div>
    </div>
    {saveError && <p className="admin-session-error" role="alert">{saveError}</p>}
  </div>;
}

function SettingsSaveRow({ saved, onSave }: { saved: boolean; onSave: () => void }) {
  return <div className="venue-save-row">
    <small>{saved ? 'All changes saved' : 'You have unsaved changes.'}</small>
    <button type="button" className="venue-save-button" onClick={onSave} disabled={saved}>Save changes</button>
  </div>;
}

function SettingsCardTitle({ icon: Icon, title, description }: { icon: typeof MapPin; title: string; description: string }) {
  return <div className="settings-card-title"><span><Icon size={17} /></span><div><h3>{title}</h3><p>{description}</p></div></div>;
}


export type OpenPlayPlayer = {
  id: string;
  name: string;
  email: string;
  phone: string;
  notes: string;
  joinedAt: string;
  status: 'Pending' | 'Confirmed' | 'Rejected';
  paymentMethod: string;
  paymentProof?: string;
  paymentReference?: string;
  expectedPaymentAmount?: number;
  paymentStatus?: string;
  paymentAttemptId?: string;
  approvalStatus?: string;
  paymentExpiresAt?: string;
  paymentProofRejectedReason?: string;
  refundStatus?: string;
  refundError?: string;
};

export type OpenPlaySession = {
  id: string;
  title: string;
  date: string;
  time: string;
  status: 'Active' | 'Completed' | 'Cancelled';
  maxPlayers: number;
  pricePerHead: number;
  skills: string[];
  notes: string;
  joined: number;
  slots: string[];
  players?: OpenPlayPlayer[];
};

const toISODate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const formatFullDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
function OpenPlaysView({ liveOpenPlay, onSetLive }: { liveOpenPlay: OpenPlaySession | null; onSetLive: (session: OpenPlaySession | null) => void }) {
  const [todayISO] = useState(() => toISODate(new Date()));
  // The exact calendar date the host picked (YYYY-MM-DD). Everything below follows this value.
  const [selectedDate, setSelectedDate] = useState(todayISO);
  // First day shown in the 12-day strip; moves when a date outside the strip is picked.
  const [stripStart, setStripStart] = useState(todayISO);
  const [selectedSlots, setSelectedSlots] = useState<string[]>([]);
  const [openPlayRate, setOpenPlayRate] = useState(350);
  const [courts, setCourts] = useState<string[]>([]);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [customDatePickerOpen, setCustomDatePickerOpen] = useState(false);
  const [customDate, setCustomDate] = useState(todayISO);
  const [hostModalOpen, setHostModalOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<OpenPlaySession | null>(null);
  const [deletingSession, setDeletingSession] = useState<OpenPlaySession | null>(null);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'All' | 'Active' | 'Completed' | 'Cancelled'>('All');
  const [sessions, setSessions] = useState<OpenPlaySession[]>([]);

  const refreshSessions = useMemo(() => async () => {
    if (!supabase) {
      setLoadError('The shared Supabase database is not configured.');
      return;
    }
    try {
      setSessions(await loadAdminOpenPlaySessions(supabase));
      setLoadError('');
    } catch (error) {
      console.error('Unable to load shared open play sessions.', error);
      setLoadError(error instanceof Error ? error.message : 'Open play sessions could not be loaded.');
    }
  }, []);

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setLoadError('The shared Supabase database is not configured.');
      return undefined;
    }
    let active = true;
    const loadSetup = async () => {
      try {
        const [loadedCourts, venueSettings] = await Promise.all([
          loadAdminCourts<CourtSettings>(client),
          loadAdminVenueSettings(client),
        ]);
        if (!active) return;
        setCourts(loadedCourts.filter((court) => court.published).map((court) => court.name));
        if (typeof venueSettings.openPlayRate === 'number' && Number.isFinite(venueSettings.openPlayRate)) {
          setOpenPlayRate(venueSettings.openPlayRate);
        }
      } catch (error) {
        console.error('Unable to load setup for open plays.', error);
        if (active) setLoadError(error instanceof Error ? error.message : 'Open play setup could not be loaded.');
      }
    };
    void loadSetup();
    void refreshSessions();
    const intervalId = window.setInterval(() => { void refreshSessions(); }, 10000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [refreshSessions]);

  const dates = useMemo(() => Array.from({ length: 12 }, (_, index) => {
    const date = new Date(`${stripStart}T12:00:00`);
    date.setDate(date.getDate() + index);
    const iso = toISODate(date);
    return {
      iso,
      shortDay: iso === todayISO ? 'TODAY' : date.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase(),
      number: date.toLocaleDateString('en-US', { day: 'numeric' }),
      month: date.toLocaleDateString('en-US', { month: 'short' }).toUpperCase(),
      full: formatFullDate(iso),
    };
  }), [stripStart, todayISO]);
  const selectedWeekday = new Date(`${selectedDate}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });
  const pickDate = (iso: string) => {
    setSelectedDate(iso);
    setCustomDate(iso);
    setSelectedSlots([]);
  };
  const hours = ['6 AM', '7 AM', '8 AM', '9 AM', '10 AM', '11 AM', '12 PM', '1 PM', '2 PM', '3 PM', '4 PM', '5 PM', '6 PM', '7 PM', '8 PM', '9 PM', '10 PM', '11 PM'];
  const selectedCourtCount = new Set(selectedSlots.map((slot) => slot.split(' · ')[0])).size;
  const selectedPlayTimes = Array.from(new Set(selectedSlots.map((slot) => slot.split(' · ')[1]))).filter(Boolean);
  const toggleSlot = (slot: string) => setSelectedSlots((current) => current.includes(slot) ? current.filter((item) => item !== slot) : [...current, slot]);
  const nextHour = (hour: string) => {
    const [value, period] = hour.split(' ');
    if (value === '11' && period === 'AM') return '12 PM';
    if (value === '12' && period === 'PM') return '1 PM';
    if (value === '11' && period === 'PM') return '12 MN';
    return `${Number(value) + 1} ${period}`;
  };
  const openHostModal = () => {
    if (selectedSlots.length === 0) return;
    setEditingSession(null);
    setHostModalOpen(true);
  };
    const persistOpenPlayRate = async () => {
    if (!supabase) return;
    try {
      const current = await loadAdminVenueSettings(supabase);
      await saveAdminVenueSettings(supabase, { ...current, openPlayRate });
    } catch (error) {
      console.error('Unable to save the open play default rate.', error);
      setLoadError(error instanceof Error ? error.message : 'Open play rate could not be saved.');
    }
  };
  const updateSessionStatus = async (id: string, status: OpenPlaySession['status']) => {
    if (!supabase) return;
    const target = sessions.find((session) => session.id === id);
    if (!target) return;
    setSaving(true);
    try {
      await updateAdminOpenPlaySessionStatus(supabase, target, status);
      await refreshSessions();
    } catch (error) {
      console.error('Unable to update the open play session.', error);
      await refreshSessions();
      setLoadError(error instanceof Error ? error.message : 'The open play session could not be updated.');
    } finally {
      setSaving(false);
    }
  };
  const updatePlayerStatus = async (sessionId: string, playerId: string, status: OpenPlayPlayer['status']) => {
    if (!supabase) return;
    const targetSession = sessions.find((session) => session.id === sessionId);
    const targetPlayer = targetSession?.players?.find((player) => player.id === playerId);
    if (!targetSession || !targetPlayer) return;
    setSaving(true);
    try {
      await updateAdminOpenPlayPlayerStatus(supabase, targetSession, targetPlayer, status);
      await refreshSessions();
      if (status === 'Rejected' && (
        targetPlayer.paymentProofRejectedReason
        || targetPlayer.paymentStatus === 'Paid' && !/paymongo/i.test(targetPlayer.paymentMethod || '')
      )) {
        setLoadError(`${targetPlayer.name}'s registration was rejected. Verify whether a direct transfer arrived and arrange any refund manually.`);
      }
    } catch (error) {
      console.error('Unable to update the open play registration.', error);
      await refreshSessions();
      setLoadError(error instanceof Error ? error.message : 'The registration could not be updated.');
    } finally {
      setSaving(false);
    }
  };
  const filteredSessions = sessions.filter((session) =>
    (tab === 'All' || session.status === tab) &&
    `${session.title} ${session.date} ${session.id} Match Point`.toLowerCase().includes(search.toLowerCase()),
  );
  const hostSession = async (data: Omit<OpenPlaySession, 'id' | 'status' | 'joined'>) => {
    if (!supabase) return;
    const session: OpenPlaySession = {
      ...data,
      id: `OP-${crypto.randomUUID()}`,
      status: 'Active',
      joined: 0,
      players: [],
    };
    setSaving(true);
    try {
      await saveAdminOpenPlaySession(supabase, session);
      setSessions((current) => [session, ...current]);
      setHostModalOpen(false);
      setEditingSession(null);
      setSelectedSlots([]);
      onSetLive(session);
      setLoadError('');
    } catch (error) {
      console.error('Unable to create the open play session.', error);
      setLoadError(error instanceof Error ? error.message : 'The open play session could not be created.');
    } finally {
      setSaving(false);
    }
  };
  const saveEditedSession = async (session: OpenPlaySession) => {
    if (!supabase) return;
    setSaving(true);
    try {
      await saveAdminOpenPlaySession(supabase, session);
      setSessions((current) => current.map((item) => item.id === session.id ? session : item));
      setHostModalOpen(false);
      setEditingSession(null);
      setLoadError('');
    } catch (error) {
      console.error('Unable to save the open play session.', error);
      setLoadError(error instanceof Error ? error.message : 'The open play session could not be saved.');
    } finally {
      setSaving(false);
    }
  };
  const removeSession = async () => {
    if (!supabase || !deletingSession) return;
    const target = deletingSession;
    if (target.status === 'Active') {
      setLoadError('Cancel an active session before deleting it.');
      setDeletingSession(null);
      return;
    }
    setSaving(true);
    try {
      await deleteAdminOpenPlaySession(supabase, target.id);
      setSessions((current) => current.filter((session) => session.id !== target.id));
      if (liveOpenPlay?.id === target.id) onSetLive(null);
      setDeletingSession(null);
      setLoadError('');
    } catch (error) {
      console.error('Unable to delete the open play session.', error);
      setLoadError(error instanceof Error ? error.message : 'The open play session could not be deleted.');
    } finally {
      setSaving(false);
    }
  };

  return <>
    <section className="open-plays-heading"><div><h1>Open Plays</h1><p>Host drop-in sessions, confirm players' payments, and manage rosters here.</p></div></section>
    {loadError && <p className="admin-session-error" role="alert">{loadError}</p>}
    <div className="open-plays-layout">
      <section className="host-board">
        <div className="host-board-heading"><div><h2>Host a session</h2><p>Pick a date and tap the slots for {getVenueName()}, then choose Host open play.</p></div><button className="green-button" onClick={() => setCustomDatePickerOpen(true)}><CalendarDays size={15} /> Select a date</button></div>
        <div className="pick-label">Pick a date</div>
        <div className="date-strip" id="open-play-date-strip">{dates.map((date) => <button key={date.iso} className={selectedDate === date.iso ? 'selected' : ''} onClick={() => pickDate(date.iso)} aria-pressed={selectedDate === date.iso} aria-label={date.full}><small>{date.shortDay}</small><strong>{date.number}</strong><span>{date.month}</span></button>)}</div>
        <div className="open-play-rate-bands"><span><strong>6 AM – 5 PM</strong><label><b>₱</b><input type="number" min="0" value={openPlayRate} onChange={(event) => setOpenPlayRate(Math.max(0, Number(event.target.value)))} onBlur={() => { void persistOpenPlayRate(); }} /><small>/hour</small></label></span><span><strong>6 PM – 12 MN</strong><label><b>₱</b><input type="number" min="0" value={openPlayRate} onChange={(event) => setOpenPlayRate(Math.max(0, Number(event.target.value)))} onBlur={() => { void persistOpenPlayRate(); }} /><small>/hour</small></label></span></div>
        {courts.length ? (
          <div className="slot-grid"><div className="slot-head" style={{ gridTemplateColumns: `76px repeat(${courts.length}, minmax(78px, 1fr))` }}><span>TIME</span>{courts.map((court) => <div key={court}><span className="court-ball">⌁</span><strong>{court}</strong><small>Available slots</small></div>)}</div>{hours.map((hour) => <div className="slot-row" key={hour} style={{ gridTemplateColumns: `76px repeat(${courts.length}, minmax(78px, 1fr))` }}><div className="hour-label"><strong>{hour}</strong><small>{nextHour(hour)}</small></div>{courts.map((court) => { const slot = `${court} · ${hour.replace(' ', '')}–${nextHour(hour).replace(' ', '')}`; const isSelected = selectedSlots.includes(slot); return <button key={court} className={`slot ${isSelected ? 'selected' : ''}`} onClick={() => toggleSlot(slot)}><small>{hour.replace(' ', '')}–{nextHour(hour).replace(' ', '')}</small><strong>₱{openPlayRate}</strong><span>{isSelected ? 'Selected' : 'Open'}</span></button>; })}</div>)}</div>
        ) : <p role="status">Publish a court in Court settings before hosting an open play.</p>}
      <div className="selection-bar inline"><div><strong>{selectedCourtCount} {selectedCourtCount === 1 ? 'COURT' : 'COURTS'} · {selectedPlayTimes.length} HR</strong>{selectedSlots.slice(0, 2).map((slot) => <span key={slot}><span className="court-ball">⌁</span>{slot.split(' · ')[0]} <em>{slot.split(' · ')[1]}</em></span>)}</div><button className="clear-selection" onClick={() => setSelectedSlots([])}>× Clear</button><button className="green-button" onClick={openHostModal} disabled={saving || !courts.length || selectedSlots.length === 0}><UserRoundPlus size={15} /> {saving ? 'Saving…' : 'Host open play'}</button></div>
      </section>
      <aside className="sessions-panel">
        <h3>YOUR SESSIONS</h3>
        <div className="session-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search title, venue, reference..." /></div>
        <button className="venue-filter" onClick={() => setSearch(getVenueName())}>{getVenueName()} <ChevronDown size={15} /></button>
        <div className="session-tabs">{(['All', 'Active', 'Completed', 'Cancelled'] as const).map((item) => <button key={item} className={tab === item ? 'active' : ''} onClick={() => setTab(item)}>{item} <b>{sessions.filter((session) => item === 'All' || session.status === item).length}</b></button>)}</div>
        <div className="session-count">{filteredSessions.length} of {sessions.length}</div>
        {filteredSessions.map((session) => <SessionCard key={session.id} session={session} onEdit={() => { setEditingSession(session); setHostModalOpen(true); }} onCancel={() => { void updateSessionStatus(session.id, 'Cancelled'); }} onDelete={() => setDeletingSession(session)} onApprovePlayer={(playerId) => { void updatePlayerStatus(session.id, playerId, 'Confirmed'); }} onRejectPlayer={(playerId) => { void updatePlayerStatus(session.id, playerId, 'Rejected'); }} />)}
        {filteredSessions.length === 0 && <div className="empty-state">No open play sessions found.</div>}
      </aside>
    </div>

    {hostModalOpen && <HostOpenPlayModal
      onClose={() => { setHostModalOpen(false); setEditingSession(null); }}
      onHosted={(data) => { void hostSession(data); }}
      hasSelectedSlots={selectedSlots.length > 0}
      selectedSlots={selectedSlots}
      selectedDate={selectedDate}
      selectedWeekday={selectedWeekday}
      editingSession={editingSession}
      defaultRate={openPlayRate}
      onSaved={(updated) => { void saveEditedSession(updated); }}
    />}
    {deletingSession && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDeletingSession(null); }}>
      <div className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-open-play-title">
        <h2 id="delete-open-play-title">Delete this {deletingSession.status.toLowerCase()} session?</h2>
        <p>This permanently removes the session, its player roster, and any legacy payment proofs for everyone. This cannot be undone.</p>
        <div className="confirm-actions">
          <button className="keep-button" onClick={() => setDeletingSession(null)}>Keep session</button>
          <button className="reject-confirm-button" disabled={saving} onClick={() => { void removeSession(); }}><Trash2 size={14} /> {saving ? 'Deleting…' : 'Delete session'}</button>
        </div>
      </div>
    </div>}
    {customDatePickerOpen && <div className="modal-backdrop"><div className="action-modal"><button className="modal-close" onClick={() => setCustomDatePickerOpen(false)}><X size={17} /></button><h2>Select open play date</h2><p>Choose the date for this open play session.</p><label className="action-field">Date<input type="date" min={todayISO} value={customDate} onChange={(event) => setCustomDate(event.target.value)} /></label><div className="confirm-actions"><button className="keep-button" onClick={() => setCustomDatePickerOpen(false)}>Cancel</button><button className="confirm-button" disabled={!customDate || customDate < todayISO} onClick={() => { if (!customDate || customDate < todayISO) return; if (!dates.some((item) => item.iso === customDate)) setStripStart(customDate); pickDate(customDate); setCustomDatePickerOpen(false); }}>Apply date</button></div></div></div>}
  </>;
}

function SessionCard({ session, onEdit, onCancel, onDelete, onApprovePlayer, onRejectPlayer }: { session: OpenPlaySession; onEdit: () => void; onCancel: () => void; onDelete: () => void; onApprovePlayer: (playerId: string) => void; onRejectPlayer: (playerId: string) => void }) {
  const [expanded, setExpanded] = useState(session.status === 'Active');
  const [proofPlayer, setProofPlayer] = useState<OpenPlayPlayer | null>(null);
  const [approvalPlayer, setApprovalPlayer] = useState<OpenPlayPlayer | null>(null);
  const [paymentVerified, setPaymentVerified] = useState(false);
  const players = session.players || [];
  return <div className={`session-card ${expanded ? 'expanded' : ''}`}>
    <div className="session-card-heading"><button className="session-card-top" onClick={() => setExpanded((current) => !current)}><div><strong>{session.title || 'Open Play'}</strong><span className={`active-label ${session.status.toLowerCase()}`}>{session.status.toUpperCase()}</span></div><ChevronDown size={16} className={expanded ? 'rotate' : ''} /></button>{session.status !== 'Active' && <button className="session-delete" onClick={onDelete}><Trash2 size={14} /> Delete</button>}</div>
    {expanded && <>
      <div className="session-meta"><span><MapPin size={13} /> {getVenueName()}</span><span><CalendarDays size={13} /> {session.date}</span><span><Clock3 size={13} /> {session.time}</span><span>♙ {session.skills.join(', ') || 'All levels'}</span><span>♧ {session.joined}/{session.maxPlayers}</span><b>₱{session.pricePerHead}/head</b></div>
      <div className="open-player-list">
        {players.filter((player) => player.status !== 'Rejected' || player.refundStatus === 'manual_required').map((player) => (
          <div className="player-row" key={player.id}>
            <div className="avatar">{player.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()}</div>
            <div><strong>{player.name}</strong><small>{player.email} · ₱{player.expectedPaymentAmount ?? session.pricePerHead + 5} · {player.paymentMethod || 'Legacy payment'}</small>{player.paymentReference && <small>Payment ref: {player.paymentReference}</small>}{player.refundError && <small role="alert">Refund: {player.refundError}</small>}</div>
            {player.refundStatus === 'submitting' || player.refundStatus === 'processing'
              ? <span className="pending-mini">REFUND PROCESSING</span>
              : player.refundStatus === 'review_required' || player.refundStatus === 'failed'
                ? <span className="pending-mini">REFUND NEEDS REVIEW</span>
                : player.refundStatus === 'manual_required'
                  ? <span className="pending-mini">CHECK DIRECT TRANSFER · MANUAL REFUND</span>
                : player.status === 'Confirmed'
                  ? <span className="open-player-confirmed">CONFIRMED</span>
                  : <span className="pending-mini">{player.paymentStatus === 'AwaitingApproval'
                    ? 'AWAITING ADMIN REVIEW'
                    : player.paymentStatus === 'AwaitingPayment'
                      ? 'APPROVED · PAYMENT DETAILS SENT'
                      : player.paymentStatus === 'PaymentSubmitted'
                        ? 'PROOF SUBMITTED · VERIFY TRANSFER'
                      : player.paymentStatus === 'PaymentExpired'
                        ? 'PAYMENT WINDOW EXPIRED'
                        : player.paymentStatus === 'CheckoutPending'
                          ? 'CHECKOUT STARTED'
                          : player.paymentStatus === 'Paid'
                            ? 'PAYMENT VERIFIED'
                            : 'PAYMENT REVIEW'}</span>}
            {player.paymentProof && <button className="open-player-proof" onClick={() => setProofPlayer(player)}>View proof</button>}
            {(player.status === 'Pending' || (session.status === 'Cancelled' && player.status !== 'Rejected' && player.paymentStatus === 'Paid'))
              && player.refundStatus !== 'submitting'
              && player.refundStatus !== 'processing'
              && <>
                {session.status !== 'Cancelled' && player.status === 'Pending'
                  && (!player.paymentAttemptId || player.paymentStatus === 'AwaitingApproval' || player.paymentStatus === 'PaymentExpired' || player.paymentStatus === 'PaymentSubmitted')
                  && <button className="round-action" aria-label={player.paymentStatus === 'PaymentSubmitted' ? `Verify payment for ${player.name}` : player.paymentAttemptId ? `Approve payment request for ${player.name}` : `Approve ${player.name}`} onClick={() => { setPaymentVerified(false); setApprovalPlayer(player); }}><Check size={15} /></button>}
                {(!player.paymentAttemptId || player.paymentStatus !== 'CheckoutPending')
                  && <button className="round-action reject" aria-label={player.paymentStatus === 'PaymentSubmitted'
                    ? `Return payment proof for ${player.name}`
                    : player.paymentStatus === 'Paid' && /paymongo/i.test(player.paymentMethod || '')
                      ? `Reject and refund ${player.name}`
                      : player.paymentStatus === 'Paid'
                        ? `Reject and arrange a manual refund for ${player.name}`
                        : player.paymentProofRejectedReason
                          ? `Reject ${player.name} and check for a direct transfer`
                          : `Reject ${player.name}`} onClick={() => onRejectPlayer(player.id)}><X size={14} /></button>}
              </>}
          </div>
        ))}
        {players.filter((player) => player.status !== 'Rejected' || player.refundStatus === 'manual_required').length === 0 && <p className="open-player-empty">Be the first to join!</p>}
      </div>
      <div className="session-actions"><button onClick={onEdit}><Pencil size={14} /> Edit</button>{session.status !== 'Cancelled' && <button className="cancel-session" onClick={onCancel}>Cancel session</button>}</div>
    </>}
    {proofPlayer?.paymentProof && <div className="modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setProofPlayer(null); }}><div className="action-modal proof-modal"><button className="modal-close" onClick={() => setProofPlayer(null)}><X size={17} /></button><h2>Open play payment proof</h2><p>{proofPlayer.name} · {proofPlayer.email}</p><p>Payment method: {proofPlayer.paymentMethod || 'Not provided'}</p><p>Transfer reference: {proofPlayer.paymentReference || 'Not provided'}</p><p>Check that the transfer arrived in the venue account; the screenshot alone does not confirm payment.</p><div className="proof-preview"><img src={proofPlayer.paymentProof} alt={`Payment proof from ${proofPlayer.name}`} /><span>₱{proofPlayer.expectedPaymentAmount ?? session.pricePerHead + 5} · {proofPlayer.paymentMethod}</span></div><button className="confirm-button" onClick={() => setProofPlayer(null)}>Done</button></div></div>}
    {approvalPlayer && <div className="modal-backdrop confirm-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setApprovalPlayer(null); }}><div className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="open-play-payment-confirm-title"><h2 id="open-play-payment-confirm-title">{approvalPlayer.paymentStatus === 'PaymentSubmitted' ? 'Verify open play payment?' : approvalPlayer.paymentAttemptId ? 'Approve open play request?' : 'Approve open play player'}</h2><p>{approvalPlayer.paymentStatus === 'PaymentSubmitted'
      ? 'Check the venue account directly and confirm the exact transfer before marking this registration paid.'
      : approvalPlayer.paymentAttemptId
      ? `No payment has been taken yet. Approving reserves a place for 24 hours so the customer can pay ₱${approvalPlayer.expectedPaymentAmount ?? session.pricePerHead + 5} using the venue payment details.`
      : approvalPlayer.paymentStatus === 'Paid'
        ? `PayMongo confirmed the exact ₱${approvalPlayer.expectedPaymentAmount ?? session.pricePerHead + 5} GCash payment.`
        : `Verify the legacy ₱${approvalPlayer.expectedPaymentAmount ?? session.pricePerHead + 5} payment in the official account before approving.`}</p>{approvalPlayer.paymentStatus === 'PaymentSubmitted' && <label className="loyalty-amount-verification"><input type="checkbox" checked={paymentVerified} onChange={(event) => setPaymentVerified(event.target.checked)} /><span>I verified the exact transfer in the venue account.</span></label>}<div className="confirm-actions"><button className="keep-button" onClick={() => setApprovalPlayer(null)}>Cancel</button><button className="confirm-button" disabled={approvalPlayer.paymentStatus === 'PaymentSubmitted' && !paymentVerified} onClick={() => { onApprovePlayer(approvalPlayer.id); setApprovalPlayer(null); }}>{approvalPlayer.paymentStatus === 'PaymentSubmitted' ? 'Verify & confirm registration' : approvalPlayer.paymentAttemptId ? 'Approve & send payment details' : approvalPlayer.paymentStatus === 'Paid' ? 'Approve player' : 'I verified payment'}</button></div></div></div>}
  </div>;
}

function HostOpenPlayModal({ onClose, onHosted, hasSelectedSlots, selectedSlots, selectedDate, selectedWeekday, editingSession, defaultRate, onSaved }: { onClose: () => void; onHosted: (session: Omit<OpenPlaySession, 'id' | 'status' | 'joined'>) => void; hasSelectedSlots: boolean; selectedSlots: string[]; selectedDate: string; selectedWeekday: string; editingSession?: OpenPlaySession | null; defaultRate: number; onSaved?: (session: OpenPlaySession) => void }) {
  const [skills, setSkills] = useState<string[]>(editingSession?.skills || ['Beginner', 'Advanced Beginner', 'Intermediate']);
  const [maxPlayers, setMaxPlayers] = useState(editingSession?.maxPlayers || 20);
  const [pricePerHead, setPricePerHead] = useState(editingSession?.pricePerHead ?? defaultRate);
  const [title, setTitle] = useState(editingSession?.title || `${selectedWeekday} Dink`);
  const [notes, setNotes] = useState(editingSession?.notes || '');
  const toggleSkill = (skill: string) => setSkills((current) => current.includes(skill) ? current.filter((item) => item !== skill) : [...current, skill]);
  const slotsForSession = selectedSlots.length ? selectedSlots : editingSession?.slots || [];
  const selectedCourtNames = Array.from(new Set(slotsForSession.map((slot) => slot.split(' · ')[0])));
  const selectedTimes = Array.from(new Set(slotsForSession.map((slot) => slot.split(' · ')[1])))
    .filter((time): time is string => typeof time === 'string')
    .sort((first, second) => {
      const getMinutes = (range: string) => {
        const match = range.split('–')[0].match(/^(\d{1,2})(AM|PM|MN)$/i);
        if (!match) return 0;
        const period = match[2].toUpperCase();
        let hour = Number(match[1]) % 12;
        if (period === 'PM') hour += 12;
        if (period === 'MN') hour = 24;
        return hour * 60;
      };
      return getMinutes(first) - getMinutes(second);
    });
  const time = selectedTimes.length
    ? `${selectedTimes[0].split('–')[0]} – ${selectedTimes[selectedTimes.length - 1].split('–')[1]}`
    : editingSession?.time || '10AM–11AM';
  const dateLabel = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? formatFullDate(value)
    : value;
  const submit = () => {
    if (!hasSelectedSlots && !editingSession) return;
    const data = { title: title.trim() || 'Open Play', date: editingSession?.date || selectedDate, time, maxPlayers: Math.max(1, maxPlayers), pricePerHead: Math.max(0, pricePerHead), skills, notes, slots: selectedSlots.length ? selectedSlots : editingSession?.slots || [] };
    if (editingSession && onSaved) onSaved({ ...editingSession, ...data });
    else onHosted(data);
  };
  return <div className="modal-backdrop"><div className="host-modal"><button className="modal-close" onClick={onClose}><X size={17} /></button><div className="modal-title"><UserRoundPlus size={20} /><h2>{editingSession ? 'Edit open play' : 'Host open play'}</h2></div><p>These slots are blocked from regular booking. Open plays are editable below.</p>    <div className="selected-session"><strong><CalendarDays size={15} /> {dateLabel(editingSession?.date || selectedDate)}</strong><span>{selectedCourtNames.join(', ') || 'Court'} <em>{time}</em></span><hr /><span>{selectedCourtNames.length || 1} {selectedCourtNames.length === 1 ? 'court' : 'courts'} · {Math.max(1, selectedTimes.length || selectedSlots.length)}h playing time · ₱{pricePerHead}/head</span></div><div className="form-row"><label>Max players <i>*</i><input type="number" min="1" value={maxPlayers} onChange={(event) => setMaxPlayers(Number(event.target.value))} /></label><label>Price per head (₱)<input type="number" min="0" value={pricePerHead} onChange={(event) => setPricePerHead(Number(event.target.value))} /></label></div><label className="field-label">Skill levels</label><div className="skills-box">{['Beginner', 'Advanced Beginner', 'Intermediate', 'Advanced', 'Open (Competitive)'].map((skill) => <label key={skill}><input type="checkbox" checked={skills.includes(skill)} onChange={() => toggleSkill(skill)} /><span>{skill}</span></label>)}</div><small className="hint">Select one or more. Leave all unchecked for All levels.</small><label className="field-label">Title <small>(optional)</small><input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Sunday Intermediate Open Play" /></label><label className="field-label">Notes <small>(optional)</small><textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="e.g. Bring your own paddle. Balls provided." /></label><div className="price-summary"><span>Price per head <b>₱{pricePerHead}</b></span><span>Processing fee / joiner <b>₱5</b></span><span>Each player pays <b>₱{pricePerHead + 5}</b></span></div><button className="submit-host" onClick={submit}>{editingSession ? 'Save changes' : 'Host open play'}</button></div></div>;
}

function LiveOpenPlayModal({ session, onClose, onManageRoster }: { session: OpenPlaySession; onClose: () => void; onManageRoster: () => void }) {
  const [copied, setCopied] = useState(false);
  const sessionDate = parseBookingDate(session.date);
  const reference = `OP-${Number.isNaN(sessionDate.getTime()) ? '' : toISODate(sessionDate).replace(/-/g, '')}-${session.id.slice(-4)}`;
  const link = new URL(`/open-plays/${session.id.toLowerCase()}`, window.location.origin).toString();
  const copyLink = async () => {
    await navigator.clipboard?.writeText(link);
    setCopied(true);
  };
  const courts = Array.from(new Set(session.slots.map((slot) => slot.split(' · ')[0])));
  const playTimes = Array.from(new Set(session.slots.map((slot) => slot.split(' · ')[1])));
  return <div className="modal-backdrop"><div className="live-modal"><button className="modal-close" onClick={onClose}><X size={17} /></button><div className="modal-title success"><Check size={20} /><h2>Open play is live</h2></div><p>Share the link so players can join and pay per head.</p><div className="live-details"><span>Reference <b>{reference}</b></span><span>Date <b>{session.date}</b></span><span>Time <b>{session.time}</b></span><span>Courts · hours <b>{courts.length || 1} · {playTimes.length || 1}h</b></span></div><div className="live-link"><a href={link} target="_blank" rel="noreferrer">{link}</a><button onClick={copyLink} aria-label="Copy open play link"><Copy size={16} /></button></div>{copied && <small className="hint">Link copied.</small>}<div className="live-actions"><button onClick={onClose}>Done</button><button className="submit-host" onClick={onManageRoster}>Manage roster</button></div></div></div>;
}

export default App;