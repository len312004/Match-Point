import { FormEvent, useEffect, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import {
  ArrowLeft,
  CalendarDays,
  CalendarPlus,
  CreditCard,
  LogOut,
  Pencil,
  Save,
  ShieldCheck,
  Trash2,
  UserRound,
  Undo2,
  Eye,
} from 'lucide-react';
import CustomerBookingPage from './CustomerBookingPage';
import ManualPaymentPanel from './ManualPaymentPanel';
import type { PaymentMethod } from './paymentMethods';
import { isSupabaseConfigured, supabaseCustomer as supabase } from './supabaseClient';
import {
  loadPublicPaymentMethods,
  submitCustomerPaymentProof,
  type CustomerProductPayment,
} from './supabaseData';
import { useCustomerSession } from './useCustomerSession';
import './CustomerAuthPage.css';
import { bookingHasFinished } from './customerLoyalty';
import {
  getRefundProofUrl,
  hideMyBooking,
  loadMyHiddenBookings,
  loadMyRefunds,
  requestBookingRefund,
  type BookingRefund,
} from './refundData';

type AuthMode = 'register' | 'login' | 'forgot';

type CustomerAuthPageProps = {
  initialMode?: AuthMode;
  sessionError?: string;
  returnTo?: string;
};

type CustomerHistoryEntry = {
  reference: string;
  userId?: string;
  email: string;
  date: string;
  court: string;
  time: string;
  amount: string;
  status: string;
  rejected?: boolean;
  paymentAttemptId?: string;
  paymentRequestStatus?: string;
  refundStatus?: string;
  productType?: 'booking' | CustomerProductPayment;
  createdAt?: string;
  expiresAt?: string;
  amountCents?: number;
  paymentMethod?: string;
  paymentReference?: string;
  paymentProofRejectedReason?: string;
  paymentStatus?: string;
};

const isCustomerHistoryEntry = (value: unknown): value is CustomerHistoryEntry =>
  typeof value === 'object'
  && value !== null
  && !Array.isArray(value)
  && 'reference' in value
  && typeof value.reference === 'string'
  && 'email' in value
  && typeof value.email === 'string'
  && 'date' in value
  && typeof value.date === 'string'
  && 'court' in value
  && typeof value.court === 'string'
  && 'time' in value
  && typeof value.time === 'string'
  && 'amount' in value
  && typeof value.amount === 'string'
  && 'status' in value
  && typeof value.status === 'string';

const CUSTOMER_AVATAR_BUCKET = 'customer-avatars';

const navigateBackToCustomerPage = () => {
  const previousPage = document.referrer ? new URL(document.referrer) : null;
  if (previousPage?.origin === window.location.origin) {
    window.history.back();
    return;
  }
  window.location.assign('/explore');
};

const navigateBackToBookingPage = () => {
  window.location.assign('/court/court#booking');
};

const getSafeCustomerReturnTo = (destination: string | null | undefined, fallback: string) => {
  if (!destination || !destination.startsWith('/') || destination.startsWith('//')) return fallback;
  const url = new URL(destination, window.location.origin);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (url.origin !== window.location.origin || path === '/customer-login' || path === '/reset-password') {
    return fallback;
  }
  return `${url.pathname}${url.search}${url.hash}`;
};

const navigateToCustomerDestination = (destination: string) => {
  if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== destination) {
    window.location.assign(destination);
  }
};

const getMetadataString = (user: User, key: string) => {
  const value = user.user_metadata[key];
  return typeof value === 'string' ? value : '';
};

