import { FormEvent, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Check,
  ChevronRight,
  Clock3,
  Copy,
  Upload,
  X,
} from 'lucide-react';
import { findActiveCustomerLoyaltyMember } from './customerLoyalty';
import type { CustomerLoyaltyMember } from './customerLoyalty';
import PaymentQrViewer from './PaymentQrViewer';
import { getCompletedThreeHourFeeBlocks } from './courtPricing';
import './BookingCheckout.css';

export type CustomerBookingRecord = {
  reference: string;
  userId?: string;
  date: string;
  customer: string;
  email: string;
  phone: string;
  notes: string;
  initials: string;
  customerType: 'Member' | 'Regular';
  court: string;
  time: string;
  duration: string;
  amount: string;
  feeAmount: number;
  feePayer: 'player' | 'venue';
  feePlan: 'per3Hours' | 'perBooking';
  feeBlocks: number;
  status: 'Pending' | 'Confirmed' | 'Cancelled';
  paymentMethod: string;
  proofImage: string;
  paymentReference: string;
};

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

type CheckoutStep = 'details' | 'reminder' | 'payment' | 'received';

type BookingCheckoutProps = {
  initialCustomer: { userId: string; name: string; email: string; phone: string };
  court: string;
  date: string;
  referenceDate: Date;
  time: string;
  durationHours: number;
  regularSubtotal: number;
  memberSubtotal: number;
  feePlan: 'per3Hours' | 'perBooking';
  feePayer: 'player' | 'venue';
  holdMinutes: number;
  paymentMethods: CustomerPaymentMethod[];
  loyaltyMembers: CustomerLoyaltyMember[];
  holdId: string;
  onHoldChange: (hold: CustomerBookingHold | null) => boolean | Promise<boolean>;
  onClose: () => void;
  onComplete: (booking: CustomerBookingRecord) => boolean | Promise<boolean>;
};

