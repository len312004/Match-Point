import type { SupabaseClient } from '@supabase/supabase-js';
import type { OpenPlayPlayer, OpenPlaySession } from './App';
import type { CourtPricingSettings } from './courtPricing';
import type { CustomerLoyaltyMember } from './customerLoyalty';
import type { PaymentMethod } from './paymentMethods';
import {
  DEFAULT_LOYALTY_PROGRAM_SETTINGS,
  isValidLoyaltyProgramSettings,
  validateLoyaltyProgramSettings,
} from './customerLoyalty';
import type { LoyaltyProgramSettings } from './customerLoyalty';
import type { SpecialDateOverride } from './specialDates';

const PAYMENT_PROOF_BUCKET = 'match-point-payment-proofs';
const PUBLIC_ASSET_BUCKET = 'match-point-public-assets';

type JsonRecord = Record<string, unknown>;

export type BookingAvailabilityRow = {
  id: string;
  booking_date: string;
  court_name: string;
  start_at: string;
  end_at: string;
  status: 'Pending' | 'Confirmed' | 'Held';
  expires_at: string | null;
};

export type CustomerBookingData<TCourt, TVenueSettings> = {
  courts: TCourt[];
  venueSettings: TVenueSettings;
  specialDates: SpecialDateOverride[];
  loyaltyMembers: CustomerLoyaltyMember[];
  availability: BookingAvailabilityRow[];
};

export async function loadPublicVenueData<TCourt extends CourtPricingSettings>(
  client: SupabaseClient,
) {
  const [courtsResult, settingsResult, closuresResult, sessionsResult, loyaltySettingsResult] = await Promise.all([
    client.from('courts').select('data').eq('published', true).order('name'),
    client.from('venue_settings').select('data').eq('id', 'main').maybeSingle(),
    client.from('special_date_overrides').select('data').order('override_date'),
    client.from('open_play_sessions').select('id').eq('status', 'Active'),
    client.from('loyalty_program_settings').select('data').eq('id', 'main').maybeSingle(),
  ]);
  throwIfError(courtsResult.error, 'Public courts could not be loaded');
  throwIfError(settingsResult.error, 'Venue information could not be loaded');
  throwIfError(closuresResult.error, 'Venue closures could not be loaded');
  throwIfError(sessionsResult.error, 'Open play sessions could not be loaded');
  throwIfError(loyaltySettingsResult.error, 'Loyalty offer settings could not be loaded');

  const loyaltySettings = loyaltySettingsResult.data?.data;
  if (loyaltySettings !== undefined && !isLoyaltyProgramSettings(loyaltySettings)) {
    throw new Error('Stored loyalty offer settings are invalid.');
  }

  return {
    courts: (courtsResult.data || []).map((row) => row.data as TCourt),
    venueSettings: isRecord(settingsResult.data?.data) ? settingsResult.data.data : {},
    specialDates: (closuresResult.data || []).map((row) => row.data as SpecialDateOverride),
    activeOpenPlays: (sessionsResult.data || []).length,
    loyaltySettings: loyaltySettings === undefined ? null : loyaltySettings,
  };
}

export async function submitCustomerPaymentProof(
  client: SupabaseClient,
  productType: 'booking' | CustomerProductPayment,
  attemptId: string,
  paymentMethod: string,
  paymentReference: string,
  proof: File,
) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(proof.type) || proof.size > 2 * 1024 * 1024) {
    throw new Error('Choose a JPG, PNG, or WebP payment screenshot no larger than 2 MB.');
  }
  const { data: userData, error: userError } = await client.auth.getUser();
  throwIfError(userError, 'Your signed-in customer account could not be verified');
  if (!userData.user) throw new Error('Sign in before submitting payment proof.');
  const extension = proof.type === 'image/png' ? 'png' : proof.type === 'image/webp' ? 'webp' : 'jpg';
  const proofPath = `${userData.user.id}/${attemptId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`;
  const { error: uploadError } = await client.storage.from(PAYMENT_PROOF_BUCKET)
    .upload(proofPath, proof, { contentType: proof.type, upsert: false });
  throwIfError(uploadError, 'The payment screenshot could not be uploaded');

  const { error } = productType === 'booking'
    ? await client.rpc('submit_customer_booking_payment_proof', {
      p_attempt_id: attemptId,
      p_payment_method: paymentMethod,
      p_payment_reference: paymentReference,
      p_proof_path: proofPath,
    })
    : await client.rpc('submit_customer_product_payment_proof', {
      p_product_type: productType,
      p_attempt_id: attemptId,
      p_payment_method: paymentMethod,
      p_payment_reference: paymentReference,
      p_proof_path: proofPath,
    });
  throwIfError(error, 'The payment proof could not be submitted');
}

export async function confirmCustomerManualPayment(
  client: SupabaseClient,
  productType: 'booking' | CustomerProductPayment,
  attemptId: string,
) {
  const { error } = productType === 'booking'
    ? await client.rpc('confirm_customer_booking_manual_payment', { p_attempt_id: attemptId })
    : await client.rpc('confirm_customer_product_manual_payment', {
      p_product_type: productType,
      p_attempt_id: attemptId,
    });
  throwIfError(error, 'The manual payment could not be confirmed');
}

export async function rejectCustomerManualPaymentProof(
  client: SupabaseClient,
  productType: 'booking' | CustomerProductPayment,
  attemptId: string,
  reason?: string,
) {
  const { error } = productType === 'booking'
    ? await client.rpc('reject_customer_booking_payment_proof', {
      p_attempt_id: attemptId,
      p_reason: reason || null,
    })
    : await client.rpc('reject_customer_product_payment_proof', {
      p_product_type: productType,
      p_attempt_id: attemptId,
      p_reason: reason || null,
    });
  throwIfError(error, 'The payment proof could not be returned for correction');
}

