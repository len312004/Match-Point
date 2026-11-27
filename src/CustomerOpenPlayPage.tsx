import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  Camera,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Copy,
  MapPin,
  Share2,
  ShieldCheck,
  Trophy,
  Users,
  WalletCards,
  X,
} from 'lucide-react';
import type { OpenPlaySession } from './App';
import type { CourtPricingSettings } from './courtPricing';
import CustomerLoyaltyNavLink from './CustomerLoyaltyNavLink';
import CustomerProfileLink from './CustomerProfileLink';
import {
  createCustomerOpenPlayHold,
  loadPublicOpenPlaySessions,
  loadPublicVenueData,
  releaseCustomerOpenPlayHold,
  startCustomerProductCheckout,
} from './supabaseData';
import { isSupabaseConfigured, supabaseCustomer } from './supabaseClient';
import { useCustomerSession } from './useCustomerSession';
import './CustomerOpenPlayPage.css';

type OpenPlayHold = { id: string; sessionId: string; expiresAt: number };
type JoinStep = 'details' | 'payment';

const PROCESSING_FEE = 5;
const DEFAULT_COURT_IMAGE = '/court-1.jpg';
const DEFAULT_PAGE_SETTINGS = {
  venueName: 'Match Point',
  address: 'Sitio Lipgutan, Borongan City',
  phone: '09558156693',
  holdMinutes: 5,
};