function CustomerAuthPage({
  initialMode = 'register',
  sessionError = '',
  returnTo: requestedReturnTo,
}: CustomerAuthPageProps) {
  const returnTo = getSafeCustomerReturnTo(
    requestedReturnTo ?? new URLSearchParams(window.location.search).get('next'),
    '/explore',
  );
  const { session: activeSession, loading: sessionLoading } = useCustomerSession();
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (!sessionLoading && activeSession) navigateToCustomerDestination(returnTo);
  }, [activeSession, returnTo, sessionLoading]);

  const changeMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError('');
    setMessage('');
    setConfirmPassword('');
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setMessage('');
    if (!supabase) {
      setError('Customer authentication is not configured yet.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'forgot') {
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(
          email.trim().toLowerCase(),
          { redirectTo: new URL('/reset-password', window.location.origin).toString() },
        );
        if (resetError) {
          setError(resetError.message);
        } else {
          setMessage('If an account exists for that email, password reset instructions will be sent.');
        }
        return;
      }

      if (mode === 'register') {
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          return;
        }
        const callback = new URL('/customer-login', window.location.origin);
        callback.searchParams.set('next', returnTo);
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: email.trim().toLowerCase(),
          password,
          options: {
            data: { full_name: name.trim(), phone: phone.trim() },
            emailRedirectTo: callback.toString(),
          },
        });
        if (signUpError) {
          const isEmailRateLimit = signUpError.code === 'over_email_send_rate_limit'
            || /email rate limit exceeded/i.test(signUpError.message);
          setError(isEmailRateLimit
            ? 'Supabase is temporarily limiting confirmation emails. To sign up without confirmation, turn off Confirm email in Authentication → Sign In / Providers → Email. Otherwise, wait for the limit to reset or configure custom SMTP.'
            : signUpError.message);
        } else if (data.session) {
          navigateToCustomerDestination(returnTo);
        } else {
          setMessage('Registration received. Check your email to confirm your account, then log in.');
          setMode('login');
        }
      } else {
        const { data, error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim().toLowerCase(),
          password,
        });
        if (signInError) {
          setError(signInError.message);
        } else if (data.session) {
          navigateToCustomerDestination(returnTo);
        } else {
          setError('We could not start your customer session. Please try again.');
        }
      }
    } catch (authError) {
      console.error('Customer authentication request failed.', authError);
      setError('We could not complete your request. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isSupabaseConfigured) {
    return (
      <main className="customer-auth-page">
        <section className="customer-auth-card customer-auth-setup">
          <a className="customer-auth-brand" href="/explore"><img src="/match-point-logo.jpg" alt="" /><span>Match Point</span></a>
          <ShieldCheck size={30} />
          <h1>Customer sign-in setup needed</h1>
          <p>To register and log in, copy <code>.env.example</code> to <code>.env.local</code>, add your <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code>, then restart the app. Add your app&apos;s <code>/customer-login</code> URL to the Supabase Auth redirect allowlist so email confirmation can return customers to Match Point.</p>
        </section>
      </main>
    );
  }

  return (
    <main className="customer-auth-page">
      <section className="customer-auth-card">
        <a className="customer-auth-brand" href="/explore"><img src="/match-point-logo.jpg" alt="" /><span>Match Point</span></a>
        <div className="customer-auth-heading">
          <span><ShieldCheck size={17} /> CUSTOMER ACCOUNT</span>
          <h1>{mode === 'register' ? 'Create your account' : mode === 'forgot' ? 'Reset your password' : 'Welcome back'}</h1>
          <p>{mode === 'register'
            ? 'Register to continue to court booking and your customer profile.'
            : mode === 'forgot'
              ? 'Enter your email and we will send a secure password reset link.'
              : 'Log in to continue to your customer profile and booking.'}</p>
        </div>
        {mode !== 'forgot' && <div className="customer-auth-tabs">
          <button type="button" className={mode === 'register' ? 'active' : ''} onClick={() => changeMode('register')}>Register</button>
          <button type="button" className={mode === 'login' ? 'active' : ''} onClick={() => changeMode('login')}>Log in</button>
        </div>}
        {sessionError && <p className="customer-auth-error" role="alert">{sessionError}</p>}
        {message && <p className="customer-auth-message" role="status">{message}</p>}
        <form onSubmit={(event) => { void submit(event); }}>
          {mode === 'register' && (
            <>
              <label>Full name<input required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Your full name" /></label>
              <label>Phone <small>(optional)</small><input type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+63 9xx xxx xxxx" /></label>
            </>
          )}
          <label>Email<input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
          {mode !== 'forgot' && <label>Password<input required type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" /></label>}
          {mode === 'register' && <label>Confirm password<input required type="password" autoComplete="new-password" minLength={8} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Re-enter your password" /></label>}
          {mode === 'login' && <button className="customer-auth-secondary customer-auth-forgot" type="button" onClick={() => changeMode('forgot')}>Forgot password?</button>}
          {error && <p className="customer-auth-error" role="alert">{error}</p>}
          <button className="customer-auth-submit" type="submit" disabled={submitting}>
            {submitting ? 'Please wait…' : mode === 'register' ? 'Create account' : mode === 'forgot' ? 'Send reset link' : 'Log in'}
          </button>
        </form>
        {mode === 'forgot' && <button className="customer-auth-secondary" type="button" onClick={() => changeMode('login')}>Back to log in</button>}
      </section>
    </main>
  );
}

export function CustomerBookingRoute() {
  const { session, loading, error } = useCustomerSession();
  if (loading) return <div className="customer-auth-loading" role="status">Checking your customer account…</div>;
  if (!session) {
    const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    return <CustomerAuthPage sessionError={error} returnTo={returnTo} />;
  }
  return <CustomerBookingPage user={session.user} />;
}

export function CustomerAccountRoute() {
  const { session, loading, error } = useCustomerSession();
  if (loading) return <div className="customer-auth-loading" role="status">Checking your customer account…</div>;
  if (!session) return <CustomerAuthPage initialMode="login" sessionError={error} />;
  return <CustomerAccountPage user={session.user} />;
}

export function CustomerMyBookingsRoute() {
  const { session, loading, error } = useCustomerSession();
  if (loading) return <div className="customer-auth-loading" role="status">Checking your customer account…</div>;
  if (!session) return <CustomerAuthPage initialMode="login" sessionError={error} />;
  return <CustomerMyBookingsPage user={session.user} />;
}

function CustomerMyBookingsPage({ user }: { user: User }) {
  const [bookings, setBookings] = useState<CustomerHistoryEntry[]>([]);
  const [bookingError, setBookingError] = useState('');
  const [payingAttemptId, setPayingAttemptId] = useState('');
  const [selectedPayment, setSelectedPayment] = useState<CustomerHistoryEntry | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [paymentMethodsError, setPaymentMethodsError] = useState('');
  const [proofError, setProofError] = useState('');
  const [proofNotice, setProofNotice] = useState('');
  const [refunds, setRefunds] = useState<Record<string, BookingRefund>>({});
  const [refundError, setRefundError] = useState('');
  const [dialog, setDialog] = useState<{ type: 'refund' | 'proof' | 'delete'; booking: CustomerHistoryEntry } | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [proofUrl, setProofUrl] = useState('');
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');

  useEffect(() => {
    let active = true;
    if (!supabase) return undefined;
    void loadPublicPaymentMethods(supabase).then((methods) => {
      if (active) {
        setPaymentMethods(methods);
        setPaymentMethodsError('');
      }
    }).catch((loadError: unknown) => {
      if (active) {
        console.error('Unable to load venue payment instructions.', loadError);
        setPaymentMethodsError(loadError instanceof Error ? loadError.message : 'Payment instructions could not be loaded.');
      }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const refreshBookingHistory = async () => {
      try {
        if (!supabase) throw new Error('Customer booking history is not configured.');
        const [bookingsResult, bookingAttemptsResult, productAttemptsResult] = await Promise.all([
          supabase.from('bookings').select('data, created_at')
          .eq('owner_id', user.id)
          .order('created_at', { ascending: false }),
          supabase.from('booking_payment_attempts')
            .select('id, reference, booking_data, expected_amount_cents, status, expires_at, payment_method, payment_reference, created_at')
            .eq('owner_id', user.id)
            .in('status', ['awaiting_approval', 'approved_to_pay', 'payment_submitted', 'pending', 'expired', 'rejected'])
            .order('created_at', { ascending: false }),
          supabase.from('customer_payment_attempts')
            .select('id, reference, product_type, details, expected_amount_cents, status, payment_method, payment_reference, created_at')
            .eq('owner_id', user.id)
            .in('status', ['awaiting_approval', 'approved_to_pay', 'payment_submitted', 'pending', 'expired', 'rejected'])
            .order('created_at', { ascending: false }),
        ]);
        if (bookingsResult.error) throw bookingsResult.error;
        if (bookingAttemptsResult.error) throw bookingAttemptsResult.error;
        if (productAttemptsResult.error) throw productAttemptsResult.error;
        const entries = (bookingsResult.data || []).map((row) => {
          if (!isCustomerHistoryEntry(row.data)) throw new Error('A booking record has invalid data.');
          const amount = Number(row.data.amount.replace(/[^\d.-]/g, ''));
          return {
            ...row.data,
            createdAt: row.created_at,
            amount: Number.isFinite(amount)
              ? `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : row.data.amount,
          };
        });
        const unpaidBookingRequests = (bookingAttemptsResult.data || []).map((row) => {
          if (typeof row.booking_data !== 'object' || row.booking_data === null || Array.isArray(row.booking_data)) {
            throw new Error('A booking request has invalid data.');
          }
          const booking = row.booking_data as Record<string, unknown>;
          const paymentWindowExpired = row.status === 'approved_to_pay'
            && typeof row.expires_at === 'string'
            && new Date(row.expires_at).getTime() <= Date.now();
          return {
            reference: row.reference,
            userId: user.id,
            email: typeof booking.email === 'string' ? booking.email : user.email || '',
            date: typeof booking.date === 'string' ? booking.date : '',
            court: typeof booking.court === 'string' ? booking.court : 'Court booking',
            time: typeof booking.time === 'string' ? booking.time : '',
            amount: `₱${(row.expected_amount_cents / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
            amountCents: row.expected_amount_cents,
            status: row.status,
            rejected: row.status === 'rejected',
            refundStatus: typeof booking.refundStatus === 'string' ? booking.refundStatus : undefined,
            paymentAttemptId: row.id,
            paymentRequestStatus: paymentWindowExpired ? 'expired' : row.status,
            productType: 'booking' as const,
            createdAt: row.created_at,
            expiresAt: row.expires_at,
            paymentMethod: row.payment_method || '',
            paymentReference: row.payment_reference || '',
            paymentProofRejectedReason: typeof booking.paymentProofRejectedReason === 'string'
              ? booking.paymentProofRejectedReason
              : '',
          };
        });
        const productRequests = (productAttemptsResult.data || []).map((row) => {
          if (typeof row.details !== 'object' || row.details === null || Array.isArray(row.details)) {
            throw new Error('A payment request has invalid data.');
          }
          if (row.product_type !== 'open_play' && row.product_type !== 'loyalty_membership') {
            throw new Error('A payment request has an unsupported product type.');
          }
          const details = row.details as Record<string, unknown>;
          const snapshot = typeof details.sessionSnapshot === 'object'
            && details.sessionSnapshot !== null
            && !Array.isArray(details.sessionSnapshot)
            ? details.sessionSnapshot as Record<string, unknown>
            : {};
          const isOpenPlay = row.product_type === 'open_play';
          const paymentWindowExpired = row.status === 'approved_to_pay'
            && typeof details.paymentExpiresAt === 'string'
            && new Date(details.paymentExpiresAt).getTime() <= Date.now();
          return {
            reference: row.reference,
            userId: user.id,
            email: typeof details.email === 'string' ? details.email : user.email || '',
            date: isOpenPlay && typeof details.sessionDate === 'string' ? details.sessionDate : 'Membership request',
            court: isOpenPlay && typeof snapshot.title === 'string' ? snapshot.title : 'Loyalty membership',
            time: isOpenPlay && typeof snapshot.time === 'string' ? snapshot.time : '',
            amount: `₱${(row.expected_amount_cents / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
            amountCents: row.expected_amount_cents,
            status: row.status,
            rejected: row.status === 'rejected',
            refundStatus: typeof details.refundStatus === 'string' ? details.refundStatus : undefined,
            paymentAttemptId: row.id,
            paymentRequestStatus: paymentWindowExpired ? 'expired' : row.status,
            productType: row.product_type,
            createdAt: row.created_at,
            expiresAt: typeof details.paymentExpiresAt === 'string' ? details.paymentExpiresAt : undefined,
            paymentMethod: row.payment_method || '',
            paymentReference: row.payment_reference || '',
            paymentProofRejectedReason: typeof details.paymentProofRejectedReason === 'string'
              ? details.paymentProofRejectedReason
              : '',
          };
        });
        const allEntries = [...entries, ...unpaidBookingRequests, ...productRequests]
          .sort((first, second) => new Date(second.createdAt || 0).getTime() - new Date(first.createdAt || 0).getTime());
                let refundMap: Record<string, BookingRefund> = {};
        let hidden = new Set<string>();
        let refundLoadError = '';
        try {
          [refundMap, hidden] = await Promise.all([loadMyRefunds(supabase), loadMyHiddenBookings(supabase)]);
        } catch (extrasError) {
          console.error('Unable to load refund records.', extrasError);
          refundLoadError = extrasError instanceof Error ? extrasError.message : 'Refund records could not be loaded.';
        }
        if (!active) return;
        setRefunds(refundMap);
        setRefundError(refundLoadError);
        setBookings(allEntries.filter((entry) => !hidden.has(entry.reference)));
        setBookingError('');
      } catch (historyError) {
        console.error('Unable to load shared customer booking history.', historyError);
        if (active) setBookingError(historyError instanceof Error ? historyError.message : 'Booking history could not be loaded.');
      }
    };

    void refreshBookingHistory();
    const timer = window.setInterval(() => { void refreshBookingHistory(); }, 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [user.email, user.id]);

  const statusForBooking = (booking: CustomerHistoryEntry) => {
    if (booking.status === 'Confirmed') return { label: 'Paid · Booked', className: 'paid' };
    if (booking.paymentRequestStatus === 'awaiting_approval') return { label: 'Awaiting venue approval · no payment taken', className: 'pending' };
    if (booking.paymentRequestStatus === 'approved_to_pay') {
      const expiry = booking.expiresAt ? new Date(booking.expiresAt) : null;
      const deadline = expiry && !Number.isNaN(expiry.getTime())
        ? ` · submit proof by ${expiry.toLocaleString('en-PH')}`
        : '';
      return { label: `Approved · use venue payment details${deadline}`, className: 'pending' };
    }
    if (booking.paymentRequestStatus === 'payment_submitted') return { label: 'Proof submitted · awaiting venue verification', className: 'pending' };
    if (booking.paymentRequestStatus === 'pending') return { label: 'Legacy payment pending · contact venue', className: 'pending' };
    if (booking.paymentRequestStatus === 'expired') return { label: 'Payment window expired · contact venue', className: 'cancelled' };
    if (booking.paymentRequestStatus === 'rejected') {
      return booking.refundStatus === 'manual_required'
        ? { label: 'Request rejected · you can request a refund', className: 'cancelled' }
        : { label: 'Not approved · no payment taken', className: 'cancelled' };
    }
    if (booking.rejected) return { label: 'Rejected', className: 'cancelled' };
    if (booking.status === 'Cancelled') return { label: 'Cancelled', className: 'cancelled' };
    return { label: 'Pending approval', className: 'pending' };
  };

  const payForRequest = async (booking: CustomerHistoryEntry) => {
    if (!supabase || !booking.paymentAttemptId || !booking.productType) return;
    setPayingAttemptId(booking.paymentAttemptId);
    setBookingError('');
    setProofError('');
    setPaymentMethodsError('');
    setSelectedPayment(booking);
    setPayingAttemptId('');
  };

  const submitProof = async (method: PaymentMethod, reference: string, proof: File) => {
    if (!supabase || !selectedPayment?.paymentAttemptId || !selectedPayment.productType) return;
    setPayingAttemptId(selectedPayment.paymentAttemptId);
    setProofError('');
    try {
      await submitCustomerPaymentProof(
        supabase,
        selectedPayment.productType,
        selectedPayment.paymentAttemptId,
        method.label,
        reference,
        proof,
      );
      setBookings((current) => current.map((booking) => booking.paymentAttemptId === selectedPayment.paymentAttemptId
        ? { ...booking, paymentRequestStatus: 'payment_submitted', paymentMethod: method.label, paymentReference: reference }
        : booking));
      setSelectedPayment(null);
      setProofNotice(`Payment proof for ${selectedPayment.reference} was submitted. The venue will confirm after checking its account.`);
    } catch (submissionError) {
      console.error('Unable to submit manual payment proof.', submissionError);
      setProofError(submissionError instanceof Error ? submissionError.message : 'Payment proof could not be submitted.');
    } finally {
      setPayingAttemptId('');
    }
  };

    const closeDialog = () => {
    setDialog(null);
    setDialogError('');
    setDialogBusy(false);
    setRefundReason('');
    setProofUrl('');
  };

  const openProofDialog = async (booking: CustomerHistoryEntry) => {
    const proofPath = refunds[booking.reference]?.proofPath;
    if (!supabase || !proofPath) return;
    setDialog({ type: 'proof', booking });
    setDialogError('');
    setProofUrl('');
    try {
      setProofUrl(await getRefundProofUrl(supabase, proofPath));
    } catch (proofLoadError) {
      console.error('Unable to open the refund proof.', proofLoadError);
      setDialogError(proofLoadError instanceof Error ? proofLoadError.message : 'The refund photo could not be opened.');
    }
  };

  const submitRefundRequest = async () => {
    if (!supabase || !dialog) return;
    setDialogBusy(true);
    setDialogError('');
    try {
      const saved = await requestBookingRefund(supabase, dialog.booking.reference, refundReason, dialog.booking.email || user.email || '');
      setRefunds((current) => ({ ...current, [saved.reference]: saved }));
      setProofNotice(`Refund requested for ${saved.reference}. The venue will send your money back and upload a photo here.`);
      closeDialog();
    } catch (requestError) {
      console.error('Unable to request the refund.', requestError);
      setDialogError(requestError instanceof Error ? requestError.message : 'Your refund request could not be sent.');
      setDialogBusy(false);
    }
  };

  const deleteBooking = async () => {
    if (!supabase || !dialog) return;
    setDialogBusy(true);
    setDialogError('');
    try {
      await hideMyBooking(supabase, dialog.booking.reference);
      setBookings((current) => current.filter((item) => item.reference !== dialog.booking.reference));
      closeDialog();
    } catch (deleteError) {
      console.error('Unable to delete the booking.', deleteError);
      setDialogError(deleteError instanceof Error ? deleteError.message : 'The booking could not be deleted.');
      setDialogBusy(false);
    }
  };
  
  return (
    <main className="customer-auth-page customer-account-page">
      <section className="customer-account-card">
        <a className="customer-auth-brand" href="/explore"><img src="/match-point-logo.jpg" alt="" /><span>Match Point</span></a>
        <div className="customer-account-heading">
          <span><CalendarDays size={17} /> MY BOOKINGS</span>
          <h1>My bookings</h1>
          <p>View your bookings. After you pay and upload proof, the venue verifies your payment and confirms your booking.</p>
        </div>
        <section className="customer-account-bookings">
          <div className="customer-account-bookings-heading">
            <div><h2>Bookings &amp; reservations</h2><p>Your reservations saved to your account.</p></div>
            <a className="customer-account-reserve" href="/court/court#booking"><CalendarPlus size={14} /> Reserve a court</a>
          </div>
          {bookingError && <p className="customer-auth-error" role="alert">{bookingError}</p>}
          {refundError && <p className="customer-auth-error" role="alert">{refundError}</p>}
          {!bookingError && bookings.length === 0 && <p className="customer-account-empty">No bookings or payment requests found for this account.</p>}
          {proofNotice && <p className="customer-auth-message" role="status">{proofNotice}</p>}
            {bookings.map((booking) => {
            const refund = refunds[booking.reference];
            const closed = booking.rejected || booking.status === 'Cancelled' || booking.paymentRequestStatus === 'rejected';
            const completed = booking.status === 'Confirmed' && bookingHasFinished(booking.date, booking.time, Date.now());
            return (
              <BookingHistoryCard
                key={booking.reference}
                booking={booking}
                status={refund?.status === 'refunded'
              ? {
                label: `Successfully refunded${refund.amount != null ? ` · ₱${refund.amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}`,
                className: 'paid',
              }
              : refund?.status === 'requested'
                ? { label: 'Refund requested · waiting for the venue', className: 'pending' }
                : statusForBooking(booking)}
                refund={refund}
                canRequestRefund={closed && booking.refundStatus === 'manual_required' && !refund}
                canDelete={
                  completed
                  || refund?.status === 'refunded'
                  || ((closed || booking.paymentRequestStatus === 'expired')
                    && booking.refundStatus !== 'manual_required'
                    && !refund)
                }
                onPay={booking.paymentRequestStatus === 'approved_to_pay'
                  ? () => { void payForRequest(booking); }
                  : undefined}
                onRequestRefund={() => { setRefundReason(''); setDialogError(''); setDialog({ type: 'refund', booking }); }}
                onViewProof={() => { void openProofDialog(booking); }}
                onDelete={() => { setDialogError(''); setDialog({ type: 'delete', booking }); }}
                paying={payingAttemptId === booking.paymentAttemptId}
              />
            );
          })}
        </section>
        <div className="customer-account-actions">
          <button type="button" className="customer-account-back" onClick={navigateBackToBookingPage}>
            <ArrowLeft size={15} /> Back
          </button>
        </div>
      </section>
      {selectedPayment && <div className="customer-crop-backdrop" role="presentation" onMouseDown={(event) => {
        if (event.target === event.currentTarget && !payingAttemptId) setSelectedPayment(null);
      }}>
        <section className="customer-delete-dialog manual-payment-dialog" role="dialog" aria-modal="true" aria-labelledby="manual-payment-title">
          <button type="button" className="customer-profile-edit" onClick={() => setSelectedPayment(null)} disabled={Boolean(payingAttemptId)}>Close</button>
          <h2 id="manual-payment-title">{selectedPayment.reference} · payment</h2>
          {paymentMethodsError && <p className="manual-payment-error" role="alert">{paymentMethodsError}</p>}
          <ManualPaymentPanel
            methods={paymentMethods}
            amountCents={selectedPayment.amountCents || 0}
            expiresAt={selectedPayment.expiresAt}
            rejectedReason={selectedPayment.paymentProofRejectedReason}
            submitting={payingAttemptId === selectedPayment.paymentAttemptId}
            error={proofError}
            onSubmit={(method, reference, proof) => { void submitProof(method, reference, proof); }}
          />
        </section>
      </div>}
             {dialog && <div className="customer-crop-backdrop" role="presentation" onMouseDown={(event) => {
        if (event.target === event.currentTarget && !dialogBusy) closeDialog();
      }}>
        <section className="customer-delete-dialog" role="dialog" aria-modal="true">
          {dialog.type === 'refund' && <>
            <h2>Request a refund</h2>
            <p>{dialog.booking.reference} · {dialog.booking.amount}. The venue will send the money back manually and upload a photo of the transfer here.</p>
            <label>Reason (optional)<textarea maxLength={500} value={refundReason} onChange={(event) => setRefundReason(event.target.value)} placeholder="e.g. Please refund to my GCash 09xx xxx xxxx" /></label>
          </>}
          {dialog.type === 'proof' && <>
            <h2>Refund proof</h2>
            <p>{dialog.booking.reference}{refunds[dialog.booking.reference]?.amount != null ? ` · Refunded ₱${refunds[dialog.booking.reference].amount?.toLocaleString('en-PH', { minimumFractionDigits: 2 })}` : ''}</p>
            {proofUrl ? <img className="customer-refund-photo" src={proofUrl} alt={`Refund proof for ${dialog.booking.reference}`} /> : !dialogError && <p>Loading photo…</p>}
            {refunds[dialog.booking.reference]?.adminNote && <p>Note from venue: {refunds[dialog.booking.reference].adminNote}</p>}
          </>}
          {dialog.type === 'delete' && <>
            <h2>Delete this booking?</h2>
            <p>{dialog.booking.reference} will be removed from your My Bookings list. The venue keeps its own records.</p>
          </>}
          {dialogError && <p className="customer-auth-error" role="alert">{dialogError}</p>}
          <div className="customer-profile-form-actions">
            <button type="button" className="customer-profile-cancel" onClick={closeDialog} disabled={dialogBusy}>{dialog.type === 'proof' ? 'Close' : 'Cancel'}</button>
            {dialog.type === 'refund' && <button type="button" className="customer-profile-save" disabled={dialogBusy} onClick={() => { void submitRefundRequest(); }}>{dialogBusy ? 'Sending…' : 'Send refund request'}</button>}
            {dialog.type === 'delete' && <button type="button" className="customer-delete-confirm" disabled={dialogBusy} onClick={() => { void deleteBooking(); }}><Trash2 size={14} /> {dialogBusy ? 'Deleting…' : 'Delete booking'}</button>}
          </div>
        </section>
      </div>}
    </main>
  );
}

function CustomerAccountPage({ user }: { user: User }) {
  const [signOutError, setSignOutError] = useState('');
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileName, setProfileName] = useState(() => getMetadataString(user, 'full_name'));
  const [profileEmail, setProfileEmail] = useState(user.email || '');
  const [profilePhone, setProfilePhone] = useState(() => getMetadataString(user, 'phone'));
  const [profileError, setProfileError] = useState('');
  const [profileMessage, setProfileMessage] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState('');
  const avatarPath = getMetadataString(user, 'avatar_path');

  useEffect(() => {
    if (!avatarPath || !supabase) {
      setAvatarUrl('');
      return undefined;
    }

    let active = true;
    supabase.storage.from(CUSTOMER_AVATAR_BUCKET).createSignedUrl(avatarPath, 60 * 60)
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          console.error('Unable to load the customer profile photo.', error);
          setProfileError('Profile photo could not be loaded. Please try again later.');
          return;
        }
        setAvatarUrl(data.signedUrl);
      })
      .catch((avatarError: unknown) => {
        if (!active) return;
        console.error('Unable to load the customer profile photo.', avatarError);
        setProfileError('Profile photo could not be loaded. Please try again later.');
      });

    return () => { active = false; };
  }, [user.id, avatarPath]);

  const signOut = async () => {
    if (!supabase) return;
    setSignOutError('');
    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.error('Unable to sign out the customer.', error);
        setSignOutError('We could not sign you out. Please try again.');
        return;
      }
      window.location.assign('/explore');
    } catch (signOutError) {
      console.error('Unable to sign out the customer.', signOutError);
      setSignOutError('We could not sign you out. Please try again.');
    }
  };

  const deleteAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (deleteConfirmation !== 'DELETE') {
      setDeleteError('Type DELETE to confirm account deletion.');
      return;
    }
    if (!supabase) {
      setDeleteError('Account deletion is not configured.');
      return;
    }

    setDeleteError('');
    setDeletingAccount(true);
    try {
      const { data, error } = await supabase.functions.invoke<{ deleted: boolean }>('delete-customer-account', {
        body: {},
      });
      if (error) throw error;
      if (data?.deleted !== true) throw new Error('The server did not confirm account deletion.');

      const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' });
      if (signOutError) console.error('Unable to clear the deleted customer session.', signOutError);
      window.location.assign('/explore');
    } catch (deleteError) {
      console.error('Unable to delete the customer account.', deleteError);
      setDeleteError(deleteError instanceof Error
        ? deleteError.message
        : 'Account could not be deleted. Please try again.');
      setDeletingAccount(false);
    }
  };

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase) {
      setProfileError('Customer profile updates are not configured.');
      return;
    }

    const name = profileName.trim();
    const email = profileEmail.trim().toLowerCase();
    if (!name || !email) {
      setProfileError('Name and email are required.');
      return;
    }

    setProfileError('');
    setProfileMessage('');
    setProfileSaving(true);
    try {
      const emailChanged = email !== (user.email || '').trim().toLowerCase();
      const profileMetadata: Record<string, unknown> = {
        ...user.user_metadata,
        full_name: name,
        phone: profilePhone.trim(),
      };
      const attributes: { email?: string; data: Record<string, unknown> } = {
        data: profileMetadata,
      };
      if (emailChanged) attributes.email = email;

      const { error } = await supabase.auth.updateUser(attributes);
      if (error) throw error;

      setProfileName(name);
      setProfilePhone(profilePhone.trim());
      setEditingProfile(false);
      setProfileMessage(emailChanged
        ? `Profile saved. Confirm the email change using the link sent to ${email}.`
        : 'Profile updated.');
    } catch (saveError) {
      console.error('Unable to update the customer profile.', saveError);
      setProfileError(saveError instanceof Error ? saveError.message : 'Profile could not be updated. Please try again.');
    } finally {
      setProfileSaving(false);
    }
  };

  const cancelProfileEdit = () => {
    setProfileName(getMetadataString(user, 'full_name'));
    setProfileEmail(user.email || '');
    setProfilePhone(getMetadataString(user, 'phone'));
    setProfileError('');
    setProfileMessage('');
    setEditingProfile(false);
  };

  const name = profileName || user.email || 'Customer';
  return (
    <main className="customer-auth-page customer-account-page">
      <section className="customer-account-card">
        <a className="customer-auth-brand" href="/explore"><img src="/match-point-logo.jpg" alt="" /><span>Match Point</span></a>
        <div className="customer-account-heading">
          <span><UserRound size={17} /> YOUR PROFILE</span>
          <h1>Hello, {name}</h1>
          <p>Manage your Match Point profile and bookings.</p>
        </div>
        <section className="customer-profile-editor">
          <div className="customer-avatar-editor">
            <div className="customer-avatar-preview">
              {avatarUrl
                ? <img src={avatarUrl} alt={`${name}'s profile`} />
                : <span>{name.slice(0, 1).toUpperCase()}</span>}
            </div>
            <div>
              <strong>Profile photo</strong>
              <small>Customer image uploads are limited to payment proof.</small>
            </div>
          </div>
          {editingProfile ? (
            <form className="customer-profile-form" onSubmit={(event) => { void saveProfile(event); }}>
              <label>Full name<input required autoComplete="name" value={profileName} onChange={(event) => setProfileName(event.target.value)} /></label>
              <label>Email<input required type="email" autoComplete="email" value={profileEmail} onChange={(event) => setProfileEmail(event.target.value)} /></label>
              <small className="customer-email-note">Changing your email requires confirmation from your new email address.</small>
              <label>Phone<input type="tel" autoComplete="tel" value={profilePhone} onChange={(event) => setProfilePhone(event.target.value)} /></label>
              <div className="customer-profile-form-actions">
                <button type="button" className="customer-profile-cancel" onClick={cancelProfileEdit}>Cancel</button>
                <button type="submit" className="customer-profile-save" disabled={profileSaving}>
                  <Save size={14} /> {profileSaving ? 'Saving…' : 'Save profile'}
                </button>
              </div>
            </form>
          ) : (
            <>
              <dl className="customer-account-details">
                <div><dt>Name</dt><dd>{profileName || 'Not provided'}</dd></div>
                <div><dt>Email</dt><dd>{user.email || 'Not provided'}</dd></div>
                <div><dt>Phone</dt><dd>{profilePhone || 'Not provided'}</dd></div>
              </dl>
              <button type="button" className="customer-profile-edit" onClick={() => { setProfileError(''); setProfileMessage(''); setEditingProfile(true); }}>
                <Pencil size={14} /> Edit profile
              </button>
            </>
          )}
          {profileError && <p className="customer-auth-error" role="alert">{profileError}</p>}
          {profileMessage && <p className="customer-auth-message" role="status">{profileMessage}</p>}
          {signOutError && <p className="customer-auth-error" role="alert">{signOutError}</p>}
          <div className="customer-profile-account-actions">
            <button type="button" className="customer-profile-delete" onClick={() => { setDeleteConfirmation(''); setDeleteError(''); setDeleteDialogOpen(true); }}>
              <Trash2 size={14} /> Delete account
            </button>
            <div className="customer-profile-account-actions-row">
              <button type="button" className="customer-profile-logout" onClick={() => { void signOut(); }}>
                <LogOut size={14} /> Log out
              </button>
              <button type="button" className="customer-account-back" onClick={navigateBackToCustomerPage}>
                <ArrowLeft size={15} /> Back
              </button>
            </div>
          </div>
        </section>
      </section>
      {deleteDialogOpen && (
        <div className="customer-crop-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !deletingAccount) setDeleteDialogOpen(false); }}>
          <section className="customer-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="customer-delete-title">
            <h2 id="customer-delete-title">Delete your account?</h2>
            <p>This permanently deletes your Match Point account and profile photo. Booking records may be retained by the venue.</p>
            <form onSubmit={(event) => { void deleteAccount(event); }}>
              <label>Type DELETE to confirm<input autoComplete="off" value={deleteConfirmation} onChange={(event) => setDeleteConfirmation(event.target.value)} /></label>
              {deleteError && <p className="customer-auth-error" role="alert">{deleteError}</p>}
              <div className="customer-profile-form-actions">
                <button type="button" className="customer-profile-cancel" onClick={() => setDeleteDialogOpen(false)} disabled={deletingAccount}>Keep account</button>
                <button type="submit" className="customer-delete-confirm" disabled={deletingAccount || deleteConfirmation !== 'DELETE'}>
                  <Trash2 size={14} /> {deletingAccount ? 'Deleting…' : 'Delete permanently'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}

function BookingHistoryCard({
  booking,
  status,
  refund,
  canRequestRefund,
  canDelete,
  onPay,
  onRequestRefund,
  onViewProof,
  onDelete,
  paying,
}: {
  booking: CustomerHistoryEntry;
  status: { label: string; className: string };
  refund?: BookingRefund;
  canRequestRefund: boolean;
  canDelete: boolean;
  onPay?: () => void;
  onRequestRefund: () => void;
  onViewProof: () => void;
  onDelete: () => void;
  paying: boolean;
}) {
  return (
    <article className="customer-booking-history-card">
      <div className="customer-booking-history-schedule">
        <span><CalendarDays size={15} /> {booking.date}</span>
        <strong>{booking.court} · {booking.time}</strong>
        <small className="customer-booking-ref">{booking.reference}</small>
      </div>
      <div className="customer-booking-history-payment">
        <strong>{booking.amount}</strong>
        <span className={`customer-booking-status ${status.className}`}>{status.label}</span>
        {onPay && <button type="button" className="customer-account-reserve" onClick={onPay} disabled={paying}>{paying ? 'Opening payment details…' : <><CreditCard size={14} /> Pay / upload proof</>}</button>}
        {canRequestRefund && <button type="button" className="customer-account-reserve" onClick={onRequestRefund}><Undo2 size={14} /> Request refund</button>}
        {refund?.status === 'refunded' && refund.proofPath && <button type="button" className="customer-account-reserve" onClick={onViewProof}><Eye size={14} /> View refund proof</button>}
        {canDelete && <button type="button" className="customer-booking-delete" onClick={onDelete}><Trash2 size={13} /> Delete</button>}
      </div>
    </article>
  );
}

export function CustomerPasswordResetPage() {
  const { session, loading, error: sessionError } = useCustomerSession();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setMessage('');
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!supabase) {
      setError('Password reset is not configured yet.');
      return;
    }

    setSubmitting(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        setError(updateError.message);
      } else {
        setPassword('');
        setConfirmPassword('');
        setMessage('Your password has been updated. You can now sign in with it.');
      }
    } catch (updateError) {
      console.error('Unable to update the account password.', updateError);
      setError('We could not update your password. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="customer-auth-page">
      <section className="customer-auth-card">
        <a className="customer-auth-brand" href="/explore"><img src="/match-point-logo.jpg" alt="" /><span>Match Point</span></a>
        <div className="customer-auth-heading">
          <span><ShieldCheck size={17} /> ACCOUNT SECURITY</span>
          <h1>Set a new password</h1>
          <p>Choose a new password with at least 8 characters.</p>
        </div>
        {loading && <p className="customer-auth-message" role="status">Verifying your password reset link…</p>}
        {!loading && !session && <p className="customer-auth-error" role="alert">{sessionError || 'This password reset link is invalid or has expired. Request a new one and try again.'}</p>}
        {message && <p className="customer-auth-message" role="status">{message}</p>}
        {!loading && session && <form onSubmit={(event) => { void submit(event); }}>
          <label>New password<input required type="password" autoComplete="new-password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" /></label>
          <label>Confirm new password<input required type="password" autoComplete="new-password" minLength={8} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Re-enter your new password" /></label>
          {error && <p className="customer-auth-error" role="alert">{error}</p>}
          <button className="customer-auth-submit" type="submit" disabled={submitting}>{submitting ? 'Updating…' : 'Update password'}</button>
        </form>}
        <a className="customer-auth-secondary" href="/customer-login">Back to sign in</a>
      </section>
    </main>
  );
}

export default CustomerAuthPage;