export async function loadBookingAvailability(client: SupabaseClient) {
  const { data, error } = await client.from('booking_availability')
    .select('id, booking_date, court_name, start_at, end_at, status, expires_at')
    .gte('booking_date', new Date().toISOString().slice(0, 10));
  throwIfError(error, 'Court availability could not be loaded');
  return (data || []) as BookingAvailabilityRow[];
}

const throwIfError = (error: { message: string } | null, context: string) => {
  if (error) throw new Error(`${context}: ${error.message}`);
};

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isLoyaltyProgramSettings = (value: unknown): value is LoyaltyProgramSettings => {
  if (
    !isRecord(value)
    || typeof value.membershipFee !== 'number'
    || typeof value.membershipMonths !== 'number'
    || typeof value.promoStartDate !== 'string'
    || typeof value.promoEndDate !== 'string'
  ) return false;
  return isValidLoyaltyProgramSettings({
    membershipFee: value.membershipFee,
    membershipMonths: value.membershipMonths,
    promoStartDate: value.promoStartDate,
    promoEndDate: value.promoEndDate,
  });
};

const uploadPublicAsset = async (client: SupabaseClient, image: string, path: string) => {
  if (!image.startsWith('data:')) return image;
  const response = await fetch(image);
  if (!response.ok) throw new Error('An image could not be prepared for upload.');
  const blob = await response.blob();
  const extension = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
  const assetPath = `${path}.${extension}`;
  const { error } = await client.storage.from(PUBLIC_ASSET_BUCKET)
    .upload(assetPath, blob, { contentType: blob.type, upsert: true });
  throwIfError(error, 'A venue image could not be uploaded');
  return client.storage.from(PUBLIC_ASSET_BUCKET).getPublicUrl(assetPath).data.publicUrl;
};

export async function loadCustomerBookingData<TCourt extends CourtPricingSettings, TVenueSettings extends JsonRecord>(
  client: SupabaseClient,
  userId: string,
): Promise<CustomerBookingData<TCourt, TVenueSettings>> {
  const [courtsResult, settingsResult, closuresResult, membershipsResult, availability] = await Promise.all([
    client.from('courts').select('data').eq('published', true).order('name'),
    client.from('venue_settings').select('data').eq('id', 'main').maybeSingle(),
    client.from('special_date_overrides').select('data').order('override_date'),
    client.from('loyalty_memberships').select('data').eq('owner_id', userId),
    loadBookingAvailability(client),
  ]);
  throwIfError(courtsResult.error, 'Court settings could not be loaded');
  throwIfError(settingsResult.error, 'Venue settings could not be loaded');
  throwIfError(closuresResult.error, 'Venue closures could not be loaded');
  throwIfError(membershipsResult.error, 'Loyalty status could not be loaded');

  return {
    courts: (courtsResult.data || []).map((row) => row.data as TCourt),
    venueSettings: (settingsResult.data?.data || {}) as TVenueSettings,
    specialDates: (closuresResult.data || []).map((row) => row.data as SpecialDateOverride),
    loyaltyMembers: (membershipsResult.data || []).map((row) => row.data as CustomerLoyaltyMember),
    availability,
  };
}

export async function createCustomerBookingHold(
  client: SupabaseClient,
  hold: { id: string; court: string; date: string; startTime: string; endTime: string },
) {
  const { data, error } = await client.rpc('create_booking_hold', {
    p_id: hold.id,
    p_court_name: hold.court,
    p_booking_date: hold.date,
    p_start_at: hold.startTime,
    p_end_at: hold.endTime,
  });
  throwIfError(error, 'The selected court time could not be held');
  return data as string;
}

export async function releaseCustomerBookingHold(client: SupabaseClient, id: string) {
  const { error } = await client.rpc('release_booking_hold', { p_id: id });
  throwIfError(error, 'The court-time hold could not be released');
}

const throwFunctionError = async (error: Error): Promise<never> => {
  const context = (error as Error & { context?: unknown }).context;
  if (context instanceof Response) {
    const body: unknown = await context.clone().json().catch(() => null);
    if (isRecord(body) && typeof body.error === 'string') throw new Error(body.error);
  }
  throw new Error(error.message);
};

export async function startCustomerBookingCheckout(
  client: SupabaseClient,
  holdId: string,
  customer: { name: string; email: string; phone: string; notes: string; expectedAmountCents: number },
) {
  const { data, error } = await client.functions.invoke('create-booking-checkout', {
    body: { holdId, customer },
  });
  if (error) await throwFunctionError(error);
  if (!isRecord(data) || typeof data.requestReference !== 'string' || typeof data.attemptId !== 'string') {
    throw new Error('Booking request submission returned an invalid response.');
  }
  return {
    attemptId: data.attemptId,
    requestReference: data.requestReference,
    expectedAmountCents: typeof data.expectedAmountCents === 'number' ? data.expectedAmountCents : 0,
  };
}

export type CustomerProductPayment = 'open_play' | 'loyalty_membership';

export async function startCustomerProductCheckout(
  client: SupabaseClient,
  productType: CustomerProductPayment,
  holdId: string | null,
  details: { name: string; email: string; phone: string; notes?: string },
  expectedAmountCents: number,
) {
  const { data, error } = await client.functions.invoke('create-product-checkout', {
    body: { productType, holdId, details, expectedAmountCents },
  });
  if (error) await throwFunctionError(error);
  if (!isRecord(data) || typeof data.requestReference !== 'string' || typeof data.attemptId !== 'string') {
    throw new Error('Payment request submission returned an invalid response.');
  }
  return {
    attemptId: data.attemptId,
    requestReference: data.requestReference,
    expectedAmountCents: typeof data.expectedAmountCents === 'number' ? data.expectedAmountCents : 0,
  };
}

