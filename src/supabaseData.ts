import type { SupabaseClient } from '@supabase/supabase-js';
import type { OpenPlayPlayer, OpenPlaySession } from './App';
import type { CourtPricingSettings } from './courtPricing';
import type { CustomerLoyaltyMember } from './customerLoyalty';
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

export async function submitCustomerBooking(
  client: SupabaseClient,
  userId: string,
  holdId: string,
  booking: JsonRecord,
  proofDataUrl: string,
) {
  const response = await fetch(proofDataUrl);
  if (!response.ok) throw new Error('The payment screenshot could not be prepared for upload.');
  const proofBlob = await response.blob();
  const extension = proofBlob.type === 'image/png' ? 'png' : proofBlob.type === 'image/webp' ? 'webp' : 'jpg';
  const proofPath = `${userId}/bookings/${String(booking.reference)}.${extension}`;
  const { error: uploadError } = await client.storage
    .from(PAYMENT_PROOF_BUCKET)
    .upload(proofPath, proofBlob, { contentType: proofBlob.type, upsert: false });
  throwIfError(uploadError, 'Payment proof upload failed');

  const bookingData = { ...booking };
  delete bookingData.proofImage;
  const { data, error } = await client.rpc('create_customer_booking', {
    p_booking: bookingData,
    p_hold_id: holdId,
    p_proof_path: proofPath,
  });
  if (error) {
    const { error: cleanupError } = await client.storage.from(PAYMENT_PROOF_BUCKET).remove([proofPath]);
    if (cleanupError) console.error('Unable to remove an unclaimed payment proof.', cleanupError);
    throw new Error(`The booking could not be saved: ${error.message}`);
  }
  if (!isRecord(data)) throw new Error('The booking was saved but the server returned an invalid response.');
  return data;
}

