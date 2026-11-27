import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  MapPin,
  Phone,
  Share2,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import BookingCheckout, {
  CustomerBookingHold,
  CustomerBookingRecord,
  CustomerPaymentMethod,
} from './BookingCheckout';
import {
  findActiveCustomerLoyaltyMember,
  type CustomerLoyaltyMember,
} from './customerLoyalty';
import {
  calculateCourtSubtotal,
  CourtPricingSettings,
  formatCourtScheduleTime,
  getCourtHourlyRate,
  getCourtScheduleForDate,
  isCourtSlotWithinSchedule,
} from './courtPricing';
import CustomerLoyaltyNavLink from './CustomerLoyaltyNavLink';
import CustomerProfileLink from './CustomerProfileLink';
import { DEFAULT_GCASH_QR_IMAGE, withDefaultGcashQr } from './paymentMethods';
import {
  findSpecialDateOverride,
  formatLocalDateKey,
  isSpecialDateSlotClosed,
  type SpecialDateOverride,
} from './specialDates';
import { supabaseCustomer } from './supabaseClient';
import {
  createCustomerBookingHold,
  loadBookingAvailability,
  loadCustomerBookingData,
  releaseCustomerBookingHold,
  submitCustomerBooking,
} from './supabaseData';
import './CustomerBookingPage.css';

type Court = CourtPricingSettings & {
  image?: string;
  hourlyRate?: number;
  published?: boolean;
};

type StoredBooking = {
  reference: string;
  userId?: string;
  date: string;
  customer: string;
  email: string;
  phone?: string;
  notes?: string;
  initials: string;
  customerType: 'Member' | 'Regular';
  court: string;
  time: string;
  duration: string;
  amount: string;
  status: 'Pending' | 'Confirmed' | 'Cancelled';
  paymentMethod?: string;
  proofImage?: string;
  paymentReference?: string;
};

const CUSTOMER_BOOKING_HOURS = Array.from({ length: 24 }, (_, index) => index);
const DEFAULT_PAYMENT_METHODS: CustomerPaymentMethod[] = [{
  id: 1,
  label: 'G-cash',
  accountName: '',
  accountNumber: '',
  note: 'Scan the GCash QR code to pay the exact amount, then upload your payment screenshot.',
  qrImage: DEFAULT_GCASH_QR_IMAGE,
}];
type CustomerVenueSettings = {
  venueName: string;
  address: string;
  phone: string;
  description: string;
  feePlan: 'per3Hours' | 'perBooking';
  feePayer: 'player' | 'venue';
  holdMinutes: number;
  paymentMethods: CustomerPaymentMethod[];
};

const DEFAULT_VENUE_SETTINGS: CustomerVenueSettings = {
  venueName: 'Match Point',
  address: 'Novaliches Proper, Quezon City, Metro Manila, Philippines',
  phone: '09763124177',
  description: 'Match Point has elite-grade pickleball courts in Novaliches, Quezon City. Every court is built for comfort, consistent bounce, and serious play.',
  feePlan: 'per3Hours',
  feePayer: 'player',
  holdMinutes: 5,
  paymentMethods: DEFAULT_PAYMENT_METHODS,
};

const getCustomerVenueSettings = (settings: Record<string, unknown> = {}): CustomerVenueSettings => ({
  venueName: typeof settings.venueName === 'string' && settings.venueName.trim() ? settings.venueName.trim() : DEFAULT_VENUE_SETTINGS.venueName,
  address: typeof settings.address === 'string' && settings.address.trim() ? settings.address.trim() : DEFAULT_VENUE_SETTINGS.address,
  phone: typeof settings.phone === 'string' ? settings.phone.trim() : DEFAULT_VENUE_SETTINGS.phone,
  description: typeof settings.description === 'string' ? settings.description.trim() : DEFAULT_VENUE_SETTINGS.description,
  feePlan: settings.feePlan === 'perBooking' ? 'perBooking' : 'per3Hours',
  feePayer: settings.feePayer === 'venue' ? 'venue' : 'player',
  holdMinutes: typeof settings.reservationHold === 'number' && settings.reservationHold > 0 ? settings.reservationHold : 5,
  paymentMethods: Array.isArray(settings.paymentMethods)
    ? withDefaultGcashQr(settings.paymentMethods as CustomerPaymentMethod[])
    : DEFAULT_PAYMENT_METHODS,
});