export async function reviewCustomerBookingRequest(
  client: SupabaseClient,
  attemptId: string,
  approve: boolean,
) {
  const { error } = await client.rpc(
    approve ? 'approve_customer_booking_payment_request' : 'reject_customer_booking_payment_request',
    { p_attempt_id: attemptId },
  );
  throwIfError(error, approve ? 'The booking could not be approved for payment' : 'The booking request could not be rejected');
}

export async function reviewCustomerProductRequest(
  client: SupabaseClient,
  productType: CustomerProductPayment,
  attemptId: string,
  approve: boolean,
) {
  const { error } = await client.rpc(
    approve ? 'approve_customer_product_payment_request' : 'reject_customer_product_payment_request',
    { p_product_type: productType, p_attempt_id: attemptId },
  );
  throwIfError(error, approve ? 'The request could not be approved for payment' : 'The request could not be rejected');
}
export async function requestCustomerProductRefund(
  client: SupabaseClient,
  productType: CustomerProductPayment,
  targetReference: string,
) {
  const { data, error } = await client.functions.invoke('refund-product-payment', {
    body: { productType, targetReference },
  });
  if (error) await throwFunctionError(error);
  if (!isRecord(data) || typeof data.refundStatus !== 'string') {
    throw new Error('The refund service returned an invalid response.');
  }
  return {
    refundStatus: data.refundStatus,
    message: typeof data.message === 'string' ? data.message : '',
  };
}

export async function rejectBookingWithRefund(client: SupabaseClient, reference: string) {
  const { data, error } = await client.functions.invoke('refund-booking', {
    body: { reference },
  });
  if (error) await throwFunctionError(error);
  if (!isRecord(data) || typeof data.refundStatus !== 'string') {
    throw new Error('The refund service returned an invalid response.');
  }
  const result = {
    refundStatus: data.refundStatus,
    message: typeof data.message === 'string' ? data.message : '',
  };
  if (data.bookingStatus === 'Pending') return { ...result, bookingStatus: 'Pending' as const };
  if (data.bookingStatus === 'Cancelled') return { ...result, bookingStatus: 'Cancelled' as const };
  throw new Error('The refund service returned an invalid booking status.');
}

export async function loadAdminBookings(client: SupabaseClient) {
  const [bookingsResult, notesResult, attemptsResult] = await Promise.all([
    client.from('bookings').select('reference, status, data, created_at').order('created_at', { ascending: false }),
    client.from('booking_admin_notes').select('reference, note'),
    client.from('booking_payment_attempts')
      .select('id, reference, booking_data, expected_amount_cents, status, expires_at, payment_method, payment_reference, proof_path, created_at')
      .in('status', ['awaiting_approval', 'approved_to_pay', 'payment_submitted', 'pending', 'expired', 'rejected'])
      .order('created_at', { ascending: false }),
  ]);
  throwIfError(bookingsResult.error, 'Bookings could not be loaded');
  throwIfError(notesResult.error, 'Booking remarks could not be loaded');
  throwIfError(attemptsResult.error, 'Unpaid booking requests could not be loaded');
  const notesByReference = new Map((notesResult.data || []).map((row) => [row.reference, row.note]));

  const bookings = await Promise.all((bookingsResult.data || []).map(async (row) => {
    const record = isRecord(row.data) ? { ...row.data } : {};
    record.status = row.status;
    record.createdAt = row.created_at;
    record.remarks = notesByReference.get(row.reference) || '';
    const proofPath = typeof record.proofImage === 'string' ? record.proofImage : '';
    if (proofPath && !proofPath.startsWith('data:')) {
      const { data: signedUrl, error: signedUrlError } = await client.storage
        .from(PAYMENT_PROOF_BUCKET)
        .createSignedUrl(proofPath, 3600);
      throwIfError(signedUrlError, 'A booking payment proof could not be opened');
      if (!signedUrl) throw new Error('A booking payment proof could not be opened.');
      record.proofImage = signedUrl.signedUrl;
    }
    return record;
  }));
  const requests = await Promise.all((attemptsResult.data || []).map(async (row) => {
    if (!isRecord(row.booking_data)) throw new Error('A booking request has invalid stored data.');
    const request = { ...row.booking_data };
    const approvalWindowExpired = row.status === 'approved_to_pay'
      && typeof row.expires_at === 'string'
      && new Date(row.expires_at).getTime() <= Date.now();
    if (row.proof_path) {
      const { data: proof, error: proofError } = await client.storage
        .from(PAYMENT_PROOF_BUCKET)
        .createSignedUrl(row.proof_path, 3600);
      throwIfError(proofError, 'A booking payment proof could not be opened');
      if (!proof) throw new Error('A booking payment proof could not be opened.');
      request.proofImage = proof.signedUrl;
    }
    request.reference = row.reference;
    request.paymentAttemptId = row.id;
    request.approvalStatus = row.status;
    request.expectedPaymentAmount = row.expected_amount_cents / 100;
    request.paymentExpiresAt = row.expires_at;
    request.paymentMethod = row.payment_method || '';
    request.paymentReference = row.payment_reference || '';
    request.createdAt = row.created_at;
    request.status = row.status === 'rejected' ? 'Cancelled' : 'Pending';
    request.paymentStatus = row.status === 'awaiting_approval'
      ? 'AwaitingApproval'
      : row.status === 'payment_submitted'
        ? 'PaymentSubmitted'
      : row.status === 'approved_to_pay' && approvalWindowExpired
        ? 'PaymentExpired'
        : row.status === 'approved_to_pay'
        ? 'AwaitingPayment'
        : row.status === 'expired'
          ? 'PaymentExpired'
          : row.status === 'rejected'
            ? 'NotPaid'
            : 'PaymentPending';
    return request;
  }));
  return [...bookings, ...requests];
}

