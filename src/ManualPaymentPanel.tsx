import { ChangeEvent, FormEvent, useState } from 'react';
import { Clock3, ImagePlus, Upload } from 'lucide-react';
import type { PaymentMethod } from './paymentMethods';
import './ManualPaymentPanel.css';

type ManualPaymentPanelProps = {
  methods: PaymentMethod[];
  amountCents: number;
  expiresAt?: string;
  rejectedReason?: string;
  submitting: boolean;
  error: string;
  onSubmit: (method: PaymentMethod, reference: string, proof: File) => void;
};

const formatCurrency = (amount: number) =>
  `₱${(amount / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function ManualPaymentPanel({
  methods,
  amountCents,
  expiresAt,
  rejectedReason,
  submitting,
  error,
  onSubmit,
}: ManualPaymentPanelProps) {
  const [selectedMethodId, setSelectedMethodId] = useState(methods[0]?.id ?? -1);
  const [paymentReference, setPaymentReference] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [validationError, setValidationError] = useState('');
  const selectedMethod = methods.find((method) => method.id === selectedMethodId) || methods[0];
  const deadline = expiresAt ? new Date(expiresAt) : null;

  const selectProof = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] || null;
    if (file && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setProof(null);
      setValidationError('Choose a JPG, PNG, or WebP screenshot.');
      return;
    }
    if (file && file.size > 2 * 1024 * 1024) {
      setProof(null);
      setValidationError('The screenshot must be no larger than 2 MB.');
      return;
    }
    setProof(file);
    setValidationError('');
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedMethod || !proof) return;
    if (validationError) return;
    onSubmit(selectedMethod, paymentReference.trim(), proof);
  };

  return (
    <section className="manual-payment-panel">
      <header>
        <span>MANUAL PAYMENT</span>
        <h2>Pay the venue directly</h2>
        <p>Use one of the venue’s payment methods below. After sending the exact amount, upload your proof for admin verification.</p>
      </header>
      <div className="manual-payment-amount">
        <span>Amount due</span>
        <strong>{formatCurrency(amountCents)}</strong>
      </div>
      {deadline && !Number.isNaN(deadline.getTime()) && (
        <p className="manual-payment-deadline"><Clock3 size={14} /> Submit proof by {deadline.toLocaleString('en-PH')}</p>
      )}
      {rejectedReason && <p className="manual-payment-rejected" role="alert">{rejectedReason} You may submit corrected proof before the new deadline.</p>}
      {methods.length === 0 ? (
        <p className="manual-payment-error" role="alert">The venue has not added payment instructions yet. Contact the venue before sending money.</p>
      ) : (
        <form onSubmit={submit}>
          <label className="manual-payment-select">
            Payment method
            <select value={selectedMethod?.id ?? ''} onChange={(event) => setSelectedMethodId(Number(event.target.value))}>
              {methods.map((method) => <option value={method.id} key={method.id}>{method.label}</option>)}
            </select>
          </label>
          {selectedMethod && (
            <div className="manual-payment-method">
              {selectedMethod.qrImage && <img src={selectedMethod.qrImage} alt={`${selectedMethod.label} payment QR`} />}
              <strong>{selectedMethod.label}</strong>
              {selectedMethod.accountName && <span>Account name: {selectedMethod.accountName}</span>}
              {selectedMethod.accountNumber && <span>Account number: {selectedMethod.accountNumber}</span>}
              {selectedMethod.note && <small>{selectedMethod.note}</small>}
            </div>
          )}
          <label className="manual-payment-reference">
            Transfer reference (optional)
            <input maxLength={160} value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Reference number from your payment app" />
          </label>
          <label className="manual-payment-proof">
            <ImagePlus size={19} />
            <strong>{proof ? proof.name : 'Choose payment screenshot'}</strong>
            <small>JPG, PNG or WebP · maximum 2 MB</small>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              required
              onChange={selectProof}
            />
          </label>
          {validationError && <p className="manual-payment-error" role="alert">{validationError}</p>}
          {error && <p className="manual-payment-error" role="alert">{error}</p>}
          <p className="manual-payment-warning">An uploaded image is not proof that funds arrived. The venue will confirm the payment against its account before marking your request paid.</p>
          <button type="submit" disabled={!selectedMethod || !proof || submitting}>
            <Upload size={15} /> {submitting ? 'Submitting proof…' : 'Submit payment proof'}
          </button>
        </form>
      )}
    </section>
  );
}

export default ManualPaymentPanel;
