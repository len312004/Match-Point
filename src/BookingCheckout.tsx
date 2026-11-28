import { FormEvent, useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronRight, Clock3, X } from 'lucide-react';
import { findActiveCustomerLoyaltyMember } from './customerLoyalty';
import type { CustomerLoyaltyMember } from './customerLoyalty';
import { getCompletedThreeHourFeeBlocks } from './courtPricing';
import './BookingCheckout.css';

export type CustomerPaymentMethod = {
  id: number;
  label: string;
  accountName: string;
  accountNumber: string;
  note: string;
  qrImage?: string;
};

export type CustomerBookingHold = {
  id: string;
  court: string;
  date: string;
  time: string;
  expiresAt: number;
};

type CheckoutStep = 'details' | 'payment' | 'submitted';

type BookingCustomerDetails = {
  name: string;
  email: string;
  phone: string;
  notes: string;
};

type BookingCheckoutProps = {
  initialCustomer: { userId: string; name: string; email: string; phone: string };
  court: string;
  date: string;
  time: string;
  durationHours: number;
  regularSubtotal: number;
  memberSubtotal: number;
  feePlan: 'per3Hours' | 'perBooking';
  feePayer: 'player' | 'venue';
  holdMinutes: number;
  loyaltyMembers: CustomerLoyaltyMember[];
  holdId: string;
  onHoldChange: (hold: CustomerBookingHold | null) => boolean | Promise<boolean>;
  onClose: () => void;
  onCreateCheckout: (customer: BookingCustomerDetails & { expectedAmountCents: number }) =>
    Promise<{ requestReference: string; expectedAmountCents: number }>;
};