const formatDate = (date: Date) => date.toLocaleDateString('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const formatInputDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const formatTime = (hour: number) => {
  const normalized = ((hour % 24) + 24) % 24;
  const period = normalized >= 12 ? 'PM' : 'AM';
  const displayHour = normalized % 12 || 12;
  return `${displayHour}:00 ${period}`;
};

const getSlotTime = (hour: number) => `${formatTime(hour)} – ${formatTime(hour + 1)}`;
const slotOrder = (hour: number) => hour;

const hourFromTime = (value: string) => {
  const match = value.match(/^(\d{1,2}):\d{2}\s*(AM|PM|NN|MN)$/i);
  if (!match) return null;
  let hour = Number(match[1]) % 12;
  if (match[2].toUpperCase() === 'PM') hour += 12;
  if (match[2].toUpperCase() === 'MN') hour = 24;
  return hour;
};

const timeRangesOverlap = (firstRange: string, secondRange: string) => {
  const [firstStartText, firstEndText] = firstRange.split(/\s+[–-]\s+/);
  const [secondStartText, secondEndText] = secondRange.split(/\s+[–-]\s+/);
  const firstStart = firstStartText ? hourFromTime(firstStartText) : null;
  let firstEnd = firstEndText ? hourFromTime(firstEndText) : null;
  const secondStart = secondStartText ? hourFromTime(secondStartText) : null;
  let secondEnd = secondEndText ? hourFromTime(secondEndText) : null;
  if (firstStart === null || firstEnd === null || secondStart === null || secondEnd === null) return false;
  if (firstEnd <= firstStart) firstEnd += 24;
  if (secondEnd <= secondStart) secondEnd += 24;
  return firstStart < secondEnd && secondStart < firstEnd;
};

