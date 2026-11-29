import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  CircleCheck,
  Clock3,
  Phone,
  Sparkles,
  Ticket,
  Trophy,
  UserRound,
} from 'lucide-react';
import {
  DEFAULT_LOYALTY_PROGRAM_SETTINGS,
  CustomerLoyaltyMember,
  bookingHasFinished,
  findCustomerLoyaltyMember,
  formatLoyaltyAmount,
  isLoyaltyPromoOpen,
  isActiveCustomerLoyaltyMember,
  LOYALTY_HOURLY_DISCOUNT,
  normalizeLoyaltyPhone,
} from './customerLoyalty';
import CustomerLoyaltyNavLink from './CustomerLoyaltyNavLink';
import CustomerProfileLink from './CustomerProfileLink';
import ManualPaymentPanel from './ManualPaymentPanel';
import PhysicalCardClaim from './PhysicalCardClaim';
import type { PaymentMethod } from './paymentMethods';
import {
  loadCustomerLoyaltyData,
  loadPublicPaymentMethods,
  submitCustomerPaymentProof,
  startCustomerProductCheckout,
} from './supabaseData';
import { isSupabaseConfigured, supabaseCustomer } from './supabaseClient';
import { useCustomerSession } from './useCustomerSession';
import './CustomerLoyaltyPage.css';

type LoyaltyBooking = {
  customer: string;
  email?: string;
  phone?: string;
  duration?: string;
  time?: string;
  date: string;
  customerType: 'Member' | 'Regular';
  status: 'Pending' | 'Confirmed' | 'Cancelled';
};

