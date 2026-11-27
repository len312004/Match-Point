import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  Clock3,
  Facebook,
  MapPin,
  Phone,
  ShieldCheck,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import {
  CourtPricingSettings,
  formatCourtScheduleTime,
  getCourtScheduleForDate,
} from './courtPricing';
import {
  DEFAULT_LOYALTY_PROGRAM_SETTINGS,
  LOYALTY_HOURLY_DISCOUNT,
  LOYALTY_REGULAR_RATE,
  formatLoyaltyAmount,
} from './customerLoyalty';
import CustomerLoyaltyNavLink from './CustomerLoyaltyNavLink';
import CustomerProfileLink from './CustomerProfileLink';
import {
  findSpecialDateOverride,
  formatLocalDateKey,
} from './specialDates';
import { useCustomerSession } from './useCustomerSession';
import { loadPublicVenueData } from './supabaseData';
import { isSupabaseConfigured, supabaseCustomer } from './supabaseClient';
import './CustomerExplorePage.css';

type ExploreCourt = CourtPricingSettings & {
  image?: string;
  description?: string;
  surface?: string;
  environment?: string;
  hourlyRate?: number;
  published?: boolean;
};

type ExploreContent = {
  venueName: string;
  address: string;
  courts: ExploreCourt[];
  activeOpenPlays: number;
  todayOverride?: ReturnType<typeof findSpecialDateOverride>;
  todayHours: string;
};

type LoyaltyImagePreview = {
  src: string;
  alt: string;
  title: string;
};

const MATCH_POINT_ADDRESS = 'Sitio Lipgutan, Borongan City';
const MATCH_POINT_PHONE = '09558156693';
const MATCH_POINT_FACEBOOK = 'https://www.facebook.com/share/1DcwbpECAi/?mibextid=wwXIfr';

const createExploreContent = (
  courts: ExploreCourt[],
  settings: Record<string, unknown>,
  specialDates: Parameters<typeof findSpecialDateOverride>[1],
  activeOpenPlays: number,
): ExploreContent => {
  const venueName = typeof settings.venueName === 'string' && settings.venueName.trim()
    ? settings.venueName.trim()
    : 'Match Point';
  const address = typeof settings.address === 'string' && settings.address.trim()
    ? settings.address.trim()
    : MATCH_POINT_ADDRESS;
  const todayOverride = findSpecialDateOverride(formatLocalDateKey(new Date()), specialDates);
  const todaySchedules = courts.map((court) => getCourtScheduleForDate(court, new Date()));
  const firstSchedule = todaySchedules[0];
  const schedulesMatch = todaySchedules.every((schedule) =>
    schedule.start === firstSchedule.start && schedule.end === firstSchedule.end);
  const todayHours = schedulesMatch && firstSchedule
    ? `${formatCourtScheduleTime(firstSchedule.start)} – ${formatCourtScheduleTime(firstSchedule.end)}`
    : 'Hours vary by court';
  return { venueName, address, courts, activeOpenPlays, todayOverride, todayHours };
};