export async function loadAdminBookings(client: SupabaseClient) {
  const [bookingsResult, notesResult] = await Promise.all([
    client.from('bookings').select('reference, status, data, created_at').order('created_at', { ascending: false }),
    client.from('booking_admin_notes').select('reference, note'),
  ]);
  throwIfError(bookingsResult.error, 'Bookings could not be loaded');
  throwIfError(notesResult.error, 'Booking remarks could not be loaded');
  const notesByReference = new Map((notesResult.data || []).map((row) => [row.reference, row.note]));

  return Promise.all((bookingsResult.data || []).map(async (row) => {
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
  const [sessionsResult, playersResult] = await Promise.all([
    client.from('open_play_sessions').select('id, status, data')
      .eq('status', 'Active').order('session_date'),
    client.from('open_play_public_players').select('session_id, id, name, status'),
  ]);
  throwIfError(sessionsResult.error, 'Open play sessions could not be loaded');
  throwIfError(playersResult.error, 'Open play availability could not be loaded');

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

  return (sessionsResult.data || []).map((row) => {
    if (!isRecord(row.data)) throw new Error('An open play session has invalid stored data.');
    const players = playersBySession.get(row.id) || [];
    return {
      ...row.data,
      id: row.id,
      status: row.status,
      joined: players.length,
      players,
    } as OpenPlaySession;
  });
}

export async function loadAdminOpenPlaySessions(client: SupabaseClient) {
  const [sessionsResult, playersResult] = await Promise.all([
    client.from('open_play_sessions').select('id, status, data').order('session_date', { ascending: false }),
    client.from('open_play_players').select('id, session_id, status, data').order('created_at'),
  ]);
  throwIfError(sessionsResult.error, 'Open play sessions could not be loaded');
  throwIfError(playersResult.error, 'Open play registrations could not be loaded');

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

  return (sessionsResult.data || []).map((row) => {
    if (!isRecord(row.data)) throw new Error('An open play session has invalid stored data.');
    const players = playersBySession.get(row.id) || [];
    return {
      ...row.data,
      id: row.id,
      status: row.status,
      joined: players.filter((player) => player.status !== 'Rejected').length,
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
  void players;
  if (status !== 'Active') {
    const { error: holdsError } = await client.from('open_play_holds').delete().eq('session_id', session.id);
    throwIfError(holdsError, 'Active customer holds could not be released');
  }
  const { error } = await client.from('open_play_sessions')
    .update({ status, data: { ...data, status } })
    .eq('id', session.id);
  throwIfError(error, 'The open play session could not be updated');
}

export async function updateAdminOpenPlayPlayerStatus(
  client: SupabaseClient,
  session: OpenPlaySession,
  player: OpenPlayPlayer,
  status: OpenPlayPlayer['status'],
) {
  const { data: current, error: readError } = await client.from('open_play_players')
    .select('data').eq('id', player.id).eq('session_id', session.id).single();
  throwIfError(readError, 'The open play registration could not be loaded');
  if (!isRecord(current?.data)) throw new Error('The open play registration has invalid stored data.');
  const updatedPlayer = { ...player, status };
  const { error } = await client.from('open_play_players')
    .update({ status, data: { ...current.data, status } })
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
  const { data: players, error: readError } = await client.from('open_play_players')
    .select('data').eq('session_id', sessionId);
  throwIfError(readError, 'Open play payment proofs could not be loaded');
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

export async function submitCustomerOpenPlayRegistration(
  client: SupabaseClient,
  userId: string,
  holdId: string,
  player: Omit<OpenPlayPlayer, 'paymentProof'>,
  proofDataUrl: string,
) {
  const response = await fetch(proofDataUrl);
  if (!response.ok) throw new Error('The payment screenshot could not be prepared for upload.');
  const blob = await response.blob();
  const extension = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
  const proofPath = `${userId}/open-plays/${player.id}.${extension}`;
  const { error: uploadError } = await client.storage.from(PAYMENT_PROOF_BUCKET)
    .upload(proofPath, blob, { contentType: blob.type, upsert: false });
  throwIfError(uploadError, 'Open play payment proof upload failed');
  const { data, error } = await client.rpc('submit_open_play_registration', {
    p_player: player,
    p_hold_id: holdId,
    p_proof_path: proofPath,
  });
  if (error) {
    const { error: cleanupError } = await client.storage.from(PAYMENT_PROOF_BUCKET).remove([proofPath]);
    if (cleanupError) console.error('Unable to remove an unclaimed open play payment proof.', cleanupError);
    throw new Error(`Open play registration could not be saved: ${error.message}`);
  }
  if (!isRecord(data)) throw new Error('The registration was saved but the server returned invalid data.');
  return data as OpenPlayPlayer;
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
  const [membersResult, bookingsResult, settingsResult, venueResult] = await Promise.all([
    client.from('loyalty_memberships').select('data').eq('owner_id', userId).order('created_at', { ascending: false }),
    client.from('bookings').select('data').eq('owner_id', userId).order('created_at', { ascending: false }),
    client.from('loyalty_program_settings').select('data').eq('id', 'main').maybeSingle(),
    client.from('venue_settings').select('data').eq('id', 'main').maybeSingle(),
  ]);
  throwIfError(membersResult.error, 'Your loyalty memberships could not be loaded');
  throwIfError(bookingsResult.error, 'Your bookings could not be loaded for loyalty rewards');
  throwIfError(settingsResult.error, 'Loyalty offer settings could not be loaded');
  throwIfError(venueResult.error, 'Venue payment settings could not be loaded');

  const settings = settingsResult.data?.data;
  if (settings !== undefined && !isLoyaltyProgramSettings(settings)) {
    throw new Error('Stored loyalty offer settings are invalid.');
  }
  const venueSettings = isRecord(venueResult.data?.data) ? venueResult.data.data : {};
  const paymentMethods = Array.isArray(venueSettings.paymentMethods)
    ? venueSettings.paymentMethods
    : [];
  return {
    members: await signMembershipProofs(client, membersResult.data || []),
    bookings: (bookingsResult.data || []).map((row) => row.data as JsonRecord),
    programSettings: settings === undefined ? DEFAULT_LOYALTY_PROGRAM_SETTINGS : settings,
    paymentMethods,
  };
}

export async function loadAdminLoyaltyMemberships(client: SupabaseClient) {
  const { data, error } = await client.from('loyalty_memberships')
    .select('data').order('created_at', { ascending: false });
  throwIfError(error, 'Loyalty memberships could not be loaded');
  return signMembershipProofs(client, data || []);
}

export async function loadAdminLoyaltyProgramSettings(client: SupabaseClient) {
  const { data, error } = await client.from('loyalty_program_settings')
    .select('data').eq('id', 'main').maybeSingle();
  throwIfError(error, 'Loyalty offer settings could not be loaded');
  if (!data) return DEFAULT_LOYALTY_PROGRAM_SETTINGS;
  if (!isLoyaltyProgramSettings(data.data)) throw new Error('Stored loyalty offer settings are invalid.');
  return data.data;
}

export async function submitCustomerLoyaltyMembership(
  client: SupabaseClient,
  userId: string,
  member: CustomerLoyaltyMember,
  proofDataUrl: string,
) {
  const response = await fetch(proofDataUrl);
  if (!response.ok) throw new Error('The membership payment screenshot could not be prepared for upload.');
  const blob = await response.blob();
  const extension = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
  const proofPath = `${userId}/loyalty/${member.id}.${extension}`;
  const { error: uploadError } = await client.storage.from(PAYMENT_PROOF_BUCKET)
    .upload(proofPath, blob, { contentType: blob.type, upsert: false });
  throwIfError(uploadError, 'Membership payment proof upload failed');
  const membershipData = { ...member };
  delete membershipData.proofImage;
  const { data, error } = await client.rpc('submit_customer_loyalty_membership', {
    p_membership: membershipData,
    p_proof_path: proofPath,
  });
  if (error) {
    const { error: cleanupError } = await client.storage.from(PAYMENT_PROOF_BUCKET).remove([proofPath]);
    if (cleanupError) console.error('Unable to remove an unclaimed loyalty payment proof.', cleanupError);
    throw new Error(`The membership request could not be saved: ${error.message}`);
  }
  if (!isRecord(data)) throw new Error('The membership request was saved but the server returned invalid data.');
  const { data: signedUrl, error: signedUrlError } = await client.storage.from(PAYMENT_PROOF_BUCKET)
    .createSignedUrl(proofPath, 3600);
  throwIfError(signedUrlError, 'Your membership payment proof could not be opened');
  if (!signedUrl) throw new Error('Your membership request was saved but its proof could not be opened.');
  return { ...data, proofImage: signedUrl.signedUrl } as CustomerLoyaltyMember;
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