const formatCurrency = (amount: number) => `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const readImage = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === 'string') resolve(reader.result);
    else reject(new Error('The selected proof image could not be read.'));
  };
  reader.onerror = () => reject(new Error('The selected proof image could not be read.'));
  reader.readAsDataURL(file);
});

const makeReference = (date: Date) => {
  const datePart = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  const sequence = String(Date.now()).slice(-4);
  return `RSV-${datePart}-${sequence}`;
};

function BookingCheckout({
  initialCustomer,
  court,
  date,
  referenceDate,
  time,
  durationHours,
  regularSubtotal,
  memberSubtotal,
  feePlan,
  feePayer,
  holdMinutes,
  paymentMethods,
  loyaltyMembers,
  holdId,
  onHoldChange,
  onClose,
  onComplete,
}: BookingCheckoutProps) {
  const activeMethods = paymentMethods.filter((method) => method.label.trim() || method.accountNumber.trim());
  const [step, setStep] = useState<CheckoutStep>('details');
  const [name, setName] = useState(initialCustomer.name);
  const [email, setEmail] = useState(initialCustomer.email);
  const [phone, setPhone] = useState(initialCustomer.phone);
  const [notes, setNotes] = useState('');
  const [policyAccepted, setPolicyAccepted] = useState(false);
  const [skipReminder, setSkipReminder] = useState(false);
  const [proofImage, setProofImage] = useState('');
  const [proofName, setProofName] = useState('');
  const [paymentReference, setPaymentReference] = useState('');
  const [proofAttested, setProofAttested] = useState(false);
  const [error, setError] = useState('');
  const [reference, setReference] = useState('');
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
  const selectedMethod = activeMethods[0];
  const feeLabel = feePlan === 'perBooking'
    ? 'Convenience fee (per booking)'
    : feeBlocks > 0
      ? `Convenience fee (${feeBlocks} × 3h)`
      : 'Convenience fee (under 3h: no charge)';
  const timerLabel = useMemo(() => `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`, [remainingSeconds]);
  const paymentIsConfigured = Boolean(selectedMethod && (selectedMethod.qrImage || selectedMethod.accountNumber.trim()));

  useEffect(() => {
    if (step !== 'payment' || holdExpiresAt === null) return undefined;
    const timer = window.setInterval(() => {
      setRemainingSeconds(Math.max(0, Math.ceil((holdExpiresAt - Date.now()) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [holdExpiresAt, step]);

  useEffect(() => {
    if (step !== 'payment') return undefined;
    return () => {
      void onHoldChange(null);
    };
  }, [onHoldChange, step]);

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
    let hideReminder = false;
    try {
      hideReminder = localStorage.getItem('match-point-hide-payment-reminder') === 'true';
    } catch (storageError) {
      console.error('Unable to read the payment reminder preference.', storageError);
    }
    if (hideReminder) await beginPayment();
    else setStep('reminder');
  };

  const continueFromReminder = async () => {
    if (skipReminder) {
      try {
        localStorage.setItem('match-point-hide-payment-reminder', 'true');
      } catch (storageError) {
        console.error('Unable to save the payment reminder preference.', storageError);
        setError('We could not save this preference, but you can continue with payment.');
      }
    }
    await beginPayment();
  };

  const handleProofChange = async (file?: File) => {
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
      console.error('Unable to read the payment proof image.', readError);
      setError('The selected screenshot could not be opened. Please choose another image.');
    }
  };

  const handlePaymentSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (remainingSeconds <= 0) {
      setError('Your slot hold expired. Close this checkout and select the time again.');
      return;
    }
    if (!proofImage) {
      setError('Upload your payment screenshot before submitting the booking.');
      return;
    }
    if (!paymentReference.trim() || !proofAttested) {
      setError('Enter the payment reference and confirm that the proof is an unedited screenshot of a completed payment.');
      return;
    }

    const initials = name.trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
    const booking: CustomerBookingRecord = {
      reference: makeReference(referenceDate),
      date,
      customer: name.trim(),
      email: email.trim(),
      phone: phone.trim(),
      notes: notes.trim(),
      initials,
      customerType: isMember ? 'Member' : 'Regular',
      court,
      time,
      duration: `(${durationHours}h)`,
      amount: formatCurrency(subtotal),
      feeAmount,
      feePayer,
      feePlan,
      feeBlocks,
      status: 'Pending',
      paymentMethod: selectedMethod?.label || 'Manual payment',
      proofImage,
      paymentReference: paymentReference.trim(),
    };

    try {
      if (!await onComplete(booking)) {
        setError('We could not save this booking. Please try again.');
        return;
      }
    } catch (saveError) {
      console.error('Unable to submit the customer booking.', saveError);
      setError(saveError instanceof Error ? saveError.message : 'We could not save this booking. Please try again.');
      return;
    }
    setReference(booking.reference);
    setStep('received');
  };

  const copyAccountNumber = async () => {
    if (!selectedMethod?.accountNumber) return;
    try {
      await navigator.clipboard.writeText(selectedMethod.accountNumber);
    } catch (copyError) {
      console.error('Unable to copy the venue payment account.', copyError);
      setError('Could not copy the account number. Please copy it manually.');
    }
  };

  return (
    <div className="checkout-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget && step !== 'payment') onClose(); }}>
      <section className="checkout-dialog" role="dialog" aria-modal="true" aria-labelledby="checkout-title">
        <button className="checkout-close" aria-label="Close checkout" onClick={onClose}><X size={17} /></button>

        {step === 'details' && (
          <form onSubmit={handleDetailsSubmit}>
            <h2 id="checkout-title">Complete Your Booking</h2>
            <p className="checkout-subtitle">Review your selection and continue to payment. Enter your registered phone or email to apply member pricing.</p>
            <div className="checkout-summary">
              <strong className="checkout-date"><CalendarDays size={14} /> {date}</strong>
              <div><span>{court} <small>{time}</small></span><b>{formatCurrency(subtotal)}</b></div>
              <div><span>Subtotal</span><b>{formatCurrency(subtotal)}</b></div>
              <div><span>{feeLabel}{feePayer === 'venue' ? ' · covered by venue' : ''}</span><b>{feePayer === 'venue' ? '₱0.00' : formatCurrency(feeAmount)}</b></div>
              <div className="checkout-total"><span>Total</span><b>{formatCurrency(playerTotal)}</b></div>
            </div>
            <div className="checkout-reminder-note"><strong>Reminder</strong><span>Bookings are final — no refunds, cancellations, or rescheduling, except when a calamity makes the court unplayable.</span></div>
            <label className="checkout-field">Name<input required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Your full name" /></label>
            <label className="checkout-field">Email<input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
            <label className="checkout-field">Phone<input required type="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+63 9xx xxx xxxx" /></label>
            <label className="checkout-field">Notes (optional)<textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Any special requests..." /></label>
            <label className="checkout-policy"><input required type="checkbox" checked={policyAccepted} onChange={(event) => setPolicyAccepted(event.target.checked)} /><span>I confirm my booking details and accept the venue&apos;s booking policy.</span></label>
            {error && <p className="checkout-error">{error}</p>}
            <button type="submit" className="checkout-primary">Continue to Payment <ChevronRight size={16} /></button>
            <small className="checkout-hold-note">{isMember ? 'Member pricing applied. ' : ''}Your selected slots will be held for {holdMinutes} minutes while you pay.</small>
          </form>
        )}

        {step === 'reminder' && (
          <div className="checkout-proof-reminder">
            <span className="checkout-warning-icon"><AlertTriangle size={23} /></span>
            <h2 id="checkout-title">Don&apos;t forget your proof of payment!</h2>
            <p>After paying, take a screenshot and upload it right away. The venue can&apos;t confirm your booking until the payment proof is submitted.</p>
            <div className="checkout-proof-tips">
              <div><strong>Take a clear screenshot</strong><span>Make sure the amount, date, and transaction details are visible.</span></div>
              <div><strong>Upload it immediately</strong><span>Your booking remains pending until the venue verifies your payment.</span></div>
            </div>
            <label className="checkout-policy checkout-skip"><input type="checkbox" checked={skipReminder} onChange={(event) => setSkipReminder(event.target.checked)} /><span>Don&apos;t show this again</span></label>
            {error && <p className="checkout-error">{error}</p>}
            <button className="checkout-primary" onClick={continueFromReminder}>I understand, I&apos;ll upload my proof <ChevronRight size={16} /></button>
          </div>
        )}

        {step === 'payment' && (
          <form onSubmit={handlePaymentSubmit}>
            <h2 id="checkout-title">Send payment and upload your screenshot</h2>
            <div className={`checkout-countdown${remainingSeconds < 60 ? ' urgent' : ''}`}><Clock3 size={15} /> Time remaining: <strong>{timerLabel}</strong></div>
            {paymentIsConfigured && selectedMethod ? (
              <div className="checkout-payment-method">
                {selectedMethod.qrImage
                  ? <PaymentQrViewer imageClassName="checkout-payment-qr" src={selectedMethod.qrImage} label={selectedMethod.label} />
                  : <div className="checkout-no-qr">No payment QR has been added. Use the account details below.</div>}
                <strong>{selectedMethod.label}</strong>
                <span>{selectedMethod.accountName || 'Account name not provided'}</span>
                <div className="checkout-pay-amount"><small>Amount to pay</small><strong>{formatCurrency(playerTotal)}</strong><span>Includes {feePayer === 'player' ? formatCurrency(feeAmount) : 'no'} convenience fee</span></div>
                {selectedMethod.accountNumber && <div className="checkout-account"><span><small>Account number / handle</small><strong>{selectedMethod.accountNumber}</strong></span><button type="button" aria-label="Copy account number" onClick={copyAccountNumber}><Copy size={15} /></button></div>}
                {selectedMethod.note && <p className="checkout-method-note">{selectedMethod.note}</p>}
              </div>
            ) : (
              <p className="checkout-error">The venue has not configured usable payment details yet. Please contact the venue before paying.</p>
            )}
            <ol className="checkout-steps">
              <li>Pay the exact amount shown above.</li>
              <li>Take a screenshot of your payment confirmation.</li>
              <li>Upload the screenshot below.</li>
              <li>The venue will verify the transaction in its payment account.</li>
            </ol>
            <label className="checkout-field">Payment reference number<input required maxLength={80} value={paymentReference} onChange={(event) => { setPaymentReference(event.target.value); setProofAttested(false); }} placeholder="Reference from your completed payment" /></label>
            <p className="checkout-method-note">Screenshots can be edited. The venue must verify the reference and amount in its official payment account.</p>
            <label className={`checkout-proof-upload${proofImage ? ' has-image' : ''}`}>
              {proofImage ? <img src={proofImage} alt="Payment screenshot preview" /> : <><Upload size={19} /><span>Tap to upload payment screenshot</span><small>JPG, PNG, or WebP · max 2 MB</small></>}
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { void handleProofChange(event.target.files?.[0]); }} />
            </label>
            {proofName && <div className="checkout-proof-name"><Check size={14} /> {proofName}<button type="button" aria-label="Remove payment screenshot" onClick={() => { setProofImage(''); setProofName(''); setProofAttested(false); }}><X size={14} /></button></div>}
            <label className="checkout-policy"><input required type="checkbox" checked={proofAttested} onChange={(event) => setProofAttested(event.target.checked)} /><span>I confirm this is an unedited screenshot of my completed payment and the reference is accurate.</span></label>
            {error && <p className="checkout-error">{error}</p>}
            {remainingSeconds <= 0 ? (
              <button type="button" className="checkout-primary" onClick={onClose}>Hold expired — choose another slot</button>
            ) : (
              <button type="submit" className="checkout-primary" disabled={!paymentIsConfigured || !proofImage || !paymentReference.trim() || !proofAttested}>Submit Booking</button>
            )}
          </form>
        )}

        {step === 'received' && (
          <div className="checkout-received">
            <span className="checkout-received-icon"><Check size={22} /></span>
            <h2 id="checkout-title">Booking Received!</h2>
            <p>Your payment is being reviewed. We&apos;ll confirm your booking shortly.</p>
            <small>Reference Code</small>
            <strong className="checkout-reference">{reference}</strong>
            <span>Keep this reference for your records.</span>
            <button className="checkout-primary" onClick={onClose}>Done</button>
          </div>
        )}
      </section>
    </div>
  );
}

export default BookingCheckout;
