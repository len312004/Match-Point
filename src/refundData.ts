import type { SupabaseClient } from '@supabase/supabase-js';

export const REFUND_PROOF_BUCKET = 'refund-proofs';
const MAX_REFUND_PROOF_BYTES = 5 * 1024 * 1024;
const REFUND_PROOF_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const REFUND_COLUMNS = 'reference,user_id,customer_email,status,reason,amount,proof_path,admin_note,requested_at,refunded_at';

export type RefundStatus = 'requested' | 'refunded';

export type BookingRefund = {
  reference: string;
  userId: string | null;
  customerEmail: string | null;
  status: RefundStatus;
  reason: string | null;
  amount: number | null;
  proofPath: string | null;
  adminNote: string | null;
  requestedAt: string | null;
  refundedAt: string | null;
};

type BookingRefundRow = {
  reference: string;
  user_id: string | null;
  customer_email: string | null;
  status: string;
  reason: string | null;
  amount: number | string | null;
  proof_path: string | null;
  admin_note: string | null;
  requested_at: string | null;
  refunded_at: string | null;
};

const toError = (error: { message?: string } | null, fallback: string) =>
  new Error(error?.message ? `${fallback} (${error.message})` : fallback);

const toBookingRefund = (row: BookingRefundRow): BookingRefund => {
  if (row.status !== 'requested' && row.status !== 'refunded') {
    throw new Error(`Refund record ${row.reference} has an unknown status.`);
  }
  const amount = row.amount === null ? null : Number(row.amount);
  return {
    reference: row.reference,
    userId: row.user_id,
    customerEmail: row.customer_email,
    status: row.status,
    reason: row.reason,
    amount: amount !== null && Number.isFinite(amount) ? amount : null,
    proofPath: row.proof_path,
    adminNote: row.admin_note,
    requestedAt: row.requested_at,
    refundedAt: row.refunded_at,
  };
};

export const validateRefundProofFile = (file: File) => {
  if (!REFUND_PROOF_EXTENSIONS[file.type]) return 'Choose a JPG, PNG, or WebP image.';
  if (file.size > MAX_REFUND_PROOF_BYTES) return 'The refund photo must be 5 MB or smaller.';
  return '';
};

const requireUserId = async (client: SupabaseClient) => {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) throw new Error('Please sign in again to continue.');
  return data.user.id;
};

export async function getRefundProofUrl(client: SupabaseClient, proofPath: string) {
  const { data, error } = await client.storage.from(REFUND_PROOF_BUCKET).createSignedUrl(proofPath, 60 * 60);
  if (error || !data?.signedUrl) throw toError(error, 'The refund photo could not be opened.');
  return data.signedUrl;
}

/* ===================== ADMIN ===================== */

export type AdminBookingExtras = {
  refunds: Record<string, BookingRefund>;
  hidden: Set<string>;
  notes: Record<string, string>;
};

export async function loadAdminBookingExtras(client: SupabaseClient): Promise<AdminBookingExtras> {
  const [refundResult, hiddenResult, notesResult] = await Promise.all([
    client.from('booking_refunds').select(REFUND_COLUMNS),
    client.from('admin_hidden_bookings').select('reference'),
    client.from('booking_admin_notes').select('reference,note'),
  ]);
  if (refundResult.error) throw toError(refundResult.error, 'Refund records could not be loaded. Run the refund SQL setup in Supabase.');
  if (hiddenResult.error) throw toError(hiddenResult.error, 'Deleted bookings could not be loaded.');
  if (notesResult.error) throw toError(notesResult.error, 'Booking remarks could not be loaded.');

  const refunds: Record<string, BookingRefund> = {};
  (refundResult.data as BookingRefundRow[]).forEach((row) => { refunds[row.reference] = toBookingRefund(row); });
  const hidden = new Set((hiddenResult.data as { reference: string }[]).map((row) => row.reference));
  const notes: Record<string, string> = {};
    (notesResult.data as { reference: string; note: string | null }[]).forEach((row) => {
    if (row.note) notes[row.reference] = row.note;
  });
  return { refunds, hidden, notes };
}