export async function updateAdminBooking(
  client: SupabaseClient,
  reference: string,
  changes: JsonRecord,
) {
  const { data, error: readError } = await client.from('bookings')
    .select('data')
    .eq('reference', reference)
    .single();
  throwIfError(readError, 'The selected booking could not be loaded');
  if (!data || !isRecord(data.data)) throw new Error('The selected booking has invalid stored data.');
  const record = { ...data.data, ...changes };
  const { error } = await client.from('bookings')
    .update({
      status: typeof record.status === 'string' ? record.status : 'Pending',
      data: record,
    })
    .eq('reference', reference);
  throwIfError(error, 'The booking could not be updated');
  return record;
}

export async function saveAdminBookingRemarks(
  client: SupabaseClient,
  reference: string,
  remarks: string,
) {
  const note = remarks.trim();
  if (!note) {
    const { error } = await client.from('booking_admin_notes').delete().eq('reference', reference);
    throwIfError(error, 'Booking remarks could not be removed');
    return '';
  }
  const { error } = await client.from('booking_admin_notes')
    .upsert({ reference, note }, { onConflict: 'reference' });
  throwIfError(error, 'Booking remarks could not be saved');
  return note;
}

export async function rescheduleAdminBooking(
  client: SupabaseClient,
  reference: string,
  bookingDate: string,
  startAt: string,
  endAt: string,
  changes: { date: string; time: string; duration: string; amount: string },
) {
  const { error } = await client.rpc('admin_reschedule_booking', {
    p_reference: reference,
    p_booking_date: bookingDate,
    p_start_at: startAt,
    p_end_at: endAt,
    p_changes: changes,
  });
  throwIfError(error, 'The booking schedule could not be updated');
}

export async function loadAdminCourts<TCourt>(client: SupabaseClient) {
  const { data, error } = await client.from('courts').select('data').order('name');
  throwIfError(error, 'Court settings could not be loaded');
  return (data || []).map((row) => row.data as TCourt);
}

export async function saveAdminCourts<TCourt extends { name: string; published: boolean }>(
  client: SupabaseClient,
  courts: TCourt[],
) {
  const rows = await Promise.all(courts.map(async (court) => {
    let data: unknown = court;
    const image: unknown = Reflect.get(court, 'image');
    if (typeof image === 'string') {
      const slug = court.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'court';
      data = { ...court, image: await uploadPublicAsset(client, image, `courts/${slug}`) };
    }
    return { name: court.name, published: court.published, data };
  }));
  if (!rows.length) return;
  const { error } = await client.from('courts').upsert(rows, { onConflict: 'name' });
  throwIfError(error, 'Court settings could not be saved');
}

export async function loadAdminVenueSettings(client: SupabaseClient) {
  const { data, error } = await client.from('venue_settings').select('data').eq('id', 'main').maybeSingle();
  throwIfError(error, 'Venue settings could not be loaded');
  return isRecord(data?.data) ? data.data : {};
}

export async function loadPublicPaymentMethods(client: SupabaseClient): Promise<PaymentMethod[]> {
  const { data, error } = await client.from('venue_settings').select('data').eq('id', 'main').maybeSingle();
  throwIfError(error, 'Venue payment instructions could not be loaded');
  if (!isRecord(data?.data) || !Array.isArray(data.data.paymentMethods)) return [];
  return data.data.paymentMethods.filter((method): method is PaymentMethod =>
    isRecord(method)
    && typeof method.id === 'number'
    && typeof method.label === 'string'
    && typeof method.accountName === 'string'
    && typeof method.accountNumber === 'string'
    && typeof method.note === 'string'
    && (method.qrImage === undefined || typeof method.qrImage === 'string'),
  );
}

export async function saveAdminVenueSettings(client: SupabaseClient, settings: JsonRecord) {
  const values = { ...settings };
  if (typeof values.venueProfileImage === 'string') {
    values.venueProfileImage = await uploadPublicAsset(client, values.venueProfileImage, 'venue/profile');
  }
  if (Array.isArray(values.paymentMethods)) {
    values.paymentMethods = await Promise.all(values.paymentMethods.map(async (method, index) => {
      if (!isRecord(method) || typeof method.qrImage !== 'string') return method;
      return {
        ...method,
        qrImage: await uploadPublicAsset(client, method.qrImage, `payments/qr-${String(method.id ?? index)}`),
      };
    }));
  }
  const { error } = await client.from('venue_settings').upsert({ id: 'main', data: values });
  throwIfError(error, 'Venue settings could not be saved');
}

export async function loadAdminSpecialDates(client: SupabaseClient) {
  const { data, error } = await client.from('special_date_overrides').select('data').order('override_date');
  throwIfError(error, 'Venue closures could not be loaded');
  return (data || []).map((row) => row.data as SpecialDateOverride);
}

export async function saveAdminSpecialDates(client: SupabaseClient, overrides: SpecialDateOverride[]) {
  const { data: existing, error: readError } = await client.from('special_date_overrides').select('id');
  throwIfError(readError, 'Venue closures could not be loaded');

  const rows = overrides.map((override) => ({
    id: String(override.id),
    override_date: override.date,
    data: override,
  }));
  if (rows.length) {
    const { error } = await client.from('special_date_overrides').upsert(rows, { onConflict: 'id' });
    throwIfError(error, 'Venue closures could not be saved');
  }

  const idsToRemove = (existing || [])
    .map((row) => row.id as string)
    .filter((id) => !rows.some((row) => row.id === id));
  if (idsToRemove.length) {
    const { error } = await client.from('special_date_overrides').delete().in('id', idsToRemove);
    throwIfError(error, 'Removed venue closures could not be deleted');
  }
}