function CustomerExplorePage() {
  const [content, setContent] = useState<ExploreContent>(() =>
    createExploreContent([], {}, [], 0));
  const [imagePreview, setImagePreview] = useState<LoyaltyImagePreview | null>(null);
  const [loyaltySettings, setLoyaltySettings] = useState(DEFAULT_LOYALTY_PROGRAM_SETTINGS);
  const [loadError, setLoadError] = useState('');
  const { session, loading: sessionLoading } = useCustomerSession();

  useEffect(() => {
    document.title = `Explore courts | ${content.venueName}`;
  }, [content.venueName]);

  useEffect(() => {
    const client = supabaseCustomer;
    if (!isSupabaseConfigured || !client) {
      setLoadError('Venue information is not configured yet. Please contact the venue.');
      return;
    }
    let active = true;
    const refreshContent = async () => {
      try {
        const venueData = await loadPublicVenueData<ExploreCourt>(client);
        if (!active) return;
        const publishedCourts = venueData.courts.filter((court) => court.published !== false);
        setContent(createExploreContent(
          publishedCourts.map((court) => ({ ...court, image: court.image || '/court-1.jpg' })),
          venueData.venueSettings,
          venueData.specialDates,
          venueData.activeOpenPlays,
        ));
        if (venueData.loyaltySettings) setLoyaltySettings(venueData.loyaltySettings);
        setLoadError('');
      } catch (error) {
        console.error('Unable to load public venue information.', error);
        if (active) setLoadError('Venue information could not be loaded. Please try again later.');
      }
    };
    void refreshContent();
    const intervalId = window.setInterval(() => { void refreshContent(); }, 30_000);
    window.addEventListener('focus', refreshContent);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshContent);
    };
  }, []);

  useEffect(() => {
    if (!imagePreview) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setImagePreview(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [imagePreview]);

  const leadCourt = content.courts[0];

  return (
    <div className="customer-explore-page">
      <header className="customer-header">
        <a className="customer-brand" href="/explore" aria-label="Match Point Explore">
          <img src="/match-point-logo.jpg" alt="" />
          <span>Match <span>Point</span></span>
        </a>
        <nav className="customer-nav" aria-label="Customer navigation">
          <a className="active" href="/explore">Explore</a>
          <a href="/open-plays">Open Plays</a>
          <a href="/my-bookings">My Bookings</a>
          <CustomerLoyaltyNavLink />
        </nav>
        <CustomerProfileLink />
      </header>

      <main className="customer-explore-content">
        {loadError && <p role="alert" className="customer-explore-description">{loadError}</p>}
        <section className="customer-explore-hero">
          <div>
            <span className="customer-explore-kicker"><Trophy size={14} /> YOUR NEXT GAME STARTS HERE</span>
            <h1>Find a court.<br /><span>Play your way.</span></h1>
            <p>Explore courts at {content.venueName}, choose your time, and book your next game.</p>
            <div className="customer-explore-hero-actions">
              {leadCourt
                ? <a href={`/court/${encodeURIComponent(leadCourt.name.toLowerCase())}#booking`}>Book a court <ArrowRight size={15} /></a>
                : <span>Online booking will be available when courts are published.</span>}
              <a href="/open-plays">Find an Open Play</a>
            </div>
          </div>
          <div className="customer-explore-hero-image">
            <img src={leadCourt?.image || '/court-1.jpg'} alt={leadCourt ? `${leadCourt.name} at ${content.venueName}` : content.venueName} />
            <span><ShieldCheck size={14} /> {leadCourt ? 'Courts available' : 'Venue information'}</span>
          </div>
        </section>

        <section className="customer-explore-venue">
          <div className="customer-explore-section-heading">
            <div><span className="customer-explore-kicker">PLAY AT THIS VENUE</span><h2>{content.venueName}</h2></div>
            <span className="customer-explore-court-count"><Users size={15} /> {content.courts.length} courts</span>
          </div>
          <p className="customer-explore-address"><MapPin size={15} /> {content.address}</p>
          <p className="customer-explore-description">Choose from our available pickleball courts. Every court is built for a comfortable game, whether you are playing your first rally or meeting friends for a match.</p>
          {!content.courts.length && !loadError && (
            <p className="customer-explore-description">No courts have been published for online booking yet.</p>
          )}
          <div className={`customer-explore-courts${content.courts.length === 1 ? ' customer-explore-courts-single' : ''}`}>
            {content.courts.map((court) => (
              <article className="customer-explore-court-card" key={court.name}>
                <div className="customer-explore-court-photo"><img src={court.image || '/court-1.jpg'} alt={`${court.name} court`} /></div>
                <div className="customer-explore-court-info">
                  <h3>{court.name}</h3>
                  <p>{court.environment || 'Indoor'}{court.surface ? ` · ${court.surface}` : ''}</p>
                  <div className="customer-explore-rate-list">
                    <span><small>Day · 6 AM–5 PM</small><strong>₱{court.regularDayRate ?? LOYALTY_REGULAR_RATE}<small> per hour</small></strong></span>
                    <span><small>Night · 5 PM–12 MN</small><strong>₱{court.regularNightRate ?? LOYALTY_REGULAR_RATE}<small> per hour</small></strong></span>
                  </div>
                  <small className="customer-explore-rate-note">Active loyalty members save up to ₱{LOYALTY_HOURLY_DISCOUNT} per booked hour.</small>
                  <a href={`/court/${encodeURIComponent(court.name.toLowerCase())}#booking`}>See availability <ArrowRight size={14} /></a>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="customer-explore-openplays">
          <div className="customer-explore-openplays-icon"><CalendarDays size={20} /></div>
          <div><strong>Looking to join a game?</strong><p>{content.activeOpenPlays ? `${content.activeOpenPlays} active Open Play ${content.activeOpenPlays === 1 ? 'session is' : 'sessions are'} accepting players.` : 'Browse Open Plays and find a group to play with.'}</p></div>
          <a href="/open-plays">Explore Open Plays <ArrowRight size={14} /></a>
        </section>

        <section className="customer-explore-loyalty">
          <div className="customer-explore-loyalty-copy">
            <span className="customer-explore-kicker">FOUNDING MEMBER OFFER</span>
            <h2>Join Match Point Loyalty for ₱{formatLoyaltyAmount(loyaltySettings.membershipFee)}</h2>
            <p>Valid for {loyaltySettings.membershipMonths} months after approval. Active members save up to ₱{LOYALTY_HOURLY_DISCOUNT} per booked hour and earn a stamp for every paid 3-hour court session. Collect 10 stamps for 1 free hour. Offer runs {new Date(`${loyaltySettings.promoStartDate}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} to {new Date(`${loyaltySettings.promoEndDate}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}.</p>
            <a
              href={session ? '/loyalty' : '/customer-login'}
              aria-disabled={sessionLoading}
              onClick={(event) => { if (sessionLoading) event.preventDefault(); }}
            >
              Join for ₱{formatLoyaltyAmount(loyaltySettings.membershipFee)} <ArrowRight size={14} />
            </a>
          </div>
          <div className="customer-explore-loyalty-gallery">
            <button type="button" aria-label="View the Match Point loyalty card larger" onClick={() => setImagePreview({
              src: '/match-point-loyalty-card.jpg',
              alt: 'Match Point loyalty card with ten stamp spaces and a free-hour reward',
              title: 'Loyalty card',
            })}>
              <img src="/match-point-loyalty-card.jpg" alt="Match Point loyalty card with ten stamp spaces and a free-hour reward" />
              <span>Loyalty card</span>
            </button>
          </div>
        </section>

        <div className={`customer-explore-hours${content.todayOverride ? ' closed' : ''}`}>
          <Clock3 size={14} />
          {content.todayOverride
            ? content.todayOverride.closedAllDay
              ? 'Closed today'
              : `Special hours today · Closed ${content.todayOverride.start} – ${content.todayOverride.end}`
            : `Open today · ${content.todayHours}`}
        </div>
      </main>
      <footer className="customer-explore-footer">
        <div className="customer-explore-footer-inner">
          <div>
            <span className="customer-explore-footer-kicker">GET IN TOUCH</span>
            <h2>Contact Match Point</h2>
          </div>
          <a href={`tel:${MATCH_POINT_PHONE}`}><Phone size={17} /> {MATCH_POINT_PHONE}</a>
          <p><MapPin size={17} /> {MATCH_POINT_ADDRESS}</p>
          <a href={MATCH_POINT_FACEBOOK} target="_blank" rel="noopener noreferrer">
            <Facebook size={17} /> Visit our Facebook page
          </a>
        </div>
      </footer>
      {imagePreview && (
        <div className="customer-explore-image-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setImagePreview(null);
        }}>
          <section className="customer-explore-image-dialog" role="dialog" aria-modal="true" aria-label={imagePreview.title}>
            <button className="customer-explore-image-close" type="button" aria-label="Close image preview" onClick={() => setImagePreview(null)}>
              <X size={20} />
            </button>
            <img src={imagePreview.src} alt={imagePreview.alt} />
            <h2>{imagePreview.title}</h2>
          </section>
        </div>
      )}
    </div>
  );
}

export default CustomerExplorePage;