function CustomerBookingPage({ user }: { user: User }) {
  const profileName = typeof user.user_metadata.full_name === 'string' ? user.user_metadata.full_name : '';
  const profilePhone = typeof user.user_metadata.phone === 'string' ? user.user_metadata.phone : '';
  const initialCustomer = { userId: user.id, name: profileName, email: user.email || '', phone: profilePhone };
  const [courts, setCourts] = useState<Court[]>([]);
  const [venueSettings, setVenueSettings] = useState(DEFAULT_VENUE_SETTINGS);
  const [bookings, setBookings] = useState<StoredBooking[]>([]);
  const [bookingHolds, setBookingHolds] = useState<CustomerBookingHold[]>([]);
  const [specialDateOverrides, setSpecialDateOverrides] = useState<SpecialDateOverride[]>([]);
  const [loyaltyMembers, setLoyaltyMembers] = useState<CustomerLoyaltyMember[]>([]);
  const [today] = useState(() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date;
  });
  const [selectedDate, setSelectedDate] = useState(today);
  const [dateStripStart, setDateStripStart] = useState(today);
  const dateStripRef = useRef<HTMLDivElement>(null);
  const [selectedCourt, setSelectedCourt] = useState(courts[0]?.name || 'Court');
  const [selectedHours, setSelectedHours] = useState<number[]>([]);
  const [galleryCourt, setGalleryCourt] = useState(courts[0]?.name || 'Court');
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [bookingError, setBookingError] = useState('');
  const [dataLoading, setDataLoading] = useState(true);
  const [confirmedReference, setConfirmedReference] = useState('');
  const [holdId] = useState(() => `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const isLoyaltyMember = Boolean(findActiveCustomerLoyaltyMember(
    user.id,
    profilePhone,
    user.email || '',
    loyaltyMembers,
  ));

  const dates = useMemo(() => Array.from({ length: 30 }, (_, index) => {
    const date = new Date(dateStripStart);
    date.setDate(dateStripStart.getDate() + index);
    return date;
  }), [dateStripStart]);

  const selectDate = (date: Date) => {
    const nextDate = new Date(date);
    nextDate.setHours(0, 0, 0, 0);
    setSelectedDate(nextDate);
    setSelectedHours([]);
    if (nextDate < dateStripStart || nextDate > dates[dates.length - 1]) {
      setDateStripStart(nextDate);
    }
  };

  useEffect(() => {
    dateStripRef.current?.querySelector<HTMLButtonElement>('.selected')
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [selectedDate, dateStripStart]);

  useEffect(() => {
    const client = supabaseCustomer;
    if (!client) {
      setBookingError('Customer booking is not configured. Please contact the venue.');
      setDataLoading(false);
      return undefined;
    }

    let active = true;
    const applyAvailability = (availability: Awaited<ReturnType<typeof loadBookingAvailability>>) => {
      const currentAvailability = availability.filter((row) => row.booking_date >= formatInputDate(new Date()));
      const currentBookings = currentAvailability.filter((row) => row.status !== 'Held');
      setBookings(currentBookings.map((row) => {
        const startHour = Number(row.start_at.slice(0, 2));
        const endHour = Number(row.end_at.slice(0, 2));
        const displayDate = formatDate(new Date(`${row.booking_date}T12:00:00`));
        return {
          reference: row.id,
          date: displayDate,
          customer: '',
          email: '',
          initials: '',
          customerType: 'Regular',
          court: row.court_name,
          time: `${formatTime(startHour)} – ${formatTime(endHour)}`,
          duration: `(${endHour - startHour}h)`,
          amount: '',
          status: row.status === 'Confirmed' ? 'Confirmed' : 'Pending',
        };
      }));
      setBookingHolds(currentAvailability.filter((row) => row.status === 'Held').map((row) => ({
        id: row.id,
        court: row.court_name,
        date: formatDate(new Date(`${row.booking_date}T12:00:00`)),
        time: `${formatTime(Number(row.start_at.slice(0, 2)))} – ${formatTime(Number(row.end_at.slice(0, 2)))}`,
        expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : 0,
      })));
    };

    const loadPageData = async () => {
      try {
        const data = await loadCustomerBookingData<Court, Record<string, unknown>>(client, user.id);
        if (!active) return;
        const visibleCourts = data.courts.map((court) => ({ ...court, image: court.image || '/court-1.jpg' }));
        setCourts(visibleCourts);
        setVenueSettings(getCustomerVenueSettings(data.venueSettings));
        setSpecialDateOverrides(data.specialDates);
        setLoyaltyMembers(data.loyaltyMembers);
        setSelectedCourt((current) => visibleCourts.some((court) => court.name === current)
          ? current
          : visibleCourts[0]?.name || 'Court');
        setGalleryCourt((current) => visibleCourts.some((court) => court.name === current)
          ? current
          : visibleCourts[0]?.name || 'Court');
        applyAvailability(data.availability);
        setBookingError(visibleCourts.length ? '' : 'The venue has not published any courts yet.');
      } catch (loadError) {
        console.error('Unable to load shared customer booking data.', loadError);
        if (active) setBookingError(loadError instanceof Error ? loadError.message : 'Court availability could not be loaded.');
      } finally {
        if (active) setDataLoading(false);
      }
    };

    void loadPageData();
    const timer = window.setInterval(() => {
      void loadBookingAvailability(client).then((availability) => {
        if (active) applyAvailability(availability);
      }).catch((refreshError: unknown) => {
        console.error('Unable to refresh shared court availability.', refreshError);
        if (active) setBookingError('Court availability could not be refreshed. Please try again.');
      });
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [user.id]);

  const feeSummary = venueSettings.feePayer === 'venue'
    ? 'Convenience fee covered by venue'
    : venueSettings.feePlan === 'perBooking'
      ? 'Convenience fee ₱18 per booking'
      : 'Convenience fee ₱5 per completed 3 hours (under 3h: no fee)';
  const selectedCourtSettings = courts.find((court) => court.name === selectedCourt);
  const selectedCourtSchedule = selectedCourtSettings
    ? getCourtScheduleForDate(selectedCourtSettings, selectedDate)
    : null;
  useEffect(() => {
    if (!selectedHours.length || !selectedCourtSettings) return;
    if (!selectedHours.some((hour) => !isCourtSlotWithinSchedule(selectedCourtSettings, selectedDate, hour))) return;
    setSelectedHours([]);
    setCheckoutOpen(false);
    setBookingError('The selected time is no longer available because court hours changed. Please choose another time.');
  }, [selectedCourtSettings, selectedDate, selectedHours]);
  const sortedSelectedHours = [...selectedHours].sort((first, second) => slotOrder(first) - slotOrder(second));
  const firstSelectedHour = sortedSelectedHours[0];
  const lastSelectedHour = sortedSelectedHours[sortedSelectedHours.length - 1];
  const selectedTime = firstSelectedHour === undefined || lastSelectedHour === undefined
    ? ''
    : `${formatTime(firstSelectedHour)} – ${formatTime(lastSelectedHour + 1)}`;
  const selectedDuration = selectedHours.length;
  const selectedRegularSubtotal = selectedCourtSettings
    ? calculateCourtSubtotal(selectedCourtSettings, sortedSelectedHours, 'Regular')
    : 0;
  const selectedMemberSubtotal = selectedCourtSettings
    ? calculateCourtSubtotal(selectedCourtSettings, sortedSelectedHours, 'Member')
    : 0;
  const selectedSubtotal = isLoyaltyMember ? selectedMemberSubtotal : selectedRegularSubtotal;
  const getSlotDate = () => selectedDate;
  const isSlotClosedForSpecialDate = useCallback((hour: number) => {
    const dateKey = formatLocalDateKey(selectedDate);
    return isSpecialDateSlotClosed(
      findSpecialDateOverride(dateKey, specialDateOverrides),
      hour,
    );
  }, [selectedDate, specialDateOverrides]);
  const selectedDateOverride = findSpecialDateOverride(formatLocalDateKey(selectedDate), specialDateOverrides);
  useEffect(() => {
    if (!selectedHours.some((hour) => isSlotClosedForSpecialDate(hour))) return;
    setSelectedHours([]);
    setCheckoutOpen(false);
    setBookingError('A selected time was closed by the venue. Please choose another time.');
  }, [isSlotClosedForSpecialDate, selectedHours]);
  const getSlotBookingStatus = (court: Court, hour: number) => {
    const slotDate = formatDate(getSlotDate());
    const slotTime = getSlotTime(hour);
    const matchingBookings = bookings.filter((booking) =>
      booking.status !== 'Cancelled'
      && booking.court === court.name
      && booking.date === slotDate
      && timeRangesOverlap(booking.time, slotTime));
    if (matchingBookings.some((booking) => booking.status === 'Confirmed')) return 'Confirmed';
    if (matchingBookings.some((booking) => booking.status === 'Pending')) return 'Pending';
    return null;
  };
  const isSlotHeld = (court: Court, hour: number) => {
    const slotDate = formatDate(getSlotDate());
    const slotTime = getSlotTime(hour);
    return bookingHolds.some((hold) =>
      hold.id !== holdId
      && hold.court === court.name
      && hold.date === slotDate
      && hold.expiresAt > Date.now()
      && timeRangesOverlap(hold.time, slotTime));
  };
  const isSlotBooked = (court: Court, hour: number) =>
    getSlotBookingStatus(court, hour) !== null || isSlotHeld(court, hour);
  const isSlotInPast = (hour: number) => {
    const slotDate = getSlotDate();
    if (slotDate.toDateString() !== today.toDateString()) return false;
    return hour <= new Date().getHours();
  };
  const getOpenSlots = (court: Court) =>
    CUSTOMER_BOOKING_HOURS
      .filter((hour) => isCourtSlotWithinSchedule(court, selectedDate, hour)
        && !isSlotBooked(court, hour)
        && !isSlotInPast(hour)
        && !isSlotClosedForSpecialDate(hour)).length;
  const handleHoldChange = useCallback(async (hold: CustomerBookingHold | null) => {
    if (!supabaseCustomer) return false;
    try {
      if (!hold) {
        await releaseCustomerBookingHold(supabaseCustomer, holdId);
        setBookingHolds((current) => current.filter((item) => item.id !== holdId));
        return true;
      }

      const [startText, endText] = hold.time.split(/\s+[–-]\s+/);
      const startHour = startText ? hourFromTime(startText) : null;
      let endHour = endText ? hourFromTime(endText) : null;
      if (startHour === null || endHour === null) throw new Error('The selected booking time is invalid.');
      if (endHour <= startHour) endHour = 24;
      const toDatabaseTime = (hour: number) => hour === 24 ? '24:00' : `${String(hour).padStart(2, '0')}:00`;
      const expiresAt = await createCustomerBookingHold(supabaseCustomer, {
        id: hold.id,
        court: hold.court,
        date: formatInputDate(selectedDate),
        startTime: toDatabaseTime(startHour),
        endTime: toDatabaseTime(endHour),
      });
      setBookingHolds((current) => [...current.filter((item) => item.id !== holdId), {
        ...hold,
        date: formatDate(selectedDate),
        expiresAt: new Date(expiresAt).getTime(),
      }]);
      return true;
    } catch (error) {
      console.error('Unable to update the shared court-time hold.', error);
      setBookingError(error instanceof Error ? error.message : 'Your selected slot could not be held. Please try again.');
      return false;
    }
  }, [holdId, selectedDate]);
  const selectSlot = (court: Court, hour: number) => {
    setBookingError('');
    setConfirmedReference('');
    if (selectedCourt !== court.name) {
      setSelectedCourt(court.name);
      setSelectedHours([hour]);
      return;
    }
    if (selectedHours.includes(hour)) {
      const sorted = [...selectedHours].sort((first, second) => slotOrder(first) - slotOrder(second));
      setSelectedHours(sorted.length <= 1 || sorted[0] === hour || sorted[sorted.length - 1] === hour
        ? sorted.filter((selected) => selected !== hour)
        : []);
      return;
    }
    if (selectedHours.length === 0) {
      setSelectedHours([hour]);
      return;
    }
    const position = slotOrder(hour);
    const first = Math.min(...selectedHours.map(slotOrder));
    const last = Math.max(...selectedHours.map(slotOrder));
    if (position === first - 1 || position === last + 1) {
      setSelectedHours([...selectedHours, hour]);
    } else {
      setBookingError('Choose consecutive time slots for one booking.');
    }
  };

  const handleShare = async () => {
    const url = new URL('/court/court', window.location.origin).toString();
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      console.error('Unable to copy the booking link.', error);
      setBookingError('Could not copy the booking link. Please copy it from your browser address bar.');
    }
  };

  const handleBookingComplete = async (booking: CustomerBookingRecord) => {
    try {
      if (!supabaseCustomer) throw new Error('Customer booking is not configured. Please contact the venue.');
      const currentCourt = courts.find((court) => court.name === booking.court);
      if (!currentCourt || sortedSelectedHours.some((hour) => !isCourtSlotWithinSchedule(currentCourt, selectedDate, hour))) {
        setSelectedHours([]);
        setCheckoutOpen(false);
        setBookingError('Court hours were updated during checkout. Please choose another time.');
        return false;
      }
      const currentCustomerType = findActiveCustomerLoyaltyMember(
        user.id,
        profilePhone,
        user.email || '',
        loyaltyMembers,
      ) ? 'Member' : 'Regular';
      if (booking.customerType !== currentCustomerType) {
        setBookingError('Your loyalty membership status changed. Please review the updated price and book again.');
        return false;
      }
      const latestSubtotal = calculateCourtSubtotal(currentCourt, sortedSelectedHours, currentCustomerType);
      const submittedSubtotal = Number(booking.amount.replace(/[^\d.]/g, ''));
      if (latestSubtotal !== submittedSubtotal) {
        setSelectedHours([]);
        setCheckoutOpen(false);
        setBookingError('Court rates changed during checkout. Please review the updated price and book again.');
        return false;
      }
      const bookingToSave: CustomerBookingRecord = { ...booking, userId: user.id, customerType: currentCustomerType };
      const newlyClosed = sortedSelectedHours.some((hour) => isSpecialDateSlotClosed(
        findSpecialDateOverride(formatLocalDateKey(getSlotDate()), specialDateOverrides),
        hour,
      ));
      if (newlyClosed) {
        setSelectedHours([]);
        setCheckoutOpen(false);
        setBookingError('The selected time was closed by the venue. Please choose another time.');
        return false;
      }
      const startHour = sortedSelectedHours[0];
      const endHour = sortedSelectedHours[sortedSelectedHours.length - 1] + 1;
      const toDatabaseTime = (hour: number) => hour === 24 ? '24:00' : `${String(hour).padStart(2, '0')}:00`;
      const saved = await submitCustomerBooking(
        supabaseCustomer,
        user.id,
        holdId,
        {
          ...bookingToSave,
          bookingDate: formatInputDate(selectedDate),
          startTime: toDatabaseTime(startHour),
          endTime: toDatabaseTime(endHour),
        },
        booking.proofImage,
      );
      const savedBooking: StoredBooking = {
        ...bookingToSave,
        amount: typeof saved.amount === 'string' ? saved.amount : bookingToSave.amount,
        customerType: saved.customerType === 'Member' ? 'Member' : 'Regular',
        status: 'Pending',
        proofImage: typeof saved.proofImage === 'string' ? saved.proofImage : '',
      };
      setBookings((current) => [savedBooking, ...current]);
      setBookingHolds((current) => current.filter((item) => item.id !== holdId));
      setConfirmedReference(booking.reference);
      return true;
    } catch (error) {
      console.error('Unable to save the customer booking.', error);
      setBookingError(error instanceof Error ? error.message : 'Your booking could not be saved. Please try again.');
      return false;
    }
  };

  return (
    <div className="customer-booking-page">
      <header className="customer-header">
        <a className="customer-brand" href="/explore" aria-label="Match Point Explore">
          <img src="/match-point-logo.jpg" alt="" />
          <span>Match <span>Point</span></span>
        </a>
        <nav className="customer-nav" aria-label="Customer navigation">
          <a href="/explore">Explore</a>
          <a href="/open-plays">Open Plays</a>
          <a href="/my-bookings">My Bookings</a>
          <CustomerLoyaltyNavLink />
        </nav>
        <CustomerProfileLink />
      </header>

      <main className="customer-page-content">
        <a className="customer-back-link" href="/explore"><ArrowLeft size={15} /> Back to Explore</a>

        <section className="customer-venue-layout" id="venue">
          <div className="customer-gallery">
            <div className="customer-main-photo">
              <img src={courts.find((court) => court.name === galleryCourt)?.image || '/court-1.jpg'} alt={`${galleryCourt} at ${venueSettings.venueName}`} />
              <button className="customer-share-button" aria-label="Copy booking link" onClick={handleShare}>
                {copied ? <Check size={18} /> : <Share2 size={18} />}
              </button>
              <span className="customer-photo-count">▣ 1 / {courts.length}</span>
              <span className="customer-photo-label">{galleryCourt}</span>
            </div>
            <div className="customer-gallery-thumbnails">
              {courts.map((court) => (
                <button key={court.name} className={galleryCourt === court.name ? 'active' : ''} onClick={() => setGalleryCourt(court.name)}>
                  <img src={court.image || '/court-1.jpg'} alt="" />
                  <span>{court.name}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="customer-venue-details">
            <span className="customer-availability"><i /> Available</span>
            <h1>{venueSettings.venueName} <ShieldCheck size={20} /></h1>
            <p className="customer-address"><MapPin size={15} /> {venueSettings.address}</p>
            {venueSettings.description && <p className="customer-description">{venueSettings.description}</p>}
            <div className="customer-court-count"><Users size={18} /><strong>{courts.length} courts<small>available</small></strong></div>
            <div className="customer-info-cards">
              {venueSettings.phone && <div><span><Phone size={17} /></span><strong>{venueSettings.phone}<small>Call the venue</small></strong></div>}
              <div className={selectedDateOverride ? 'special-date-closed' : ''}><span><Clock3 size={17} /></span><strong>
                {selectedDateOverride?.closedAllDay ? 'Closed' : selectedDateOverride ? 'Special hours' : 'Court hours'}
                <small>{selectedDateOverride
                  ? selectedDateOverride.closedAllDay
                    ? `Closed ${formatDate(selectedDate)}`
                    : `Closed ${selectedDateOverride.start} – ${selectedDateOverride.end}`
                  : selectedCourtSchedule
                    ? `${formatCourtScheduleTime(selectedCourtSchedule.start)} – ${formatCourtScheduleTime(selectedCourtSchedule.end)}`
                    : 'Hours unavailable'}</small>
              </strong></div>
              <div><span><CalendarDays size={17} /></span><strong>{feeSummary}<small>{venueSettings.feePayer === 'venue' ? 'Covered by the venue.' : 'Added to your total at checkout.'}</small></strong></div>
            </div>
          </div>
        </section>

        <section className="customer-booking-section" id="booking">
          <div className="customer-booking-heading">
            <div>
              <h2>Book Now</h2>
              <p>{formatDate(selectedDate)} — select your preferred time slots below.</p>
            </div>
            <div className="customer-calendar-control">
              <button className="customer-calendar-button" onClick={() => document.querySelector<HTMLInputElement>('#customer-date-picker')?.showPicker()}>
                <CalendarDays size={14} /> Select a date
              </button>
              <input
                id="customer-date-picker"
                className="customer-date-picker"
                type="date"
                min={formatInputDate(today)}
                value={formatInputDate(selectedDate)}
                onChange={(event) => {
                  if (!event.target.value) return;
                  selectDate(new Date(`${event.target.value}T00:00:00`));
                }}
              />
            </div>
          </div>
          <div className="customer-date-heading">
            <strong>Pick a date</strong>
            <div className="customer-date-arrows">
              <button aria-label="Previous dates" onClick={() => {
                const previousDate = new Date(selectedDate);
                previousDate.setDate(previousDate.getDate() - 1);
                if (previousDate >= today) selectDate(previousDate);
              }}><ChevronLeft size={16} /></button>
              <button aria-label="Next dates" onClick={() => {
                const nextDate = new Date(selectedDate);
                nextDate.setDate(nextDate.getDate() + 1);
                selectDate(nextDate);
              }}><ChevronRight size={16} /></button>
            </div>
          </div>
          <div className="customer-date-strip" ref={dateStripRef}>
            {dates.map((date) => (
              <button key={date.toISOString()} className={date.toDateString() === selectedDate.toDateString() ? 'selected' : ''} onClick={() => selectDate(date)} aria-pressed={date.toDateString() === selectedDate.toDateString()}>
                <small>{date.toDateString() === today.toDateString() ? 'TODAY' : date.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase()}</small>
                <strong>{date.getDate()}</strong>
                <span>{date.toLocaleDateString('en-US', { month: 'short' }).toUpperCase()}</span>
              </button>
            ))}
          </div>

          <div className="customer-schedule-scroll">
            <table className="customer-schedule">
              <thead>
                <tr>
                  <th>TIME</th>
                  {courts.map((court) => (
                    <th key={court.name} className={selectedCourt === court.name ? 'selected-court' : ''}>
                      <span className="customer-court-icon"><Users size={12} /></span>
                      <button onClick={() => { setSelectedCourt(court.name); setSelectedHours([]); }}>{court.name}</button>
                      <small>{getOpenSlots(court)} open</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {CUSTOMER_BOOKING_HOURS.filter((hour) => courts.some((court) => isCourtSlotWithinSchedule(court, selectedDate, hour))).map((hour) => (
                  <tr key={hour}>
                    <th><strong>{formatTime(hour)}</strong><small>{formatTime(hour + 1)}</small></th>
                    {courts.map((court) => {
                      const bookingStatus = getSlotBookingStatus(court, hour);
                      const held = bookingStatus === null && isSlotHeld(court, hour);
                      const courtScheduleClosed = !isCourtSlotWithinSchedule(court, selectedDate, hour);
                      const specialDateClosed = isSlotClosedForSpecialDate(hour);
                      const inPast = isSlotInPast(hour);
                      const unavailable = bookingStatus !== null || held || courtScheduleClosed || specialDateClosed || inPast;
                      const selected = selectedCourt === court.name && selectedHours.includes(hour);
                      const statusLabel = bookingStatus === 'Confirmed'
                        ? 'Booked'
                        : bookingStatus === 'Pending'
                          ? 'Pending'
                          : held
                            ? 'Held'
                            : courtScheduleClosed || specialDateClosed || inPast
                              ? 'Closed'
                              : 'Open';
                      return (
                        <td key={court.name}>
                          <button
                            className={`customer-time-slot${selected ? ' selected' : ''}${bookingStatus === 'Pending' ? ' pending' : ''}${bookingStatus === 'Confirmed' || held || specialDateClosed ? ' booked' : ''}`}
                            disabled={unavailable}
                            onClick={() => selectSlot(court, hour)}
                          >
                            <small>{getSlotTime(hour)}</small><strong>₱{getCourtHourlyRate(court, hour, isLoyaltyMember ? 'Member' : 'Regular').toLocaleString('en-PH')}</strong><span>{statusLabel}</span>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {dataLoading && <p className="customer-inline-error" role="status">Loading court availability…</p>}
          {bookingError && !checkoutOpen && <p className="customer-inline-error" role="alert">{bookingError}</p>}
          {confirmedReference && <div className="customer-booking-success"><Check size={18} /><span><strong>Request received</strong>Your booking is pending venue confirmation. Reference: {confirmedReference}</span><button aria-label="Dismiss confirmation" onClick={() => setConfirmedReference('')}><X size={15} /></button></div>}
          {selectedHours.length > 0 && (
            <div className="customer-selection-bar">
              <div><strong>{selectedCourt} · {selectedDuration} {selectedDuration === 1 ? 'hour' : 'hours'}</strong><span>{formatDate(getSlotDate())} · {selectedTime}</span></div>
              <strong>₱{selectedSubtotal.toLocaleString('en-PH')}</strong>
              <button onClick={() => { setBookingError(''); setCheckoutOpen(true); }}>Continue booking <ChevronRight size={16} /></button>
            </div>
          )}
        </section>
      </main>

      {checkoutOpen && firstSelectedHour !== undefined && lastSelectedHour !== undefined && (
        <BookingCheckout
          initialCustomer={initialCustomer}
          court={selectedCourt}
          date={formatDate(getSlotDate())}
          referenceDate={getSlotDate()}
          time={selectedTime}
          durationHours={selectedDuration}
          regularSubtotal={selectedRegularSubtotal}
          memberSubtotal={selectedMemberSubtotal}
          feePlan={venueSettings.feePlan}
          feePayer={venueSettings.feePayer}
          holdMinutes={venueSettings.holdMinutes}
          paymentMethods={venueSettings.paymentMethods}
          loyaltyMembers={loyaltyMembers}
          holdId={holdId}
          onHoldChange={handleHoldChange}
          onClose={() => {
            setCheckoutOpen(false);
            setSelectedHours([]);
          }}
          onComplete={handleBookingComplete}
        />
      )}
    </div>
  );
}

export default CustomerBookingPage;