export async function loadPublicOpenPlaySessions(client: SupabaseClient) {
  const [sessionsResult, playersResult, holdsResult] = await Promise.all([
    client.from('open_play_sessions').select('id, status, data')
      .eq('status', 'Active').order('session_date'),
    client.from('open_play_public_players').select('session_id, id, name, status'),
    client.rpc('get_public_open_play_hold_counts'),
  ]);
  throwIfError(sessionsResult.error, 'Open play sessions could not be loaded');
  throwIfError(playersResult.error, 'Open play availability could not be loaded');
  throwIfError(holdsResult.error, 'Open play holds could not be loaded');

  const playersBySession = new Map<string, OpenPlayPlayer[]>();
  for (const row of playersResult.data || []) {
    const players = playersBySession.get(row.session_id) || [];
    players.push({
      id: row.id,
      name: row.name,
      email: '',
      phone: '',
      notes: '',
      joinedAt: '',
      status: row.status,
      paymentMethod: '',
      paymentProof: '',
    });
    playersBySession.set(row.session_id, players);
  }
  const holdsBySession = new Map<string, number>();
  for (const hold of (holdsResult.data || []) as { session_id: string; held_count: number }[]) {
    holdsBySession.set(hold.session_id, Number(hold.held_count));
  }

  return (sessionsResult.data || []).map((row) => {
    if (!isRecord(row.data)) throw new Error('An open play session has invalid stored data.');
    const players = playersBySession.get(row.id) || [];
    return {
      ...row.data,
      id: row.id,
      status: row.status,
      joined: players.length + (holdsBySession.get(row.id) || 0),
      players,
    } as OpenPlaySession;
  });
}

export async function loadAdminOpenPlaySessions(client: SupabaseClient) {
  const [sessionsResult, playersResult, attemptsResult] = await Promise.all([
    client.from('open_play_sessions').select('id, status, data').order('session_date', { ascending: false }),
    client.from('open_play_players').select('id, session_id, status, data').order('created_at'),
    client.from('customer_payment_attempts')
      .select('id, details, expected_amount_cents, status, reference, payment_method, payment_reference, proof_path, created_at')
      .eq('product_type', 'open_play')
      .in('status', ['awaiting_approval', 'approved_to_pay', 'payment_submitted', 'pending', 'expired', 'rejected'])
      .order('created_at'),
  ]);
  throwIfError(sessionsResult.error, 'Open play sessions could not be loaded');
  throwIfError(playersResult.error, 'Open play registrations could not be loaded');
  throwIfError(attemptsResult.error, 'Open play requests could not be loaded');

  const playersBySession = new Map<string, OpenPlayPlayer[]>();
  for (const row of playersResult.data || []) {
    if (!isRecord(row.data)) throw new Error('An open play registration has invalid stored data.');
    const player: OpenPlayPlayer = {
      ...row.data,
      id: row.id,
      status: row.status,
    } as OpenPlayPlayer;
    if (typeof player.paymentProof === 'string' && !player.paymentProof.startsWith('data:')) {
      const { data, error } = await client.storage.from(PAYMENT_PROOF_BUCKET)
        .createSignedUrl(player.paymentProof, 3600);
      throwIfError(error, 'An open play payment proof could not be opened');
      if (!data) throw new Error('An open play payment proof could not be opened.');
      player.paymentProof = data.signedUrl;
    }
    const players = playersBySession.get(row.session_id) || [];
    players.push(player);
    playersBySession.set(row.session_id, players);
  }

  for (const row of attemptsResult.data || []) {
    if (!isRecord(row.details)
      || typeof row.details.sessionId !== 'string'
      || typeof row.details.name !== 'string'
      || typeof row.details.email !== 'string'
      || typeof row.details.phone !== 'string') {
      throw new Error('An open play request has invalid stored data.');
    }
    const details = row.details;
    const paymentWindowExpired = row.status === 'approved_to_pay'
      && typeof details.paymentExpiresAt === 'string'
      && new Date(details.paymentExpiresAt).getTime() <= Date.now();
    let paymentProof = '';
    if (row.proof_path) {
      const { data: proof, error: proofError } = await client.storage.from(PAYMENT_PROOF_BUCKET)
        .createSignedUrl(row.proof_path, 3600);
      throwIfError(proofError, 'An open-play payment proof could not be opened');
      if (!proof) throw new Error('An open-play payment proof could not be opened.');
      paymentProof = proof.signedUrl;
    }
    const player: OpenPlayPlayer = {
      id: row.id,
      name: details.name,
      email: details.email,
      phone: details.phone,
      notes: typeof details.notes === 'string' ? details.notes : '',
      joinedAt: row.created_at,
      paymentMethod: row.payment_method || '',
      paymentReference: row.payment_reference || '',
      paymentProof,
      paymentAttemptId: row.id,
      paymentAttemptReference: row.reference,
      expectedPaymentAmount: row.expected_amount_cents / 100,
      paymentExpiresAt: typeof details.paymentExpiresAt === 'string' ? details.paymentExpiresAt : undefined,
      paymentProofRejectedReason: typeof details.paymentProofRejectedReason === 'string'
        ? details.paymentProofRejectedReason
        : '',
      refundStatus: typeof details.refundStatus === 'string' ? details.refundStatus : '',
      paymentStatus: row.status === 'awaiting_approval'
        ? 'AwaitingApproval'
        : row.status === 'payment_submitted'
          ? 'PaymentSubmitted'
        : row.status === 'approved_to_pay' && paymentWindowExpired
          ? 'PaymentExpired'
          : row.status === 'approved_to_pay'
          ? 'AwaitingPayment'
          : row.status === 'expired'
            ? 'PaymentExpired'
            : row.status === 'rejected'
              ? 'NotPaid'
              : 'PaymentPending',
      status: row.status === 'rejected' ? 'Rejected' : 'Pending',
    } as OpenPlayPlayer;
    const players = playersBySession.get(row.details.sessionId) || [];
    players.push(player);
    playersBySession.set(row.details.sessionId, players);
  }

  return (sessionsResult.data || []).map((row) => {
    if (!isRecord(row.data)) throw new Error('An open play session has invalid stored data.');
    const players = playersBySession.get(row.id) || [];
    const joined = players.filter((player) =>
      !player.paymentAttemptId && player.status !== 'Rejected'
      || player.paymentAttemptId && (
        player.paymentStatus === 'AwaitingPayment' || player.paymentStatus === 'CheckoutPending'
        || player.paymentStatus === 'PaymentSubmitted'
      ),
    ).length;
    return {
      ...row.data,
      id: row.id,
      status: row.status,
      joined,
      players,
    } as OpenPlaySession;
  });
}

