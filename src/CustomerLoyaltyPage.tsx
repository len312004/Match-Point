import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  CircleCheck,
  Clock3,
  Phone,
  ShieldCheck,
  Sparkles,
  Ticket,
  Trophy,
  Upload,
  UserRound,
} from 'lucide-react';
import type { CustomerPaymentMethod } from './BookingCheckout';
import {
  DEFAULT_LOYALTY_PROGRAM_SETTINGS,
  CustomerLoyaltyMember,
  bookingHasFinished,
  findCustomerLoyaltyMember,
  formatLoyaltyAmount,
  isLoyaltyPromoOpen,
  isActiveCustomerLoyaltyMember,
  LOYALTY_MEMBER_RATE,
  LOYALTY_REGULAR_RATE,
  normalizeLoyaltyPhone,
} from './customerLoyalty';
import { withDefaultGcashQr } from './paymentMethods';
import CustomerLoyaltyNavLink from './CustomerLoyaltyNavLink';
import CustomerProfileLink from './CustomerProfileLink';
import PaymentQrViewer from './PaymentQrViewer';
import { loadCustomerLoyaltyData, submitCustomerLoyaltyMembership } from './supabaseData';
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

const readImage = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('The image could not be read.'));
  reader.onerror = () => reject(reader.error || new Error('The image could not be read.'));
  reader.readAsDataURL(file);
});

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
  const [paymentReference, setPaymentReference] = useState('');
  const [proofImage, setProofImage] = useState('');
  const [proofName, setProofName] = useState('');
  const [proofAttested, setProofAttested] = useState(false);
  const [paymentMethods, setPaymentMethods] = useState<CustomerPaymentMethod[]>([]);
  const [programSettings, setProgramSettings] = useState(DEFAULT_LOYALTY_PROGRAM_SETTINGS);
  const programSettingsRef = useRef(programSettings);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [dataError, setDataError] = useState('');
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(Date.now);
  const totalStamps = useMemo(() => member ? getConfirmedStamps(member, bookings, now) : 0, [bookings, member, now]);
  const cardStamps = totalStamps % 10;
  const membershipActive = member ? isActiveCustomerLoyaltyMember(member) : false;
  const paymentMethod = paymentMethods.find((method) => method.label.trim() || method.accountNumber.trim());
  const promoOpen = isLoyaltyPromoOpen(programSettings, new Date(now));
  const promoStartsLater = `${new Date(now).getFullYear()}-${String(new Date(now).getMonth() + 1).padStart(2, '0')}-${String(new Date(now).getDate()).padStart(2, '0')}` < programSettings.promoStartDate;

  const refreshData = useCallback(async () => {
    if (!session || !supabaseCustomer) return;
    try {
      const data = await loadCustomerLoyaltyData(supabaseCustomer, session.user.id);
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
      const methods = data.paymentMethods as CustomerPaymentMethod[];
      setPaymentMethods(methods.length
        ? withDefaultGcashQr(methods).filter((method) => /g[\s-]?cash/i.test(method.label))
        : []);
      if (JSON.stringify(programSettingsRef.current) !== JSON.stringify(data.programSettings)) {
        programSettingsRef.current = data.programSettings;
        setProgramSettings(data.programSettings);
        setProofAttested(false);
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
      setProofAttested(false);
      setError('The membership offer changed. Confirm you paid the new exact amount before submitting.');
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
    if (!paymentMethod) {
      setError('The venue has not configured a payment method. Please contact the venue.');
      return;
    }
    if (!paymentReference.trim() || !proofImage || !proofAttested) {
      setError('Enter your payment reference, upload a screenshot, and confirm the payment attestation.');
      return;
    }

    const existing = findCustomerLoyaltyMember(phone, email, session.user.id, latestData.members);
    if (existing && isActiveCustomerLoyaltyMember(existing)) {
      setMember(existing);
      setNotice('Your membership is already active.');
      return;
    }
    if (existing?.membershipStatus === 'PendingReview') {
      setMember(existing);
      setNotice('Your membership payment is already waiting for review.');
      return;
    }

    const submittedAt = new Date();
    const newMember: CustomerLoyaltyMember = {
      id: `LOY-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      userId: session.user.id,
      name: name.trim(),
      phone: phone.trim(),
      email: email.trim(),
      startedAt: '',
      validUntil: '',
      membershipStatus: 'PendingReview',
      paymentMethod: paymentMethod.label,
      paymentReference: paymentReference.trim(),
      proofImage,
      paymentSubmittedAt: submittedAt.toISOString(),
      expectedPaymentAmount: currentProgramSettings.membershipFee,
      membershipDurationMonths: currentProgramSettings.membershipMonths,
    };

    setSaving(true);
    try {
      const savedMember = await submitCustomerLoyaltyMembership(
        supabaseCustomer,
        session.user.id,
        newMember,
        proofImage,
      );
      setMembers((current) => [savedMember, ...current]);
      setMember(savedMember);
      setPaymentReference('');
      setProofImage('');
      setProofName('');
      setProofAttested(false);
      setAcceptedTerms(false);
      setNotice('Your payment proof was submitted. Your membership will activate after venue approval.');
    } catch (saveError) {
      console.error('Unable to save the customer loyalty membership.', saveError);
      await refreshData();
      setError(saveError instanceof Error ? saveError.message : 'We could not save your membership. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleProofUpload = async (file?: File) => {
    setError('');
    setProofImage('');
    setProofName('');
    setProofAttested(false);
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Upload a JPG, PNG, or WebP payment screenshot.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Payment screenshots must be 2 MB or smaller.');
      return;
    }
    try {
      setProofImage(await readImage(file));
      setProofName(file.name);
    } catch (readError) {
      console.error('Unable to read the loyalty membership payment proof.', readError);
      setError('The selected screenshot could not be opened. Please choose another image.');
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
          <div><span className="customer-loyalty-kicker"><Sparkles size={13} /> FOUNDING MEMBER REWARDS</span><h1>Play more and save more.</h1><p>Join the Match Point loyalty program for ₱{formatLoyaltyAmount(programSettings.membershipFee)}, save ₱50 per hour, and earn free play rewards.</p></div>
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
                <span><Clock3 size={18} /> PAYMENT UNDER REVIEW</span>
                <h2>Membership pending approval</h2>
                <p>Your ₱{formatLoyaltyAmount(member.expectedPaymentAmount ?? programSettings.membershipFee)} payment proof has been submitted. The venue will verify the payment reference and exact amount in its official account before activating your {member.membershipDurationMonths ?? programSettings.membershipMonths}-month membership.</p>
                {member.paymentReference && <small>Payment reference: <strong>{member.paymentReference}</strong></small>}
                {member.paymentSubmittedAt && <small>Submitted: {formatDate(member.paymentSubmittedAt)}</small>}
                {member.proofImage && <img src={member.proofImage} alt="Submitted membership payment proof" />}
              </section>
            ) : promoOpen ? (
              <section className="customer-loyalty-enroll">
                <div className="customer-loyalty-enroll-icon"><Ticket size={21} /></div>
                <h2>{member ? 'Activate your paid membership' : 'Become a founding member'}</h2>
                <p>Membership costs ₱{formatLoyaltyAmount(programSettings.membershipFee)}, is valid for {programSettings.membershipMonths} months, and starts only after the venue approves your payment.</p>
                {member?.membershipStatus === 'Rejected' && <p className="customer-loyalty-error" role="alert">Your previous payment was not approved. Please check the reference and upload the correct payment screenshot.</p>}
                {member && !member.membershipStatus && <p className="customer-loyalty-error" role="status">Existing memberships now require verified payment to remain active. Submit payment to activate the new 3-month membership.</p>}
                <form onSubmit={enroll}>
                  <label><span><UserRound size={14} /> Player name</span><input required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Enter your full name" /></label>
                  <label><span><Phone size={14} /> Contact number</span><input required type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="09xx xxx xxxx" /></label>
                  <label><span>Email <small>(optional, for card lookup)</small></span><input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
                  <div className="customer-loyalty-payment">
                    <strong>Pay exactly ₱{formatLoyaltyAmount(programSettings.membershipFee)} using {paymentMethod?.label || 'the venue payment method'}</strong>
                    {paymentMethod?.qrImage && <PaymentQrViewer imageClassName="customer-loyalty-payment-qr" src={paymentMethod.qrImage} label={paymentMethod.label} />}
                    {paymentMethod?.accountName && <span>Account name: <b>{paymentMethod.accountName}</b></span>}
                    {paymentMethod?.accountNumber && <span>Account number: <b>{paymentMethod.accountNumber}</b></span>}
                    {paymentMethod?.note && <small>{paymentMethod.note}</small>}
                    {!paymentMethod && <small>The venue has not configured a payment method. Please contact the venue.</small>}
                  </div>
                  <label><span>Payment reference number</span><input required maxLength={80} value={paymentReference} onChange={(event) => { setPaymentReference(event.target.value); setProofAttested(false); }} placeholder="Reference from your completed payment" /></label>
                  <label className={`customer-loyalty-proof-upload${proofImage ? ' has-image' : ''}`}>{proofImage ? <img src={proofImage} alt="Payment proof preview" /> : <><Upload size={18} /><span>Upload payment screenshot</span><small>JPG, PNG, or WebP · max 2 MB</small></>}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { void handleProofUpload(event.target.files?.[0]); }} /></label>
                  {proofName && <span className="customer-loyalty-proof-name"><Check size={13} /> {proofName}</span>}
                  <p className="customer-loyalty-payment-warning">Screenshots can be edited. The venue must verify the reference and exact amount in its official payment account.</p>
                  <label className="customer-loyalty-terms-check"><input required type="checkbox" checked={proofAttested} onChange={(event) => setProofAttested(event.target.checked)} /><span>I confirm this is an unedited screenshot of my completed exact ₱{formatLoyaltyAmount(programSettings.membershipFee)} payment and the reference is accurate.</span></label>
                  <label className="customer-loyalty-terms-check"><input required type="checkbox" checked={acceptedTerms} onChange={(event) => setAcceptedTerms(event.target.checked)} /><span>I agree to the loyalty card terms and conditions.</span></label>
                  {error && <p className="customer-loyalty-error">{error}</p>}
                  {notice && <p className="customer-loyalty-success"><Check size={15} /> {notice}</p>}
                  <button type="submit" className="customer-loyalty-submit" disabled={sessionLoading || saving || !paymentMethod || !proofImage || !paymentReference.trim() || !proofAttested}>
                    {sessionLoading ? 'Checking sign-in…' : saving ? 'Submitting…' : `Submit ₱${formatLoyaltyAmount(programSettings.membershipFee)} payment`} <CircleCheck size={16} />
                  </button>
                </form>
                <small className="customer-loyalty-storage-note"><ShieldCheck size={13} /> Your membership request and payment proof are saved securely for venue review.</small>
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
          </section>

          <aside className="customer-loyalty-sidebar">
            <section className="customer-loyalty-how">
              <h2>Membership details</h2>
              <div><span>₱</span><p><strong>Membership fee · ₱{formatLoyaltyAmount(programSettings.membershipFee)}</strong><small>Valid for {programSettings.membershipMonths} months after payment approval.</small></p></div>
              <div><span>1</span><p><strong>Regular · ₱{LOYALTY_REGULAR_RATE}/hour</strong><small>Member rate · ₱{LOYALTY_MEMBER_RATE}/hour. Save ₱{LOYALTY_REGULAR_RATE - LOYALTY_MEMBER_RATE} every hour.</small></p></div>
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