const formatCurrency = (amount: number) =>
  `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function BookingCheckout({
  initialCustomer,
  court,
  date,
  time,
  durationHours,
  regularSubtotal,
  memberSubtotal,
  feePlan,
  feePayer,
  holdMinutes,
  loyaltyMembers,
  holdId,
  onHoldChange,
  onClose,
  onCreateCheckout,
}: BookingCheckoutProps) {
  const [step, setStep] = useState<CheckoutStep>('details');
  const [name, setName] = useState(initialCustomer.name);
  const [email, setEmail] = useState(initialCustomer.email);
  const [phone, setPhone] = useState(initialCustomer.phone);
  const [notes, setNotes] = useState('');
  const [policyAccepted, setPolicyAccepted] = useState(false);
  const [error, setError] = useState('');
  const [creatingCheckout, setCreatingCheckout] = useState(false);
  const [requestReference, setRequestReference] = useState('');
  const [remainingSeconds, setRemainingSeconds] = useState(Math.max(1, holdMinutes) * 60);
  const [holdExpiresAt, setHoldExpiresAt] = useState<number | null>(null);
  const isMember = Boolean(findActiveCustomerLoyaltyMember(
    initialCustomer.userId,
    initialCustomer.phone,
    initialCustomer.email,
    loyaltyMembers,
  ));
  const subtotal = isMember ? memberSubtotal : regularSubtotal;
  const feeBlocks = getCompletedThreeHourFeeBlocks(durationHours);
  const feeAmount = feePlan === 'perBooking' ? 18 : feeBlocks * 5;
  const playerTotal = subtotal + (feePayer === 'player' ? feeAmount : 0);
  const feeLabel = feePlan === 'perBooking'
    ? 'Convenience fee (per booking)'
    : feeBlocks > 0
      ? `Convenience fee (${feeBlocks} × 3h)`
      : 'Convenience fee (under 3h: no charge)';
  const timerLabel = useMemo(
    () => `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`,
    [remainingSeconds],
  );

  useEffect(() => {
    if (step !== 'payment' || holdExpiresAt === null) return undefined;
    const timer = window.setInterval(() => {
      setRemainingSeconds(Math.max(0, Math.ceil((holdExpiresAt - Date.now()) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [holdExpiresAt, step]);

  const beginPayment = async () => {
    const expiresAt = Date.now() + Math.max(1, holdMinutes) * 60 * 1000;
    const held = await onHoldChange({ id: holdId, court, date, time, expiresAt });
    if (!held) {
      setError('We could not hold your selected time. Please close checkout and try again.');
      return;
    }
    setRemainingSeconds(Math.max(1, holdMinutes) * 60);
    setHoldExpiresAt(expiresAt);
    setError('');
    setStep('payment');
  };

  const handleDetailsSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    await beginPayment();
  };

  const handlePaymentSubmit = async () => {
    setError('');
    if (remainingSeconds <= 0) {
      setError('Your slot hold expired. Close this checkout and select the time again.');
      return;
    }

    setCreatingCheckout(true);
    try {
      const { requestReference: reference, expectedAmountCents } = await onCreateCheckout({
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim(),
        notes: notes.trim(),
        expectedAmountCents: Math.round(playerTotal * 100),
      });
      if (expectedAmountCents !== Math.round(playerTotal * 100)) {
        throw new Error('The booking price changed. Close checkout and review the updated price.');
      }
      setRequestReference(reference);
      setStep('submitted');
    } catch (checkoutError) {
      console.error('Unable to submit the booking request.', checkoutError);
      setError(checkoutError instanceof Error
        ? checkoutError.message
        : 'Your booking request could not be submitted. Please try again.');
    } finally {
      setCreatingCheckout(false);
    }
  };

  const handleClose = () => {
    void onHoldChange(null);
    onClose();
  };

  return (
    <div
      className="checkout-backdrop"
      role="presentation"
      onClick={(event) => { if (event.target === event.currentTarget) handleClose(); }}
    >
      <section className="checkout-dialog" role="dialog" aria-modal="true" aria-labelledby="checkout-title">
        <button className="checkout-close" aria-label="Close checkout" onClick={handleClose} disabled={creatingCheckout}>
          <X size={17} />
        </button>

        {step === 'details' && (
          <form onSubmit={(event) => { void handleDetailsSubmit(event); }}>
            <h2 id="checkout-title">Complete Your Booking</h2>
            <p className="checkout-subtitle">
              Review your selection and send a booking request to the venue. You will only pay if the venue approves it. Active loyalty members automatically receive up to ₱50 off per booked hour.
            </p>
            <div className="checkout-summary">
              <strong className="checkout-date"><CalendarDays size={14} /> {date}</strong>
              <div><span>{court} <small>{time}</small></span><b>{formatCurrency(regularSubtotal)}</b></div>
              {isMember && <div><span>Loyalty savings</span><b>-{formatCurrency(regularSubtotal - subtotal)}</b></div>}
              <div><span>Subtotal</span><b>{formatCurrency(subtotal)}</b></div>
              <div>
                <span>{feeLabel}{feePayer === 'venue' ? ' · covered by venue' : ''}</span>
                <b>{feePayer === 'venue' ? '₱0.00' : formatCurrency(feeAmount)}</b>
              </div>
              <div className="checkout-total"><span>Total</span><b>{formatCurrency(playerTotal)}</b></div>
            </div>
            <label className="checkout-field">
              Name
              <input required maxLength={120} autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Your full name" />
            </label>
            <label className="checkout-field">
              Email
              <input required maxLength={254} type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
            </label>
            <label className="checkout-field">
              Phone
              <input required maxLength={40} type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+63 9xx xxx xxxx" />
            </label>
            <label className="checkout-field">
              Notes (optional)
              <textarea maxLength={500} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Any special requests..." />
            </label>
            <label className="checkout-policy">
              <input required type="checkbox" checked={policyAccepted} onChange={(event) => setPolicyAccepted(event.target.checked)} />
              <span>I confirm my booking details and accept the venue&apos;s booking policy.</span>
            </label>
            {error && <p className="checkout-error">{error}</p>}
            <button type="submit" className="checkout-primary">Continue <ChevronRight size={16} /></button>
            <small className="checkout-hold-note">
              {isMember ? 'Active loyalty discount applied. ' : ''}
              No payment is taken until the venue approves your request.
            </small>
          </form>
        )}

        {step === 'payment' && (
          <div>
            <h2 id="checkout-title">Submit booking request</h2>
            <div className={`checkout-countdown${remainingSeconds < 60 ? ' urgent' : ''}`}>
              <Clock3 size={15} /> Request form expires in: <strong>{timerLabel}</strong>
            </div>
            <div className="checkout-summary">
              <strong className="checkout-date"><CalendarDays size={14} /> {date}</strong>
              <div><span>{court} <small>{time}</small></span><b>{formatCurrency(subtotal)}</b></div>
              {isMember && <div><span>Loyalty savings</span><b>-{formatCurrency(regularSubtotal - subtotal)}</b></div>}
              <div><span>Subtotal</span><b>{formatCurrency(subtotal)}</b></div>
              <div>
                <span>{feeLabel}{feePayer === 'venue' ? ' · covered by venue' : ''}</span>
                <b>{feePayer === 'venue' ? '₱0.00' : formatCurrency(feeAmount)}</b>
              </div>
              <div className="checkout-total"><span>Amount due if approved</span><b>{formatCurrency(playerTotal)}</b></div>
            </div>
            <div className="checkout-payment-method">
              <strong>Manual payment happens after approval</strong>
              <span>The venue reviews your request first. If approved, its payment instructions will appear in My Bookings.</span>
            </div>
            <ol className="checkout-steps">
              <li>Your booking request is sent to the venue without payment.</li>
              <li>If approved, the slot is held for 24 hours while you pay directly and upload proof.</li>
              <li>The booking is confirmed after the venue verifies the transfer in its account.</li>
            </ol>
            {error && <p className="checkout-error">{error}</p>}
            {remainingSeconds <= 0 ? (
              <button type="button" className="checkout-primary" onClick={handleClose}>
                Request form expired — close and try again
              </button>
            ) : (
              <button
                type="button"
                className="checkout-primary"
                onClick={() => { void handlePaymentSubmit(); }}
                disabled={creatingCheckout}
              >
                {creatingCheckout ? 'Submitting request…' : 'Send request for approval'}
              </button>
            )}
          </div>
        )}
        {step === 'submitted' && (
          <div className="checkout-submitted" role="status">
            <h2 id="checkout-title">Request submitted</h2>
            <p>Your booking request is awaiting venue approval. Your time is held for up to 24 hours. No payment has been taken.</p>
            <strong>Reference: {requestReference}</strong>
            <p>If approved, open My Bookings to view the venue payment details and upload proof within 24 hours.</p>
            <button type="button" className="checkout-primary" onClick={onClose}>Done</button>
          </div>
        )}
      </section>
    </div>
  );
}

export default BookingCheckout;