export async function saveAdminOpenPlaySession(client: SupabaseClient, session: OpenPlaySession) {
  const { players = [], ...sessionData } = session;
  void players;
  const { error } = await client.rpc('save_admin_open_play_session', { p_session: sessionData });
  throwIfError(error, 'The open play session could not be saved');
}

export async function updateAdminOpenPlaySessionStatus(
  client: SupabaseClient,
  session: OpenPlaySession,
  status: OpenPlaySession['status'],
) {
  const { players = [], ...data } = session;
  if (status === 'Cancelled' && players.some((player) => player.paymentStatus === 'PaymentSubmitted')) {
    throw new Error('Review or return submitted manual payment proofs before cancelling this session.');
  }
  if (status !== 'Active') {
    const { error: holdsError } = await client.from('open_play_holds').delete().eq('session_id', session.id);
    throwIfError(holdsError, 'Active customer holds could not be released');
  }
  const { error } = await client.from('open_play_sessions')
    .update({ status, data: { ...data, status } })
    .eq('id', session.id);
  throwIfError(error, 'The open play session could not be updated');
  if (status === 'Cancelled') {
    const refundErrors: string[] = [];
    for (const player of players) {
      if (player.status === 'Rejected') continue;
      if (player.paymentAttemptId && player.paymentStatus === 'CheckoutPending') continue;
      if (player.paymentStatus !== 'Paid') {
        await updateAdminOpenPlayPlayerStatus(client, session, player, 'Rejected');
        if (!player.paymentAttemptId) refundErrors.push(`${player.name}: legacy payment may need a manual refund`);
        continue;
      }
      if (!/paymongo/i.test(player.paymentMethod || '')) {
        await updateAdminOpenPlayPlayerStatus(client, session, player, 'Rejected');
        refundErrors.push(`${player.name}: manually refund the transfer outside Courtflow`);
        continue;
      }
      try {
        const result = await requestCustomerProductRefund(client, 'open_play', player.id);
        if (['failed', 'review_required', 'manual_required'].includes(result.refundStatus)) {
          refundErrors.push(`${player.name}: ${result.message || result.refundStatus}`);
        }
      } catch (refundError) {
        refundErrors.push(`${player.name}: ${refundError instanceof Error ? refundError.message : 'refund request failed'}`);
      }
    }
    if (refundErrors.length) {
      throw new Error(`The session was cancelled, but some refunds need attention: ${refundErrors.join('; ')}`);
    }
  }
}

export async function updateAdminOpenPlayPlayerStatus(
  client: SupabaseClient,
  session: OpenPlaySession,
  player: OpenPlayPlayer,
  status: OpenPlayPlayer['status'],
) {
  if (player.paymentAttemptId) {
    if (player.paymentStatus === 'PaymentSubmitted') {
      if (status === 'Confirmed') {
        await confirmCustomerManualPayment(client, 'open_play', player.paymentAttemptId);
      } else {
        await rejectCustomerManualPaymentProof(client, 'open_play', player.paymentAttemptId);
      }
      return player;
    }
    if (player.paymentStatus === 'CheckoutPending') {
      throw new Error('This customer has already started checkout. Wait for payment confirmation before changing the request.');
    }
    await reviewCustomerProductRequest(client, 'open_play', player.paymentAttemptId, status === 'Confirmed');
    return player;
  }
  if (status === 'Rejected' && player.paymentStatus === 'Paid' && /paymongo/i.test(player.paymentMethod || '')) {
    const result = await requestCustomerProductRefund(client, 'open_play', player.id);
    if (['failed', 'review_required', 'manual_required'].includes(result.refundStatus)) {
      throw new Error(result.message || 'The refund needs administrator attention.');
    }
    return { ...player, refundStatus: result.refundStatus };
  }
  const { data: current, error: readError } = await client.from('open_play_players')
    .select('data').eq('id', player.id).eq('session_id', session.id).single();
  throwIfError(readError, 'The open play registration could not be loaded');
  if (!isRecord(current?.data)) throw new Error('The open play registration has invalid stored data.');
  const updatedPlayer = { ...player, status };
  const updatedData = {
    ...current.data,
    status,
    ...(status === 'Rejected' && { refundStatus: 'manual_required' }),
  };
  const { error } = await client.from('open_play_players')
    .update({ status, data: updatedData })
    .eq('id', player.id)
    .eq('session_id', session.id);
  throwIfError(error, 'The open play registration could not be updated');

  const { count, error: countError } = await client.from('open_play_players')
    .select('id', { count: 'exact', head: true })
    .eq('session_id', session.id)
    .neq('status', 'Rejected');
  throwIfError(countError, 'Open play capacity could not be refreshed');
  const { players = [], ...sessionData } = session;
  void players;
  const { error: sessionError } = await client.from('open_play_sessions')
    .update({ data: { ...sessionData, joined: count || 0 } })
    .eq('id', session.id);
  throwIfError(sessionError, 'Open play capacity could not be refreshed');
  return updatedPlayer;
}