export async function saveRefundProof(
  client: SupabaseClient,
  input: {
    reference: string;
    userId: string | null;
    customerEmail: string;
    amount: number;
    note: string;
    file: File | null;
    existingProofPath: string | null;
  },
): Promise<BookingRefund> {
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('Enter the amount you refunded.');

  let proofPath = input.existingProofPath;
  let uploadedPath: string | null = null;
  if (input.file) {
    const problem = validateRefundProofFile(input.file);
    if (problem) throw new Error(problem);
    const safeReference = input.reference.replace(/[^A-Za-z0-9_-]/g, '_');
    uploadedPath = `${safeReference}/${Date.now()}-${crypto.randomUUID()}.${REFUND_PROOF_EXTENSIONS[input.file.type]}`;
    const { error } = await client.storage
      .from(REFUND_PROOF_BUCKET)
      .upload(uploadedPath, input.file, { contentType: input.file.type, upsert: false });
    if (error) throw toError(error, 'The refund photo could not be uploaded.');
    proofPath = uploadedPath;
  }
  if (!proofPath) throw new Error('Upload a photo of the refund before marking it refunded.');

  const now = new Date().toISOString();
  const { data, error } = await client
    .from('booking_refunds')
    .upsert({
      reference: input.reference,
      user_id: input.userId,
      customer_email: input.customerEmail || null,
      status: 'refunded',
      amount: Math.round(input.amount * 100) / 100,
      proof_path: proofPath,
      admin_note: input.note.trim() || null,
      refunded_at: now,
      updated_at: now,
    }, { onConflict: 'reference' })
    .select(REFUND_COLUMNS)
    .single();

  if (error) {
    if (uploadedPath) {
      const { error: cleanupError } = await client.storage.from(REFUND_PROOF_BUCKET).remove([uploadedPath]);
      if (cleanupError) console.error('Unable to remove the unused refund photo.', cleanupError);
    }
    throw toError(error, 'The refund could not be saved.');
  }

  if (uploadedPath && input.existingProofPath && input.existingProofPath !== uploadedPath) {
    const { error: removeError } = await client.storage.from(REFUND_PROOF_BUCKET).remove([input.existingProofPath]);
    if (removeError) console.error('Unable to remove the replaced refund photo.', removeError);
  }
  return toBookingRefund(data as BookingRefundRow);
}

export async function hideAdminBooking(client: SupabaseClient, reference: string) {
  const { error } = await client
    .from('admin_hidden_bookings')
    .upsert({ reference }, { onConflict: 'reference', ignoreDuplicates: true });
  if (error) throw toError(error, 'The booking could not be deleted.');
}

export async function saveRequestRemarks(client: SupabaseClient, reference: string, remarks: string) {
  const trimmed = remarks.trim();
  const { error } = await client
    .from('booking_admin_notes')
    .upsert({ reference, note: trimmed, updated_at: new Date().toISOString() }, { onConflict: 'reference' });
  if (error) throw toError(error, 'Booking remarks could not be saved.');
  return trimmed;
}

/* ===================== CUSTOMER (for My Bookings) ===================== */

export async function loadMyRefunds(client: SupabaseClient): Promise<Record<string, BookingRefund>> {
  const userId = await requireUserId(client);
  const { data, error } = await client.from('booking_refunds').select(REFUND_COLUMNS).eq('user_id', userId);
  if (error) throw toError(error, 'Your refund requests could not be loaded.');
  const refunds: Record<string, BookingRefund> = {};
  (data as BookingRefundRow[]).forEach((row) => { refunds[row.reference] = toBookingRefund(row); });
  return refunds;
}

export async function requestBookingRefund(client: SupabaseClient, reference: string, reason: string, email: string) {
  const userId = await requireUserId(client);
  const trimmedReason = reason.trim().slice(0, 500);
  const { data, error } = await client
    .from('booking_refunds')
    .insert({
      reference,
      user_id: userId,
      customer_email: email || null,
      status: 'requested',
      reason: trimmedReason || null,
      requested_at: new Date().toISOString(),
    })
    .select(REFUND_COLUMNS)
    .single();
  if (error) {
    if (error.code === '23505') throw new Error('A refund request was already sent for this booking.');
    throw toError(error, 'Your refund request could not be sent.');
  }
  return toBookingRefund(data as BookingRefundRow);
}

export async function loadMyHiddenBookings(client: SupabaseClient) {
  const userId = await requireUserId(client);
  const { data, error } = await client.from('customer_hidden_bookings').select('reference').eq('user_id', userId);
  if (error) throw toError(error, 'Your deleted bookings could not be loaded.');
  return new Set((data as { reference: string }[]).map((row) => row.reference));
}

export async function hideMyBooking(client: SupabaseClient, reference: string) {
  const userId = await requireUserId(client);
  const { error } = await client
    .from('customer_hidden_bookings')
    .upsert({ reference, user_id: userId }, { onConflict: 'reference,user_id', ignoreDuplicates: true });
  if (error) throw toError(error, 'The booking could not be deleted.');
}