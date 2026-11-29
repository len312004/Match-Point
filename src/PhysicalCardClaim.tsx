import { ChangeEvent, FormEvent, useCallback, useEffect, useState } from 'react';
import { CreditCard, ImagePlus, Upload } from 'lucide-react';
import { supabaseCustomer as supabase } from './supabaseClient';
import './PhysicalCardClaim.css';

const PROOF_BUCKET = 'match-point-payment-proofs';
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_BYTES = 2 * 1024 * 1024;

type ClaimState =
  | { kind: 'hidden' }
  | { kind: 'none' }
  | { kind: 'pending' }
  | { kind: 'active'; validUntil: string }
  | { kind: 'rejected' };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function PhysicalCardClaim() {
  const [claim, setClaim] = useState<ClaimState>({ kind: 'none' });
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!supabase) return;
    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError || !userData.user) throw new Error('Please sign in again.');
      const user = userData.user;
      const metadata = user.user_metadata as Record<string, unknown>;
      setName((current) => current || (typeof metadata.full_name === 'string' ? metadata.full_name : ''));
      setPhone((current) => current || (typeof metadata.phone === 'string' ? metadata.phone : ''));
      setEmail((current) => current || user.email || '');

      const { data, error: loadError } = await supabase
        .from('loyalty_memberships')
        .select('status, valid_until, data, created_at')
        .eq('owner_id', user.id)
        .order('created_at', { ascending: false });
      if (loadError) throw loadError;

      const rows = data || [];
      const isCard = (row: { data: unknown }) => isRecord(row.data) && row.data.source === 'physical_card';
      const otherLive = rows.some((row) => !isCard(row) && (row.status === 'Active' || row.status === 'PendingReview'));
      const latestCard = rows.find(isCard);
      if (otherLive && !latestCard) setClaim({ kind: 'hidden' });
      else if (!latestCard) setClaim({ kind: 'none' });
      else if (latestCard.status === 'PendingReview') setClaim({ kind: 'pending' });
      else if (latestCard.status === 'Active') setClaim({ kind: 'active', validUntil: latestCard.valid_until || '' });
      else setClaim({ kind: 'rejected' });
    } catch (loadError) {
      console.error('Unable to load the loyalty card claim.', loadError);
      setError(loadError instanceof Error ? loadError.message : 'Your loyalty card status could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const choosePhoto = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] || null;
    setError('');
    if (!file) { setPhoto(null); return; }
    if (!ALLOWED_TYPES.includes(file.type)) { setPhoto(null); setError('Choose a JPG, PNG, or WebP photo.'); return; }
    if (file.size > MAX_BYTES) { setPhoto(null); setError('The photo must be 2 MB or smaller.'); return; }
    setPhoto(file);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !photo) return;
    setBusy(true);
    setError('');
    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError || !userData.user) throw new Error('Please sign in again.');
      const extension = photo.type === 'image/png' ? 'png' : photo.type === 'image/webp' ? 'webp' : 'jpg';
      const path = `${userData.user.id}/${crypto.randomUUID()}/${Date.now()}-card.${extension}`;
      const { error: uploadError } = await supabase.storage.from(PROOF_BUCKET)
        .upload(path, photo, { contentType: photo.type, upsert: false });
      if (uploadError) throw new Error(`The card photo could not be uploaded (${uploadError.message}).`);

      const { error: submitError } = await supabase.rpc('submit_physical_loyalty_card', {
        p_name: name.trim(),
        p_phone: phone.trim(),
        p_email: email.trim(),
        p_card_number: cardNumber.trim(),
        p_proof_path: path,
      });
      if (submitError) {
        void supabase.storage.from(PROOF_BUCKET).remove([path]);
        throw new Error(submitError.message);
      }
      setPhoto(null);
      setCardNumber('');
      await load();
    } catch (submitFailure) {
      console.error('Unable to send the loyalty card.', submitFailure);
      setError(submitFailure instanceof Error ? submitFailure.message : 'Your loyalty card could not be sent.');
    } finally {
      setBusy(false);
    }
  };

  if (!supabase || loading || claim.kind === 'hidden') return null;

  if (claim.kind === 'pending') {
    return <section className="physical-card"><h3><CreditCard size={16} /> Loyalty card sent</h3>
      <p>The venue is checking your card photo. Your ₱50 per hour discount starts as soon as it is verified.</p></section>;
  }

  if (claim.kind === 'active') {
    const until = claim.validUntil ? new Date(claim.validUntil).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    return <section className="physical-card verified"><h3><CreditCard size={16} /> Loyalty card verified</h3>
      <p>Your ₱50 off per booked hour is applied automatically{until ? ` until ${until}` : ''}.</p></section>;
  }

  return (
    <section className="physical-card">
      <h3><CreditCard size={16} /> Already have a physical loyalty card?</h3>
      <p>Send a photo of your card instead of registering again. After the venue verifies it, your bookings get ₱50 off per booked hour automatically.</p>
      {claim.kind === 'rejected' && <p className="physical-card-error" role="alert">The venue could not verify your last card photo. Send a clearer photo or contact the venue.</p>}
      <form onSubmit={(event) => { void submit(event); }}>
        <label>Full name<input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label>Phone<input required type="tel" maxLength={40} value={phone} onChange={(event) => setPhone(event.target.value)} /></label>
        <label>Email<input type="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <label>Card number <small>(optional)</small><input maxLength={60} value={cardNumber} onChange={(event) => setCardNumber(event.target.value)} placeholder="Printed on your card" /></label>
        <label className="physical-card-photo">
          <ImagePlus size={18} />
          <strong>{photo ? photo.name : 'Choose a photo of your card'}</strong>
          <small>JPG, PNG or WebP · up to 2 MB</small>
          <input type="file" accept="image/jpeg,image/png,image/webp" required onChange={choosePhoto} />
        </label>
        {error && <p className="physical-card-error" role="alert">{error}</p>}
        <button type="submit" disabled={busy || !photo}><Upload size={14} /> {busy ? 'Sending…' : 'Send card for verification'}</button>
      </form>
    </section>
  );
}

export default PhysicalCardClaim;