export async function deleteAdminOpenPlaySession(client: SupabaseClient, sessionId: string) {
  const { data: pendingCheckouts, error: checkoutError } = await client.from('customer_payment_attempts')
    .select('id')
    .eq('product_type', 'open_play')
    .eq('status', 'pending')
    .eq('details->>sessionId', sessionId);
  throwIfError(checkoutError, 'Open play checkout status could not be checked');
  if ((pendingCheckouts || []).length) {
    throw new Error('Wait for the open-play checkout to finish before deleting this session.');
  }
  const { data: unpaidRequests, error: requestsError } = await client.from('customer_payment_attempts')
    .select('id')
    .eq('product_type', 'open_play')
    .in('status', ['awaiting_approval', 'approved_to_pay', 'expired'])
    .eq('details->>sessionId', sessionId);
  throwIfError(requestsError, 'Open play requests could not be loaded');
  for (const request of unpaidRequests || []) {
    await reviewCustomerProductRequest(client, 'open_play', request.id, false);
  }
  const { data: players, error: readError } = await client.from('open_play_players')
    .select('id, data').eq('session_id', sessionId);
  throwIfError(readError, 'Open play payment proofs could not be loaded');
  const playerIds = (players || []).map((row) => row.id);
  if (playerIds.length) {
    const { data: paymentRows, error: paymentsError } = await client.from('customer_payment_attempts')
      .select('refund_status')
      .eq('product_type', 'open_play')
      .in('target_reference', playerIds)
      .in('refund_status', ['submitting', 'processing', 'failed', 'review_required']);
    throwIfError(paymentsError, 'Open play refund status could not be checked');
    if ((paymentRows || []).length) {
      throw new Error('Wait for pending refunds to finish before deleting this open play session.');
    }
  }
  const paths = (players || []).flatMap((row) => {
    if (!isRecord(row.data) || typeof row.data.paymentProof !== 'string') return [];
    const path = row.data.paymentProof;
    return path.startsWith('data:') ? [] : [path];
  });
  if (paths.length) {
    const { error } = await client.storage.from(PAYMENT_PROOF_BUCKET).remove(paths);
    throwIfError(error, 'Open play payment proofs could not be removed');
  }
  const { error } = await client.from('open_play_sessions').delete().eq('id', sessionId);
  throwIfError(error, 'The open play session could not be deleted');
}

export async function createCustomerOpenPlayHold(
  client: SupabaseClient,
  holdId: string,
  sessionId: string,
) {
  const { data, error } = await client.rpc('create_open_play_hold', {
    p_id: holdId,
    p_session_id: sessionId,
  });
  throwIfError(error, 'A place in this open play could not be held');
  return data as string;
}

export async function releaseCustomerOpenPlayHold(client: SupabaseClient, holdId: string) {
  const { error } = await client.rpc('release_open_play_hold', { p_id: holdId });
  throwIfError(error, 'The open play place hold could not be released');
}

const signMembershipProofs = async (
  client: SupabaseClient,
  rows: Array<{ data: unknown }>,
) => Promise.all(rows.map(async (row) => {
  if (!isRecord(row.data)) throw new Error('A loyalty membership has invalid stored data.');
  const member = { ...row.data } as CustomerLoyaltyMember;
  if (typeof member.proofImage === 'string' && !member.proofImage.startsWith('data:')) {
    const { data, error } = await client.storage.from(PAYMENT_PROOF_BUCKET)
      .createSignedUrl(member.proofImage, 3600);
    throwIfError(error, 'A loyalty payment proof could not be opened');
    if (!data) throw new Error('A loyalty payment proof could not be opened.');
    member.proofImage = data.signedUrl;
  }
  return member;
}));

export async function loadCustomerLoyaltyData(client: SupabaseClient, userId: string) {
  const [membersResult, bookingsResult, settingsResult, attemptsResult] = await Promise.all([
    client.from('loyalty_memberships').select('data').eq('owner_id', userId).order('created_at', { ascending: false }),
    client.from('bookings').select('data').eq('owner_id', userId).order('created_at', { ascending: false }),
    client.from('loyalty_program_settings').select('data').eq('id', 'main').maybeSingle(),
    client.from('customer_payment_attempts')
      .select('id, reference, details, expected_amount_cents, status, payment_method, payment_reference, proof_path, created_at')
      .eq('owner_id', userId)
      .eq('product_type', 'loyalty_membership')
      .in('status', ['awaiting_approval', 'approved_to_pay', 'payment_submitted', 'pending', 'expired', 'rejected'])
      .order('created_at', { ascending: false }),
  ]);
  throwIfError(membersResult.error, 'Your loyalty memberships could not be loaded');
  throwIfError(bookingsResult.error, 'Your bookings could not be loaded for loyalty rewards');
  throwIfError(settingsResult.error, 'Loyalty offer settings could not be loaded');
  throwIfError(attemptsResult.error, 'Your membership requests could not be loaded');

  const settings = settingsResult.data?.data;
  if (settings !== undefined && !isLoyaltyProgramSettings(settings)) {
    throw new Error('Stored loyalty offer settings are invalid.');
  }
  const members = await signMembershipProofs(client, membersResult.data || []);
  const requests = await Promise.all((attemptsResult.data || []).map(async (row) => {
    const request = mapLoyaltyPaymentRequest(row);
    if (row.proof_path) {
      const { data: proof, error: proofError } = await client.storage.from(PAYMENT_PROOF_BUCKET)
        .createSignedUrl(row.proof_path, 3600);
      throwIfError(proofError, 'A loyalty payment proof could not be opened');
      if (!proof) throw new Error('A loyalty payment proof could not be opened.');
      request.proofImage = proof.signedUrl;
    }
    return request;
  }));
  return {
    members: [...members, ...requests],
    bookings: (bookingsResult.data || []).map((row) => row.data as JsonRecord),
    programSettings: settings === undefined ? DEFAULT_LOYALTY_PROGRAM_SETTINGS : settings,
  };
}