const formatCurrency = (amount: number) => `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const formatSessionDate = (date: string) => {
  const parsedDate = new Date(`${date}T12:00:00`);
  return Number.isNaN(parsedDate.getTime())
    ? date
    : parsedDate.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};
function CustomerOpenPlayPage() {
  const { session: customerSession, loading: customerSessionLoading } = useCustomerSession();
  const pathSegments = window.location.pathname.split('/').filter(Boolean);
  const sessionId = pathSegments.length > 1
    ? decodeURIComponent(pathSegments[pathSegments.length - 1]).toLowerCase()
    : '';
  const [settings, setSettings] = useState(DEFAULT_PAGE_SETTINGS);
  const [sessions, setSessions] = useState<OpenPlaySession[]>([]);
  const [courtImages, setCourtImages] = useState<Record<string, string>>({});
  const [hold, setHold] = useState<OpenPlayHold | null>(null);
  const [loadError, setLoadError] = useState('');
  const [joinNotice, setJoinNotice] = useState('');
  const [joinStep, setJoinStep] = useState<JoinStep | null>(null);
  const [selectedImage, setSelectedImage] = useState(0);
  const [copied, setCopied] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [acceptedPolicy, setAcceptedPolicy] = useState(false);
  const [error, setError] = useState('');
  const [remainingSeconds, setRemainingSeconds] = useState(settings.holdMinutes * 60);
  const [savingJoin, setSavingJoin] = useState(false);
  const [holdId, setHoldId] = useState(() => `join-${Date.now()}-${Math.random().toString(36).slice(2)}`);

  const session = sessions.find((item) => item.id.toLowerCase() === sessionId);
  const activePlayers = (session?.players || []).filter((player) => player.status !== 'Rejected');
  const occupiedSeats = Math.max(session?.joined || 0, activePlayers.length);
  const remainingSpots = Math.max(0, (session?.maxPlayers || 0) - occupiedSeats);
  const courts = Array.from(new Set((session?.slots || []).map((slot) => slot.split(' · ')[0]))).filter(Boolean);
  const galleryItems = (courts.length ? courts : ['Court']).map((court) => ({
    name: court,
    image: courtImages[court] || DEFAULT_COURT_IMAGE,
  }));
  const galleryIndex = Math.min(selectedImage, galleryItems.length - 1);
  const currentPhoto = galleryItems[galleryIndex];
  const amountDue = (session?.pricePerHead || 0) + PROCESSING_FEE;
  const timerLabel = `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`;
  const link = window.location.href;

  const refreshOpenPlays = useCallback(async () => {
    const client = supabaseCustomer;
    if (!isSupabaseConfigured || !client) {
      setLoadError('Open plays are not configured yet. Please contact the venue.');
      return;
    }
    try {
      const [venueData, publicSessions] = await Promise.all([
        loadPublicVenueData<CourtPricingSettings & { image?: string }>(client),
        loadPublicOpenPlaySessions(client),
      ]);
      const venueSettings = venueData.venueSettings;
      setSettings({
        venueName: typeof venueSettings.venueName === 'string' && venueSettings.venueName.trim()
          ? venueSettings.venueName.trim()
          : DEFAULT_PAGE_SETTINGS.venueName,
        address: typeof venueSettings.address === 'string' && venueSettings.address.trim()
          ? venueSettings.address.trim()
          : DEFAULT_PAGE_SETTINGS.address,
        phone: typeof venueSettings.phone === 'string' ? venueSettings.phone : DEFAULT_PAGE_SETTINGS.phone,
        holdMinutes: typeof venueSettings.reservationHold === 'number' && venueSettings.reservationHold > 0
          ? venueSettings.reservationHold
          : DEFAULT_PAGE_SETTINGS.holdMinutes,
      });
      setCourtImages(Object.fromEntries(venueData.courts.map((court) => [
        court.name,
        court.image || DEFAULT_COURT_IMAGE,
      ])));
      setSessions(publicSessions);
      setLoadError('');
    } catch (refreshError) {
      console.error('Unable to load shared open play information.', refreshError);
      setLoadError(refreshError instanceof Error ? refreshError.message : 'Open plays could not be loaded.');
    }
  }, []);

  useEffect(() => {
    void refreshOpenPlays();
    const interval = window.setInterval(() => { void refreshOpenPlays(); }, 10_000);
    window.addEventListener('focus', refreshOpenPlays);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshOpenPlays);
    };
  }, [refreshOpenPlays]);

  useEffect(() => {
    document.title = session ? `${session.title} · Open Play | Match Point` : 'Open Play | Match Point';
  }, [session]);

  const updateHold = useCallback(async (nextHold: OpenPlayHold | null) => {
    const client = supabaseCustomer;
    if (!client) return false;
    try {
      if (nextHold) {
        const expiresAt = await createCustomerOpenPlayHold(client, holdId, nextHold.sessionId);
        setHold({ ...nextHold, expiresAt: new Date(expiresAt).getTime() });
      } else {
        await releaseCustomerOpenPlayHold(client, holdId);
        setHold(null);
      }
      return true;
    } catch (holdError) {
      console.error('Unable to update the shared open play place hold.', holdError);
      setError(holdError instanceof Error ? holdError.message : 'We could not hold your place. Please try again.');
      return false;
    }
  }, [holdId]);

  useEffect(() => {
    if (joinStep !== 'payment') return undefined;
    const timer = window.setInterval(() => {
      setRemainingSeconds(hold ? Math.max(0, Math.ceil((hold.expiresAt - Date.now()) / 1000)) : 0);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hold, joinStep]);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (copyError) {
      console.error('Unable to copy the open play link.', copyError);
      setError('Could not copy the share link. Please copy it from your browser address bar.');
    }
  };

  const beginPayment = async () => {
    if (customerSessionLoading) return;
    if (!customerSession) {
      const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      window.location.assign(`/customer-login?next=${encodeURIComponent(returnTo)}`);
      return;
    }
    if (!session || session.status !== 'Active') {
      setError('This open play is no longer accepting players.');
      return;
    }
    setError('');
    const expiresAt = Date.now() + settings.holdMinutes * 60 * 1000;
    if (!await updateHold({ id: holdId, sessionId: session.id, expiresAt })) return;
    setRemainingSeconds(Math.max(0, Math.ceil(((hold?.expiresAt || expiresAt) - Date.now()) / 1000)));
    setError('');
    setJoinStep('payment');
  };

  const handleDetailsSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void beginPayment();
  };

  const submitJoin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!session) return;
    if (!customerSession || !supabaseCustomer) {
      setError('Sign in to your customer account before submitting a registration.');
      return;
    }
    if (remainingSeconds <= 0) {
      setError('Your place hold expired. Close this form and try again.');
      return;
    }
    setSavingJoin(true);
    try {
      const request = await startCustomerProductCheckout(
        supabaseCustomer,
        'open_play',
        holdId,
        {
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim(),
        notes: notes.trim(),
        },
        Math.round(amountDue * 100),
      );
      await updateHold(null);
      setJoinStep(null);
      setJoinNotice(`Request ${request.requestReference} submitted. No payment has been taken; check My Bookings after the venue reviews it.`);
    } catch (saveError) {
      console.error('Unable to submit open play request.', saveError);
      setError(saveError instanceof Error ? saveError.message : 'Your request could not be submitted. Please try again.');
    } finally {
      setSavingJoin(false);
    }
  };

  const closeJoin = () => {
    void updateHold(null);
    setJoinStep(null);
    setError('');
  };

  if (!sessionId) {
    const publicSessions = sessions
      .filter((item) => item.status === 'Active')
      .sort((first, second) => first.date.localeCompare(second.date) || first.time.localeCompare(second.time));

    return (
      <div className="customer-open-play-page">
        <header className="open-play-customer-header">
          <a className="open-play-brand" href="/explore"><img src="/match-point-logo.jpg" alt="" /><span>Match <span>Point</span></span></a>
          <nav aria-label="Player navigation"><a href="/explore">Explore</a><a className="active" href="/open-plays">Open Plays</a><a href="/my-bookings">My Bookings</a><CustomerLoyaltyNavLink /></nav>
          <CustomerProfileLink className="open-play-profile" />
        </header>
        <main className="open-play-list-content">
          <a className="open-play-back" href="/explore"><ChevronRight size={14} /> Back</a>
          <div className="open-play-list-heading">
            <div><span className="open-play-modal-kicker">PLAY TOGETHER</span><h1>Open Plays</h1><p>Find a session, meet new players, and get in the game.</p></div>
            <span className="open-play-list-count">{publicSessions.length} {publicSessions.length === 1 ? 'session' : 'sessions'}</span>
          </div>
          {loadError && <p className="open-play-inline-error" role="alert">{loadError}</p>}
          {publicSessions.length ? (
            <section className="open-play-list-grid" aria-label="Available open play sessions">
              {publicSessions.map((item) => {
                const players = (item.players || []).filter((player) => player.status !== 'Rejected').length;
                const occupied = Math.max(item.joined || 0, players);
                const spots = Math.max(0, item.maxPlayers - occupied);
                const itemCourts = Array.from(new Set((item.slots || []).map((slot) => slot.split(' · ')[0]))).filter(Boolean);
                const coverImage = courtImages[itemCourts[0]] || DEFAULT_COURT_IMAGE;
                return (
                  <a
                    className="open-play-list-card"
                    href={customerSession ? `/open-plays/${encodeURIComponent(item.id.toLowerCase())}` : '/customer-login'}
                    aria-disabled={customerSessionLoading}
                    onClick={(event) => { if (customerSessionLoading) event.preventDefault(); }}
                    key={item.id}
                  >
                    <div className="open-play-list-card-image"><img src={coverImage} alt="" /><span>{spots ? `${spots} spots left` : 'Session full'}</span></div>
                    <div className="open-play-list-card-body">
                      <span className="open-play-status">Open for players</span>
                      <h2>{item.title || 'Open Play'}</h2>
                      <p className="open-play-list-venue"><MapPin size={14} /> {settings.venueName}</p>
                      <div className="open-play-list-meta"><span><CalendarDays size={14} /> {formatSessionDate(item.date)}</span><span><Clock3 size={14} /> {item.time}</span></div>
                      <div className="open-play-list-footer"><span><Users size={14} /> {occupied}/{item.maxPlayers} players{itemCourts.length ? ` · ${itemCourts.join(', ')}` : ''}</span><strong>₱{item.pricePerHead}/player <ChevronRight size={14} /></strong></div>
                    </div>
                  </a>
                );
              })}
            </section>
          ) : !loadError ? (
            <section className="open-play-list-empty">
              <span><Users size={23} /></span>
              <h2>No open plays available yet</h2>
              <p>There aren’t any active sessions right now. Check back soon or browse courts to plan your next game.</p>
              <a href="/court/court">Explore courts</a>
            </section>
          ) : null}
        </main>
      </div>
    );
  }

  if (!session) {
    return <main className="customer-open-play-page"><div className="open-play-not-found"><ShieldCheck size={30} /><h1>Open play not found</h1><p>This share link may be incorrect or the session may have been removed.</p><a href="/explore">Explore Match Point</a></div></main>;
  }

  const sessionIsOpen = session.status === 'Active' && remainingSpots > 0;

  return (
    <div className="customer-open-play-page">
      <header className="open-play-customer-header">
        <a className="open-play-brand" href="/explore"><img src="/match-point-logo.jpg" alt="" /><span>Match <span>Point</span></span></a>
        <nav aria-label="Player navigation"><a href="/explore">Explore</a><a className="active" href="/open-plays">Open Plays</a><a href="/my-bookings">My Bookings</a><CustomerLoyaltyNavLink /></nav>
        <CustomerProfileLink className="open-play-profile" />
      </header>

      <main className="open-play-customer-content">
        <a className="open-play-back" href="/open-plays"><ChevronRight size={14} /> Back to Open Plays</a>
        <section className="open-play-photo-gallery">
          <div className="open-play-photo-backdrop" style={{ backgroundImage: `url("${currentPhoto.image}")` }} />
          <img className="open-play-main-photo" src={currentPhoto.image} alt={`${currentPhoto.name} at ${settings.venueName}`} />
          {galleryItems.length > 1 && (
            <>
              <button className="open-play-gallery-arrow previous" aria-label="Previous court photo" onClick={() => setSelectedImage((galleryIndex - 1 + galleryItems.length) % galleryItems.length)}><ChevronLeft size={18} /></button>
              <button className="open-play-gallery-arrow next" aria-label="Next court photo" onClick={() => setSelectedImage((galleryIndex + 1) % galleryItems.length)}><ChevronRight size={18} /></button>
            </>
          )}
          <div className="open-play-photo-controls"><span><Camera size={11} /> {galleryIndex + 1} / {galleryItems.length}</span><span>{currentPhoto.name}</span></div>
          {galleryItems.length > 1 && <div className="open-play-gallery-dots">{galleryItems.map((item, index) => <button key={item.name} className={index === galleryIndex ? 'active' : ''} aria-label={`Show ${item.name} photo`} onClick={() => setSelectedImage(index)} />)}</div>}
          <button className="open-play-share" aria-label="Copy open play link" onClick={copyLink}>{copied ? <Check size={17} /> : <Share2 size={17} />}</button>
        </section>
        <div className="open-play-court-thumbnails">
          {galleryItems.map((item, index) => <button key={item.name} className={index === galleryIndex ? 'active' : ''} aria-label={`View ${item.name} photo`} onClick={() => setSelectedImage(index)}><img src={item.image} alt="" /><span>{item.name}</span></button>)}
        </div>

        <div className="open-play-detail-grid">
          <section className="open-play-session-details">
            <span className={`open-play-status ${session.status.toLowerCase()}`}>{session.status === 'Active' ? 'Open for players' : session.status}</span>
            <h1>{session.title || 'Open Play'}</h1>
            <p className="open-play-venue"><MapPin size={15} /> {settings.venueName}</p>
            <p className="open-play-address"><MapPin size={14} /> {settings.address}</p>
            <p className="open-play-session-notes">{session.notes || `${session.title} is open to players. Join the session, meet new players, and enjoy a friendly game.`}</p>
            <div className="open-play-skill-tags">{(session.skills.length ? session.skills : ['All levels']).map((skill) => <span key={skill}><Trophy size={11} /> {skill}</span>)}</div>
            <div className="open-play-facts">
              <div><span><CalendarDays size={16} /></span><strong>{formatSessionDate(session.date)}<small>Date</small></strong></div>
              <div><span><Clock3 size={16} /></span><strong>{session.time}<small>Time</small></strong></div>
              <div><span><WalletCards size={16} /></span><strong>₱{session.pricePerHead}<small>Per head</small></strong></div>
              <div><span><Users size={16} /></span><strong>{courts.length || 1} {courts.length === 1 ? 'court' : 'courts'}<small>{courts.join(', ') || 'Court'}</small></strong></div>
            </div>
            <div className="open-play-host-note"><ShieldCheck size={16} /><span><strong>Hosted by {settings.venueName}</strong>The host reviews your request before you pay. If approved, you will get a limited payment window.</span></div>
          </section>

          <aside className="open-play-join-card">
            <div className="open-play-players-heading"><strong>Players</strong><span>{occupiedSeats} / {session.maxPlayers}</span></div>
            <div className="open-play-progress"><span style={{ width: `${Math.min(100, occupiedSeats / Math.max(session.maxPlayers, 1) * 100)}%` }} /></div>
            <p className="open-play-spots">{remainingSpots} {remainingSpots === 1 ? 'spot' : 'spots'} still open</p>
            <div className="open-play-player-list">
              {activePlayers.length
                ? activePlayers.slice(0, 5).map((player) => <div className="open-play-public-player" key={player.id}><span>{player.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()}</span><strong>{player.name.split(/\s+/)[0]}<small>{player.status === 'Confirmed' ? 'Confirmed' : 'Awaiting host approval'}</small></strong></div>)
                : <p>Be the first to join!</p>}
              {activePlayers.length > 5 && <small className="open-play-more-players">+{activePlayers.length - 5} more players</small>}
            </div>
            <div className="open-play-price-box"><span>Amount if approved<strong>{formatCurrency(amountDue)}</strong></span><small>₱{session.pricePerHead} per head + ₱{PROCESSING_FEE} processing fee</small></div>
            <button className="open-play-join-button" disabled={!sessionIsOpen} onClick={() => { setHoldId(`join-${Date.now()}-${Math.random().toString(36).slice(2)}`); setJoinStep('details'); setError(''); setJoinNotice(''); }}>{sessionIsOpen ? 'Join open play' : session.status === 'Active' ? 'Session full' : 'Registration closed'}</button>
            {joinNotice && <p className="open-play-inline-success" role="status">{joinNotice} <a href="/my-bookings">My Bookings</a></p>}
            {error && !joinStep && <p className="open-play-inline-error">{error}</p>}
            <button className="open-play-copy-link" onClick={copyLink}><Copy size={13} /> {copied ? 'Link copied' : 'Share this open play'}</button>
          </aside>
        </div>
      </main>

      {joinStep && (
        <div className="open-play-join-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget && joinStep !== 'payment') closeJoin(); }}>
          <section className="open-play-join-modal" role="dialog" aria-modal="true" aria-labelledby="open-play-checkout-title">
            <button className="open-play-modal-close" aria-label="Close join form" onClick={closeJoin}><X size={17} /></button>
            {joinStep === 'details' && (
              <form onSubmit={handleDetailsSubmit}>
                <span className="open-play-modal-kicker">JOIN SESSION</span>
                <h2 id="open-play-checkout-title">Save your spot</h2>
                <div className="open-play-join-summary"><strong>{session.title}</strong><span>{session.date} · {session.time}</span><span>{courts.join(', ') || 'Court'} · {remainingSpots} spots left</span><b>{formatCurrency(amountDue)} total</b></div>
                <label>Name<input required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Your full name" /></label>
                <label>Email<input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
                <label>Phone<input required type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+63 9xx xxx xxxx" /></label>
                <label>Notes (optional)<textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Skill level, partner request, or anything the host should know" /></label>
                <label className="open-play-policy"><input required type="checkbox" checked={acceptedPolicy} onChange={(event) => setAcceptedPolicy(event.target.checked)} /><span>I agree to the session details and understand that payment is due only if the host approves my request.</span></label>
                {error && <p className="open-play-inline-error">{error}</p>}
                <button className="open-play-join-button">Continue <ChevronRight size={15} /></button>
                <small className="open-play-hold-hint">No payment is taken until the host approves your request.</small>
              </form>
            )}

            {joinStep === 'payment' && (
              <form onSubmit={submitJoin}>
                <span className="open-play-modal-kicker">REQUEST APPROVAL</span>
                <h2 id="open-play-checkout-title">Submit your request</h2>
                <div className={`open-play-payment-timer${remainingSeconds < 60 ? ' urgent' : ''}`}><Clock3 size={14} /> Time remaining <strong>{timerLabel}</strong></div>
                <div className="open-play-pay-amount"><span>Amount due if approved</span><strong>{formatCurrency(amountDue)}</strong><small>Includes ₱{PROCESSING_FEE} processing fee</small></div>
                <div className="open-play-payment-method">
                  <strong>Manual payment after host approval</strong>
                  <span>No payment is taken while the host reviews your request. If approved, use the venue payment details in My Bookings, upload proof within 24 hours, and wait for the host to verify the transfer.</span>
                </div>
                {error && <p className="open-play-inline-error">{error}</p>}
                {remainingSeconds <= 0
                  ? <button type="button" className="open-play-join-button" onClick={closeJoin}>Request form expired — try again</button>
                  : <button type="submit" className="open-play-join-button" disabled={savingJoin}>{savingJoin ? 'Submitting request…' : 'Send request for approval'}</button>}
              </form>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export default CustomerOpenPlayPage;