const formatDate = (value: string) => {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const getConfirmedStamps = (member: CustomerLoyaltyMember, bookings: LoyaltyBooking[], now: number) => {
  const phone = normalizeLoyaltyPhone(member.phone);
  const email = member.email.trim().toLowerCase();
  const startedAt = new Date(member.startedAt);
  startedAt.setHours(0, 0, 0, 0);
  const validUntil = new Date(member.validUntil);
  validUntil.setHours(23, 59, 59, 999);

  return bookings.reduce((stamps, booking) => {
    if (booking.status !== 'Confirmed' || booking.customerType !== 'Member') return stamps;
    const phoneMatches = phone && booking.phone && normalizeLoyaltyPhone(booking.phone) === phone;
    const emailMatches = email && booking.email && booking.email.trim().toLowerCase() === email;
    if (!phoneMatches && !emailMatches) return stamps;

    const bookingDate = new Date(booking.date);
    if (Number.isNaN(bookingDate.getTime())) return stamps;
    bookingDate.setHours(0, 0, 0, 0);
    if (bookingDate < startedAt || bookingDate > validUntil) return stamps;
    if (!booking.time || !bookingHasFinished(booking.date, booking.time, now)) return stamps;
    const hours = Number(booking.duration?.match(/\((\d+(?:\.\d+)?)h\)/)?.[1] || 0);
    return stamps + Math.floor(hours / 3);
  }, 0);
};

function CustomerLoyaltyPage() {
  const { session, loading: sessionLoading } = useCustomerSession();
  const [members, setMembers] = useState<CustomerLoyaltyMember[]>([]);
  const [bookings, setBookings] = useState<LoyaltyBooking[]>([]);
  const [member, setMember] = useState<CustomerLoyaltyMember | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [programSettings, setProgramSettings] = useState(DEFAULT_LOYALTY_PROGRAM_SETTINGS);
  const programSettingsRef = useRef(programSettings);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [dataError, setDataError] = useState('');
  const [saving, setSaving] = useState(false);
  const [submittingProof, setSubmittingProof] = useState(false);
  const [now, setNow] = useState(Date.now);
  const totalStamps = useMemo(() => member ? getConfirmedStamps(member, bookings, now) : 0, [bookings, member, now]);
  const cardStamps = totalStamps % 10;
  const membershipActive = member ? isActiveCustomerLoyaltyMember(member) : false;
  const promoOpen = isLoyaltyPromoOpen(programSettings, new Date(now));
  const promoStartsLater = `${new Date(now).getFullYear()}-${String(new Date(now).getMonth() + 1).padStart(2, '0')}-${String(new Date(now).getDate()).padStart(2, '0')}` < programSettings.promoStartDate;

  const refreshData = useCallback(async () => {
    if (!session || !supabaseCustomer) return;
    try {
      const [data, methods] = await Promise.all([
        loadCustomerLoyaltyData(supabaseCustomer, session.user.id),
        loadPublicPaymentMethods(supabaseCustomer),
      ]);
      setMembers(data.members);
      setBookings(data.bookings.map((item) => ({
        customer: typeof item.customer === 'string' ? item.customer : '',
        email: typeof item.email === 'string' ? item.email : '',
        phone: typeof item.phone === 'string' ? item.phone : '',
        duration: typeof item.duration === 'string' ? item.duration : '',
        time: typeof item.time === 'string' ? item.time : '',
        date: typeof item.bookingDate === 'string' ? item.bookingDate : typeof item.date === 'string' ? item.date : '',
        customerType: item.customerType === 'Member' ? 'Member' : 'Regular',
        status: item.status === 'Confirmed' ? 'Confirmed' : item.status === 'Cancelled' ? 'Cancelled' : 'Pending',
      })));
      setPaymentMethods(methods);
      if (JSON.stringify(programSettingsRef.current) !== JSON.stringify(data.programSettings)) {
        programSettingsRef.current = data.programSettings;
        setProgramSettings(data.programSettings);
      }
      setDataError('');
    } catch (loadError) {
      console.error('Unable to load shared loyalty information.', loadError);
      setDataError(loadError instanceof Error ? loadError.message : 'Loyalty information could not be loaded.');
    }
  }, [session]);

  useEffect(() => {
    document.title = 'Loyalty Card | Match Point';
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (sessionLoading) return;
    if (!isSupabaseConfigured || !supabaseCustomer) {
      setDataError('The shared customer database is not configured.');
      return;
    }
    if (!session) {
      setMember(null);
      return;
    }
    void refreshData();
    const timer = window.setInterval(() => { void refreshData(); }, 15000);
    return () => window.clearInterval(timer);
  }, [refreshData, session, sessionLoading]);

  useEffect(() => {
    if (sessionLoading) return;
    if (!session) {
      setMember(null);
      return;
    }

    const metadataPhone = session.user.user_metadata.phone;
    const customerPhone = typeof metadataPhone === 'string' ? metadataPhone : '';
    const matchingMember = findCustomerLoyaltyMember(
      customerPhone,
      session.user.email || '',
      session.user.id,
      members,
    );
    setMember(matchingMember || null);
    if (!matchingMember) return;
    setName((current) => current || matchingMember.name);
    setPhone((current) => current || customerPhone);
    setEmail((current) => current || session.user.email || '');

  }, [session, sessionLoading, members]);

  const enroll = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sessionLoading) return;
    if (!session) {
      window.location.assign(`/customer-login?next=${encodeURIComponent(window.location.pathname)}`);
      return;
    }
    if (!supabaseCustomer) {
      setError('The shared customer database is not configured.');
      return;
    }
    setNotice('');
    setError('');
    let latestData: Awaited<ReturnType<typeof loadCustomerLoyaltyData>>;
    try {
      latestData = await loadCustomerLoyaltyData(supabaseCustomer, session.user.id);
    } catch (loadError) {
      console.error('Unable to verify the current membership offer.', loadError);
      setError(loadError instanceof Error ? loadError.message : 'The membership offer could not be verified.');
      return;
    }
    const currentProgramSettings = latestData.programSettings;
    if (JSON.stringify(programSettings) !== JSON.stringify(currentProgramSettings)) {
      programSettingsRef.current = currentProgramSettings;
      setProgramSettings(currentProgramSettings);
      setError('The membership offer changed. Review the current amount and try again.');
      return;
    }
    setProgramSettings(currentProgramSettings);
    if (!isLoyaltyPromoOpen(currentProgramSettings)) {
      const today = new Date();
      const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      setError(todayKey < currentProgramSettings.promoStartDate
        ? `The membership offer opens on ${formatDate(currentProgramSettings.promoStartDate)}.`
        : `The membership offer ended on ${formatDate(currentProgramSettings.promoEndDate)}.`);
      return;
    }
    const existing = findCustomerLoyaltyMember(phone, email, session.user.id, latestData.members);
    if (existing && isActiveCustomerLoyaltyMember(existing)) {
      setMember(existing);
      setNotice('Your membership is already active.');
      return;
    }
    if (existing?.membershipStatus === 'PendingReview' || existing?.membershipStatus === 'ApprovedForPayment') {
      setMember(existing);
      setNotice(existing.membershipStatus === 'PendingReview'
        ? 'Your request is waiting for venue approval. No payment has been taken.'
        : 'Your request has been approved. Complete payment from this page or My Bookings.');
      return;
    }

    setSaving(true);
    try {
      const request = await startCustomerProductCheckout(
        supabaseCustomer,
        'loyalty_membership',
        null,
        { name: name.trim(), phone: phone.trim(), email: email.trim() },
        Math.round(currentProgramSettings.membershipFee * 100),
      );
      await refreshData();
      setNotice(`Request ${request.requestReference} submitted. No payment has been taken.`);
    } catch (saveError) {
      console.error('Unable to submit the loyalty membership request.', saveError);
      await refreshData();
      setError(saveError instanceof Error ? saveError.message : 'Your membership request could not be submitted. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const submitMembershipProof = async (method: PaymentMethod, reference: string, proof: File) => {
    if (!member?.paymentAttemptId || !supabaseCustomer) return;
    setSubmittingProof(true);
    setError('');
    try {
      await submitCustomerPaymentProof(
        supabaseCustomer,
        'loyalty_membership',
        member.paymentAttemptId,
        method.label,
        reference,
        proof,
      );
      await refreshData();
      setNotice('Payment proof submitted. The venue will confirm after checking its account.');
    } catch (paymentError) {
      console.error('Unable to submit loyalty payment proof.', paymentError);
      setError(paymentError instanceof Error ? paymentError.message : 'Payment proof could not be submitted.');
    } finally {
      setSubmittingProof(false);
    }
  };

  const switchMember = () => {
    setMember(null);
    setNotice('');
    setError('');
  };

  return (
    <div className="customer-loyalty-page">
      <header className="customer-header">
        <a className="customer-brand" href="/explore" aria-label="Match Point Explore">
          <img src="/match-point-logo.jpg" alt="" />
          <span>Match <span>Point</span></span>
        </a>
        <nav className="customer-nav" aria-label="Customer navigation">
          <a href="/explore">Explore</a>
          <a href="/open-plays">Open Plays</a>
          <a href="/my-bookings">My Bookings</a>
          <CustomerLoyaltyNavLink active />
        </nav>
        <CustomerProfileLink />
      </header>

      <main className="customer-loyalty-content">
        <a className="customer-loyalty-back" href="/explore"><ArrowLeft size={15} /> Back</a>
        {dataError && <p className="customer-loyalty-error" role="alert">{dataError}</p>}
        <section className="customer-loyalty-heading">
          <div><span className="customer-loyalty-kicker"><Sparkles size={13} /> FOUNDING MEMBER REWARDS</span><h1>Play more and save more.</h1><p>Join the Match Point loyalty program for ₱{formatLoyaltyAmount(programSettings.membershipFee)}, save up to ₱{LOYALTY_HOURLY_DISCOUNT} per booked hour, and earn free play rewards.</p></div>
          {!membershipActive && <span className="customer-loyalty-free">₱{formatLoyaltyAmount(programSettings.membershipFee)} · {programSettings.membershipMonths} MONTHS</span>}
        </section>

        <div className="customer-loyalty-layout">
          <section className="customer-loyalty-main">
            {member?.membershipStatus === 'Active' && !membershipActive && <p className="customer-loyalty-error" role="status">Your previous membership and any unclaimed rewards expired on {formatDate(member.validUntil)}.</p>}
            {member && membershipActive ? (
              <>
                <div className="customer-loyalty-card">
                  <div className="customer-loyalty-card-info">
                    <img src="/match-point-logo.jpg" alt="Match Point" />
                    <span className="customer-loyalty-script">Loyalty</span>
                    <strong className="customer-loyalty-card-word">CARD</strong>
                    <span className="customer-loyalty-card-name"><small>PLAYER NAME</small><strong>{member.name}</strong></span>
                    <span className="customer-loyalty-card-phone"><small>CONTACT NUMBER</small><strong>{member.phone}</strong></span>
                    <span className="customer-loyalty-card-dates"><span><small>DATE STARTED</small><strong>{formatDate(member.startedAt)}</strong></span><span><small>VALID UNTIL</small><strong>{formatDate(member.validUntil)}</strong></span></span>
                  </div>
                  <div className="customer-loyalty-card-rewards">
                    <span className="customer-loyalty-reward-kicker">PLAY 10 TIMES</span>
                    <strong>Get 1 hour<br />free play</strong>
                    <small>1 stamp for every paid<br />3-hour court play</small>
                    <div className="customer-loyalty-stamps">
                      {Array.from({ length: 10 }, (_, index) => <span key={index} className={`${index < cardStamps ? 'earned' : ''}${index === 9 ? ' reward-stamp' : ''}`} aria-label={`Stamp ${index + 1}${index < cardStamps ? ' earned' : ' not earned'}`}><i>{index < cardStamps ? <Check size={18} /> : index === 9 ? <Trophy size={17} /> : ''}</i></span>)}
                    </div>
                    <span className="customer-loyalty-card-count">{cardStamps}/10 stamps</span>
                  </div>
                </div>
                <div className="customer-loyalty-progress-panel">
                  <div className="customer-loyalty-progress-copy"><span><CircleCheck size={17} /> MEMBER CARD ACTIVE</span><strong>{cardStamps} of 10 stamps collected</strong><small>{`${10 - cardStamps} more ${10 - cardStamps === 1 ? 'stamp' : 'stamps'} until your next free hour.`}</small></div>
                  <div className="customer-loyalty-progress-track"><span style={{ width: `${cardStamps * 10}%` }} /></div>
                  <div className="customer-loyalty-meta"><span><CalendarDays size={14} /> Member since <strong>{formatDate(member.startedAt)}</strong></span><span><Clock3 size={14} /> Valid until <strong>{formatDate(member.validUntil)}</strong></span><span><Trophy size={14} /> Free hours earned <strong>{Math.floor(totalStamps / 10)}</strong></span></div>
                </div>
                {notice && <p className="customer-loyalty-success"><Check size={15} /> {notice}</p>}
                <button className="customer-loyalty-switch" onClick={switchMember}>Look up another member card</button>
              </>
            ) : member?.membershipStatus === 'PendingReview' ? (
              <section className="customer-loyalty-progress-panel customer-loyalty-payment-pending" role="status">
                <span><Clock3 size={18} /> REQUEST UNDER REVIEW</span>
                <h2>Membership pending approval</h2>
                <p>{member.paymentStatus === 'PaymentExpired'
                  ? 'Your payment window expired. Contact the venue to ask for a new approval before paying.'
                  : member.paymentAttemptId
                    ? `No payment has been taken. If approved, you will be asked to pay ₱${formatLoyaltyAmount(member.expectedPaymentAmount ?? programSettings.membershipFee)} for ${member.membershipDurationMonths ?? programSettings.membershipMonths}.`
                  : member.paymentStatus === 'Paid'
                  ? `Your exact ₱${formatLoyaltyAmount(member.expectedPaymentAmount ?? programSettings.membershipFee)} GCash payment was confirmed by PayMongo. The venue will review your membership and activate it for ${member.membershipDurationMonths ?? programSettings.membershipMonths} months.`
                  : member.paymentStatus === 'NotRequired'
                    ? 'The venue is checking your loyalty card photo. Your ₱50 per hour discount starts as soon as it is verified.'
                    : 'Your legacy payment request is pending manual verification by the venue.'}</p>
                {member.paymentReference && <small>Payment reference: <strong>{member.paymentReference}</strong></small>}
                {member.paymentSubmittedAt && <small>Submitted: {formatDate(member.paymentSubmittedAt)}</small>}
                {member.refundStatus === 'submitting' || member.refundStatus === 'processing'
                  ? <small>Your refund is processing.</small>
                  : member.refundStatus === 'failed' || member.refundStatus === 'review_required'
                    ? <small role="alert">Your refund needs attention. Contact the venue with your payment reference.</small>
                    : null}
              </section>
            ) : member?.membershipStatus === 'ApprovedForPayment' ? (
              <section className="customer-loyalty-progress-panel customer-loyalty-payment-pending" role="status">
                <span><Check size={18} /> {member.paymentStatus === 'PaymentSubmitted' ? 'PAYMENT PROOF SUBMITTED' : 'APPROVED · PAYMENT REQUIRED'}</span>
                <h2>Your membership request is approved</h2>
                <p>{member.paymentStatus === 'PaymentExpired'
                  ? 'Your 24-hour payment window expired. Contact the venue to ask for a new approval before sending payment.'
                  : member.paymentStatus === 'PaymentSubmitted'
                    ? 'Your proof was submitted. The venue will verify the transfer in its account before activating your membership.'
                    : `Send ₱${formatLoyaltyAmount(member.expectedPaymentAmount ?? programSettings.membershipFee)} using the venue payment details below, then upload proof within 24 hours.`}</p>
                {member.paymentStatus !== 'PaymentExpired' && member.paymentStatus !== 'PaymentSubmitted' && (
                  <ManualPaymentPanel
                    methods={paymentMethods}
                    amountCents={Math.round((member.expectedPaymentAmount ?? programSettings.membershipFee) * 100)}
                    expiresAt={member.paymentExpiresAt}
                    rejectedReason={member.paymentProofRejectedReason}
                    submitting={submittingProof}
                    error={error}
                    onSubmit={(method, reference, proof) => { void submitMembershipProof(method, reference, proof); }}
                  />
                )}
                {error && <p className="customer-loyalty-error" role="alert">{error}</p>}
              </section>
            ) : promoOpen ? (
              <section className="customer-loyalty-enroll">
                <div className="customer-loyalty-enroll-icon"><Ticket size={21} /></div>
                <h2>{member ? 'Activate your paid membership' : 'Become a founding member'}</h2>
                <p>Membership costs ₱{formatLoyaltyAmount(programSettings.membershipFee)} for {programSettings.membershipMonths} months. The venue reviews your request before any payment is taken.</p>
                {member?.membershipStatus === 'Rejected' && <p className="customer-loyalty-error" role="alert">{member.refundStatus === 'succeeded'
                  ? 'Your previous membership payment was refunded.'
                  : member.refundStatus === 'manual_required'
                    ? 'Your request was not approved. If you sent payment directly, contact the venue to verify the transfer and arrange any manual refund.'
                    : 'Your previous membership request was not approved. Contact the venue if you need help with its refund.'}</p>}
                {member && !member.membershipStatus && <p className="customer-loyalty-error" role="status">Existing memberships now require verified payment to remain active. Submit payment to activate the new 3-month membership.</p>}
                <form onSubmit={enroll}>
                  <label><span><UserRound size={14} /> Player name</span><input required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Enter your full name" /></label>
                  <label><span><Phone size={14} /> Contact number</span><input required type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="09xx xxx xxxx" /></label>
                  <label><span>Email <small>(optional, for card lookup)</small></span><input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
                  <div className="customer-loyalty-payment">
                    <strong>Amount due if approved: ₱{formatLoyaltyAmount(programSettings.membershipFee)}</strong>
                    <span>No payment is taken until the venue approves your request.</span>
                  </div>
                  <label className="customer-loyalty-terms-check"><input required type="checkbox" checked={acceptedTerms} onChange={(event) => setAcceptedTerms(event.target.checked)} /><span>I agree to the loyalty card terms and conditions.</span></label>
                  {error && <p className="customer-loyalty-error">{error}</p>}
                  {notice && <p className="customer-loyalty-success"><Check size={15} /> {notice}</p>}
                  <button type="submit" className="customer-loyalty-submit" disabled={sessionLoading || saving}>
                    {sessionLoading ? 'Checking sign-in…' : saving ? 'Submitting request…' : 'Submit membership request'} <CircleCheck size={16} />
                  </button>
                </form>
              </section>
            ) : (
              <section className="customer-loyalty-enroll customer-loyalty-offer-ended" role="status">
                <div className="customer-loyalty-enroll-icon"><Clock3 size={21} /></div>
                <h2>{promoStartsLater ? 'Membership offer coming soon' : 'Membership offer ended'}</h2>
                <p>{promoStartsLater
                  ? `The loyalty offer opens on ${formatDate(programSettings.promoStartDate)}.`
                  : `The ₱${formatLoyaltyAmount(programSettings.membershipFee)} offer was available through ${formatDate(programSettings.promoEndDate)}. Please contact Match Point for current membership options.`}</p>
              </section>
            )}
            {!membershipActive && member?.membershipStatus !== 'PendingReview' && <PhysicalCardClaim />}
          </section>

          <aside className="customer-loyalty-sidebar">
            <section className="customer-loyalty-how">
              <h2>Membership details</h2>
              <div><span>₱</span><p><strong>Membership fee · ₱{formatLoyaltyAmount(programSettings.membershipFee)}</strong><small>Valid for {programSettings.membershipMonths} months after payment approval.</small></p></div>
              <div><span>1</span><p><strong>Loyalty savings</strong><small>Active members save up to ₱{LOYALTY_HOURLY_DISCOUNT} off the regular court rate for every booked hour.</small></p></div>
              <div><span>3</span><p><strong>Earn a free hour</strong><small>Get 1 stamp for every paid 3-hour session. Collect 10 stamps to earn 1 hour of free play.</small></p></div>
            </section>
            <section className="customer-loyalty-terms">
              <h2>Important reminders</h2>
              <ul>
                <li>Offer period: {formatDate(programSettings.promoStartDate)} – {formatDate(programSettings.promoEndDate)}.</li>
                <li>Payment must be verified before membership activation.</li>
                <li>Limited membership slots are available.</li>
                <li>Official loyalty cards will be issued on opening day.</li>
                <li>Maximum of 16 players inside the court at one time.</li>
                <li>The member must be physically present during the session.</li>
                <li>Present your official loyalty card when claiming rewards.</li>
                <li>Membership is non-transferable and cannot be exchanged for cash.</li>
                <li>Stamps are earned only for paid court sessions, not Open Play.</li>
                <li>Membership and unclaimed rewards expire at the valid-until date.</li>
                <li>Terms and conditions apply.</li>
              </ul>
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
}

export default CustomerLoyaltyPage;