const mapLoyaltyPaymentRequest = (row: {
  id: string;
  reference: string;
  details: unknown;
  expected_amount_cents: number;
  status: string;
  payment_method?: string | null;
  payment_reference?: string | null;
  created_at: string;
}): CustomerLoyaltyMember => {
  if (!isRecord(row.details)) throw new Error('A membership request has invalid stored data.');
  const details = row.details;
  if (
  typeof details.name !== 'string'
  || typeof details.phone !== 'string'
  || typeof details.email !== 'string'
  ) throw new Error('A membership request has invalid customer details.');
  const status = row.status;
  const expiresAt = typeof details.paymentExpiresAt === 'string' ? details.paymentExpiresAt : undefined;
  const paymentWindowExpired = status === 'approved_to_pay' && expiresAt
    ? new Date(expiresAt).getTime() <= Date.now()
    : false;
  return {
    ...(details as Partial<CustomerLoyaltyMember>),
    id: row.id,
    paymentAttemptId: row.id,
  name: details.name,
  phone: details.phone,
  email: details.email,
    approvalStatus: status,
    membershipStatus: status === 'rejected'
      ? 'Rejected'
      : status === 'approved_to_pay' || status === 'payment_submitted' || status === 'pending'
        ? 'ApprovedForPayment'
        : 'PendingReview',
    paymentStatus: status === 'payment_submitted'
      ? 'PaymentSubmitted'
      : status === 'pending'
      ? 'CheckoutPending'
      : status === 'approved_to_pay'
        ? paymentWindowExpired ? 'PaymentExpired' : 'AwaitingPayment'
        : status === 'expired'
          ? 'PaymentExpired'
          : status === 'rejected'
            ? 'NotPaid'
            : 'AwaitingApproval',
    paymentAttemptReference: row.reference,
    paymentMethod: row.payment_method || '',
    paymentReference: row.payment_reference || '',
    expectedPaymentAmount: row.expected_amount_cents / 100,
    paymentExpiresAt: expiresAt,
    paymentProofRejectedReason: typeof details.paymentProofRejectedReason === 'string'
      ? details.paymentProofRejectedReason
      : '',
    paymentSubmittedAt: typeof details.createdAt === 'string' ? details.createdAt : row.created_at,
    startedAt: typeof details.createdAt === 'string' ? details.createdAt : row.created_at,
    validUntil: '',
    proofImage: '',
  };
};

export async function loadAdminLoyaltyMemberships(client: SupabaseClient) {
  const [membersResult, attemptsResult] = await Promise.all([
    client.from('loyalty_memberships').select('data').order('created_at', { ascending: false }),
    client.from('customer_payment_attempts')
      .select('id, reference, details, expected_amount_cents, status, payment_method, payment_reference, proof_path, created_at')
      .eq('product_type', 'loyalty_membership')
      .in('status', ['awaiting_approval', 'approved_to_pay', 'payment_submitted', 'pending', 'expired', 'rejected'])
      .order('created_at', { ascending: false }),
  ]);
  throwIfError(membersResult.error, 'Loyalty memberships could not be loaded');
  throwIfError(attemptsResult.error, 'Unpaid membership requests could not be loaded');
  const members = await signMembershipProofs(client, membersResult.data || []);
  const requests = await Promise.all((attemptsResult.data || []).map(async (row) => {
    const request = mapLoyaltyPaymentRequest(row);
    if (row.proof_path) {
      const { data: proof, error: proofError } = await client.storage.from(PAYMENT_PROOF_BUCKET)
        .createSignedUrl(row.proof_path, 3600);
      throwIfError(proofError, 'A loyalty payment proof could not be opened');
      if (!proof) throw new Error('A loyalty payment proof could not be opened.');
      request.proofImage = proof.signedUrl;
    }
    return request;
  }));
  return [...members, ...requests];
}

export async function loadAdminLoyaltyProgramSettings(client: SupabaseClient) {
  const { data, error } = await client.from('loyalty_program_settings')
    .select('data').eq('id', 'main').maybeSingle();
  throwIfError(error, 'Loyalty offer settings could not be loaded');
  if (!data) return DEFAULT_LOYALTY_PROGRAM_SETTINGS;
  if (!isLoyaltyProgramSettings(data.data)) throw new Error('Stored loyalty offer settings are invalid.');
  return data.data;
}

export async function updateAdminLoyaltyMembership(
  client: SupabaseClient,
  member: CustomerLoyaltyMember,
) {
  const { data: current, error: readError } = await client.from('loyalty_memberships')
    .select('data').eq('id', member.id).single();
  throwIfError(readError, 'The loyalty membership could not be loaded');
  if (!isRecord(current?.data)) throw new Error('The loyalty membership has invalid stored data.');
  const updated = {
    ...current.data,
    ...member,
    proofImage: current.data.proofImage,
  };
  const validUntil = member.membershipStatus === 'Active' ? member.validUntil : null;
  const { error } = await client.from('loyalty_memberships')
    .update({ status: member.membershipStatus || 'Rejected', valid_until: validUntil, data: updated })
    .eq('id', member.id);
  throwIfError(error, 'The loyalty membership could not be updated');
  return updated as CustomerLoyaltyMember;
}

export async function saveAdminLoyaltyProgramSettings(
  client: SupabaseClient,
  settings: LoyaltyProgramSettings,
) {
  validateLoyaltyProgramSettings(settings);
  const { error } = await client.from('loyalty_program_settings').upsert({ id: 'main', data: settings });
  throwIfError(error, 'Loyalty offer settings could not be saved');
}
