import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Clock3, CircleAlert } from 'lucide-react';
import { supabaseCustomer } from './supabaseClient';
import './CustomerPaymentReturnPage.css';

type PaymentAttemptStatus = {
  reference: string;
  status: string;
  refund_status: string;
  booking_reference: string | null;
  refund_error: string | null;
  product_type?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPaymentAttemptStatus = (value: unknown): value is PaymentAttemptStatus =>
  isRecord(value)
  && typeof value.status === 'string'
  && typeof value.refund_status === 'string'
  && typeof value.reference === 'string'
  && (value.booking_reference === null || typeof value.booking_reference === 'string')
  && (value.refund_error === null || typeof value.refund_error === 'string')
  && (value.product_type === undefined || typeof value.product_type === 'string');

function CustomerPaymentReturnPage() {
  const searchParams = new URLSearchParams(window.location.search);
  const attemptId = searchParams.get('attempt') || '';
  const productPayment = searchParams.get('type') === 'product';
  const [attempt, setAttempt] = useState<PaymentAttemptStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastChecked, setLastChecked] = useState<Date | null>(null);

  const checkStatus = useCallback(async () => {
    if (!supabaseCustomer) {
      setError('Secure payments are not configured. Please contact the venue.');
      setLoading(false);
      return;
    }
    if (!attemptId) {
      setError('This payment return link is missing its payment reference.');
      setLoading(false);
      return;
    }

    const { data: { user }, error: authError } = await supabaseCustomer.auth.getUser();
    if (authError) {
      setError('Your sign-in session could not be verified. Sign in again to check this payment.');
      setLoading(false);
      return;
    }
    if (!user) {
      setError('Sign in to view the result of your payment.');
      setLoading(false);
      return;
    }

    const { data, error: queryError } = productPayment
      ? await supabaseCustomer
        .from('customer_payment_attempts')
        .select('reference, status, refund_status, target_reference, refund_error, product_type')
        .eq('id', attemptId)
        .maybeSingle()
      : await supabaseCustomer
        .from('booking_payment_attempts')
        .select('reference, status, refund_status, booking_reference, refund_error')
        .eq('id', attemptId)
        .maybeSingle();
    if (queryError) {
      setError('The payment status could not be loaded. Please try again.');
      setLoading(false);
      return;
    }
    const attemptData = productPayment && isRecord(data)
      ? { ...data, booking_reference: 'target_reference' in data ? data.target_reference : null }
      : data;
    if (!isPaymentAttemptStatus(attemptData)) {
      setError('No payment attempt was found for this return link.');
      setLoading(false);
      return;
    }
    setAttempt(attemptData);
    setError('');
    setLastChecked(new Date());
    setLoading(false);
  }, [attemptId, productPayment]);

  useEffect(() => {
    let active = true;
    let checking = false;
    const startedAt = Date.now();
    const refresh = async () => {
      if (checking || !active) return;
      checking = true;
      await checkStatus();
      checking = false;
    };
    void refresh();
    const interval = window.setInterval(() => {
      const finalStatus = attempt?.status === 'checkout_failed'
        || ['succeeded', 'failed', 'review_required', 'manual_required'].includes(attempt?.refund_status || '');
      if (active && !finalStatus && Date.now() - startedAt < 60_000) {
        void refresh();
      }
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [attempt?.refund_status, attempt?.status, checkStatus]);

  const refundInProgress = attempt?.refund_status === 'submitting' || attempt?.refund_status === 'processing';
  const refundComplete = attempt?.refund_status === 'succeeded' || attempt?.status === 'refunded';
  const refundNeedsHelp = ['failed', 'review_required', 'manual_required'].includes(attempt?.refund_status || '');
  const completed = attempt?.status === 'paid' && !refundInProgress && !refundNeedsHelp;

  return (
    <main className="payment-return-page">
      <section className="payment-return-card" aria-live="polite">
        <img src="/match-point-logo.jpg" alt="" />
        {loading ? (
          <>
            <Clock3 size={30} className="payment-return-waiting" />
            <h1>Checking your payment</h1>
            <p>We are waiting for secure confirmation from PayMongo.</p>
          </>
        ) : refundComplete ? (
          <>
            <CheckCircle2 size={34} className="payment-return-success" />
            <h1>Payment refunded</h1>
            <p>The payment could not be applied to your request and PayMongo confirmed the refund to your GCash wallet.</p>
            <strong className="payment-return-reference">Payment reference: {attempt?.reference}</strong>
          </>
        ) : refundInProgress ? (
          <>
            <Clock3 size={30} className="payment-return-waiting" />
            <h1>Refund processing</h1>
            <p>PayMongo received the payment, but your request could not be completed. The refund is being processed.</p>
            <strong className="payment-return-reference">Payment reference: {attempt?.reference}</strong>
          </>
        ) : refundNeedsHelp ? (
          <>
            <CircleAlert size={34} className="payment-return-alert" />
            <h1>Refund needs attention</h1>
            <p>Your payment could not be applied to your request. Contact the venue and provide this payment reference.</p>
            <strong className="payment-return-reference">Payment reference: {attempt?.reference}</strong>
            {attempt?.refund_error && <small>{attempt.refund_error}</small>}
          </>
        ) : completed ? (
          <>
            <CheckCircle2 size={34} className="payment-return-success" />
            <h1>{attempt?.product_type === 'open_play' ? 'Spot request sent' : attempt?.product_type === 'loyalty_membership' ? 'Membership request sent' : 'Payment confirmed'}</h1>
            <p>{attempt?.product_type === 'open_play'
              ? 'Your GCash payment is confirmed. The host will review your registration shortly.'
              : attempt?.product_type === 'loyalty_membership'
                ? 'Your GCash payment is confirmed. The venue will review and activate your membership.'
                : 'Your booking request has been sent to the venue and is pending approval.'}</p>
            <strong className="payment-return-reference">{attempt?.product_type ? 'Payment reference' : 'Booking reference'}: {attempt?.product_type ? attempt.reference : attempt?.booking_reference || attempt?.reference}</strong>
          </>
        ) : (
          <>
            <Clock3 size={30} className="payment-return-waiting" />
            <h1>{attempt ? 'Payment not confirmed yet' : 'Payment status unavailable'}</h1>
            <p>
              {attempt?.status === 'checkout_failed'
                ? 'PayMongo could not start this checkout. Return to the previous page and try again.'
                : 'A return to this page does not confirm payment. If you completed GCash payment, wait here while PayMongo sends confirmation.'}
            </p>
          </>
        )}
        {error && <p className="payment-return-error" role="alert">{error}</p>}
        {!loading && !completed && !refundComplete && (
          <button type="button" className="payment-return-check" onClick={() => { setLoading(true); void checkStatus(); }}>
            Check payment status
          </button>
        )}
        {lastChecked && <small className="payment-return-checked">Last checked {lastChecked.toLocaleTimeString()}</small>}
        <a href="/my-bookings">Go to my bookings</a>
        <a href="/explore">Return to courts</a>
      </section>
    </main>
  );
}

export default CustomerPaymentReturnPage;
