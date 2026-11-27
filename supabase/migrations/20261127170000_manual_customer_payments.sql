alter table public.booking_payment_attempts
  add column if not exists payment_reference text,
  add column if not exists proof_path text;

alter table public.customer_payment_attempts
  add column if not exists payment_reference text,
  add column if not exists proof_path text;

create or replace function public.submit_customer_booking_payment_proof(
  p_attempt_id uuid,
  p_payment_method text,
  p_payment_reference text,
  p_proof_path text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sign in before submitting payment proof.';
  end if;
  if length(btrim(coalesce(p_payment_method, ''))) not between 1 and 80
     or length(coalesce(p_payment_reference, '')) > 160
     or length(coalesce(p_proof_path, '')) > 512
     or left(coalesce(p_proof_path, ''), length(auth.uid()::text || '/')) <> auth.uid()::text || '/'
     or p_proof_path like '%..%' then
    raise exception 'The payment details or proof image are invalid.';
  end if;

  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id and owner_id = auth.uid()
  for update;
  if not found or v_attempt.status <> 'approved_to_pay' then
    raise exception 'This booking is not awaiting payment proof.';
  end if;
  if v_attempt.expires_at <= now() then
    raise exception 'The 24-hour payment window expired. Contact the venue before sending payment.';
  end if;

  update public.booking_holds
  set expires_at = 'infinity'::timestamptz
  where id = v_attempt.hold_id
    and owner_id = auth.uid()
    and expires_at > now();
  if not found then
    raise exception 'The court-time hold expired. Contact the venue before sending payment.';
  end if;

  update public.booking_payment_attempts
  set status = 'payment_submitted',
      payment_method = btrim(p_payment_method),
      payment_reference = nullif(btrim(coalesce(p_payment_reference, '')), ''),
      proof_path = p_proof_path,
      booking_data = booking_data || jsonb_build_object(
        'paymentStatus', 'PaymentSubmitted',
        'paymentProofSubmittedAt', now(),
        'paymentProofRejectedReason', null
      ),
      updated_at = now()
  where id = p_attempt_id;
end;
$$;

create or replace function public.submit_customer_product_payment_proof(
  p_product_type text,
  p_attempt_id uuid,
  p_payment_method text,
  p_payment_reference text,
  p_proof_path text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
  v_session public.open_play_sessions%rowtype;
  v_expires_at timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Sign in before submitting payment proof.';
  end if;
  if p_product_type not in ('open_play', 'loyalty_membership')
     or length(btrim(coalesce(p_payment_method, ''))) not between 1 and 80
     or length(coalesce(p_payment_reference, '')) > 160
     or length(coalesce(p_proof_path, '')) > 512
     or left(coalesce(p_proof_path, ''), length(auth.uid()::text || '/')) <> auth.uid()::text || '/'
     or p_proof_path like '%..%' then
    raise exception 'The payment details or proof image are invalid.';
  end if;

  select * into v_attempt
  from public.customer_payment_attempts
  where id = p_attempt_id
    and owner_id = auth.uid()
    and product_type = p_product_type
  for update;
  if not found or v_attempt.status <> 'approved_to_pay' then
    raise exception 'This request is not awaiting payment proof.';
  end if;
  v_expires_at := nullif(v_attempt.details ->> 'paymentExpiresAt', '')::timestamptz;
  if v_expires_at is null or v_expires_at <= now() then
    raise exception 'The 24-hour payment window expired. Contact the venue before sending payment.';
  end if;

  if p_product_type = 'open_play' then
    select * into v_session
    from public.open_play_sessions
    where id = v_attempt.details ->> 'sessionId'
    for update;
    if not found or v_session.status <> 'Active' or v_session.session_date < current_date then
      raise exception 'This open play is no longer available. Contact the venue before sending payment.';
    end if;
    update public.open_play_holds
    set expires_at = 'infinity'::timestamptz
    where id = v_attempt.hold_id
      and owner_id = auth.uid()
      and session_id = v_session.id
      and expires_at > now();
    if not found then
      raise exception 'The open-play place hold expired. Contact the venue before sending payment.';
    end if;
  end if;

  update public.customer_payment_attempts
  set status = 'payment_submitted',
      payment_method = btrim(p_payment_method),
      payment_reference = nullif(btrim(coalesce(p_payment_reference, '')), ''),
      proof_path = p_proof_path,
      details = details || jsonb_build_object(
        'approvalStatus', 'payment_submitted',
        'paymentProofSubmittedAt', now(),
        'paymentProofRejectedReason', null
      ),
      updated_at = now()
  where id = p_attempt_id;
end;
$$;

create or replace function public.reject_customer_booking_payment_proof(
  p_attempt_id uuid,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
  v_booking_date date;
  v_booking_end time;
  v_expires_at timestamptz := now() + interval '24 hours';
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id
  for update;
  if not found or v_attempt.status <> 'payment_submitted' then
    raise exception 'This booking has no submitted payment proof to review.';
  end if;
  v_booking_date := (v_attempt.booking_data ->> 'bookingDate')::date;
  v_booking_end := (v_attempt.booking_data ->> 'endTime')::time;
  if v_booking_date < current_date or v_booking_date + v_booking_end <= now() then
    raise exception 'The booking date has passed. Resolve the submitted transfer with the customer.';
  end if;

  update public.booking_holds
  set expires_at = v_expires_at
  where id = v_attempt.hold_id and owner_id = v_attempt.owner_id;
  if not found then
    raise exception 'The court-time hold is no longer available. Contact the customer to resolve the payment.';
  end if;

  update public.booking_payment_attempts
  set status = 'approved_to_pay',
      expires_at = v_expires_at,
      payment_method = null,
      payment_reference = null,
      proof_path = null,
      booking_data = booking_data || jsonb_build_object(
        'paymentStatus', 'AwaitingPayment',
        'paymentExpiresAt', v_expires_at,
        'paymentProofRejectedAt', now(),
        'paymentProofRejectedReason', left(coalesce(nullif(btrim(p_reason), ''), 'Please upload a clear proof showing the exact payment amount.'), 500)
      ),
      updated_at = now()
  where id = p_attempt_id;
end;
$$;

create or replace function public.reject_customer_product_payment_proof(
  p_product_type text,
  p_attempt_id uuid,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
  v_session public.open_play_sessions%rowtype;
  v_max_players integer;
  v_joined integer;
  v_held integer;
  v_expires_at timestamptz := now() + interval '24 hours';
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  if p_product_type not in ('open_play', 'loyalty_membership') then
    raise exception 'The product type is invalid.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where id = p_attempt_id and product_type = p_product_type
  for update;
  if not found or v_attempt.status <> 'payment_submitted' then
    raise exception 'This request has no submitted payment proof to review.';
  end if;

  if p_product_type = 'open_play' then
    select * into v_session
    from public.open_play_sessions
    where id = v_attempt.details ->> 'sessionId'
    for update;
    if not found or v_session.status <> 'Active' or v_session.session_date < current_date then
      raise exception 'This open play is no longer active. Resolve the submitted transfer with the customer.';
    end if;
    v_max_players := greatest(1, coalesce(nullif(v_session.data ->> 'maxPlayers', '')::integer, 1));
    select count(*) into v_joined
    from public.open_play_players
    where session_id = v_session.id and status <> 'Rejected';
    select count(*) into v_held
    from public.open_play_holds
    where session_id = v_session.id and expires_at > now() and id <> v_attempt.hold_id;
    if v_joined + v_held >= v_max_players then
      raise exception 'No place is available to reopen this payment request.';
    end if;
    insert into public.open_play_holds (id, session_id, owner_id, expires_at)
    values (v_attempt.hold_id, v_session.id, v_attempt.owner_id, v_expires_at)
    on conflict (id) do update set expires_at = excluded.expires_at;
  end if;

  update public.customer_payment_attempts
  set status = 'approved_to_pay',
      payment_method = null,
      payment_reference = null,
      proof_path = null,
      details = details || jsonb_build_object(
        'approvalStatus', 'approved_to_pay',
        'paymentExpiresAt', v_expires_at,
        'paymentProofRejectedAt', now(),
        'paymentProofRejectedReason', left(coalesce(nullif(btrim(p_reason), ''), 'Please upload a clear proof showing the exact payment amount.'), 500)
      ),
      updated_at = now()
  where id = p_attempt_id;
end;
$$;

create or replace function public.confirm_customer_booking_manual_payment(p_attempt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
  v_date date;
  v_court_name text;
  v_start time;
  v_end time;
  v_record jsonb;
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id
  for update;
  if not found then
    raise exception 'The booking payment request was not found.';
  end if;
  if v_attempt.status = 'paid' then
    return jsonb_build_object('status', 'paid', 'reference', v_attempt.reference);
  end if;
  if v_attempt.status <> 'payment_submitted' or v_attempt.proof_path is null then
    raise exception 'There is no payment proof awaiting confirmation.';
  end if;

  v_date := (v_attempt.booking_data ->> 'bookingDate')::date;
  v_court_name := v_attempt.booking_data ->> 'court';
  v_start := (v_attempt.booking_data ->> 'startTime')::time;
  v_end := (v_attempt.booking_data ->> 'endTime')::time;
  perform pg_advisory_xact_lock(hashtext(v_court_name), hashtext(v_date::text));
  if v_date < current_date
     or v_date + v_end <= now()
     or not exists (
       select 1 from public.booking_holds
       where id = v_attempt.hold_id
         and owner_id = v_attempt.owner_id
         and expires_at > now()
     )
     or exists (
       select 1 from public.bookings b
       where b.court_name = v_court_name
         and b.booking_date = v_date
         and b.status <> 'Cancelled'
         and tsrange(v_date + b.start_at, v_date + b.end_at, '[)')
           && tsrange(v_date + v_start, v_date + v_end, '[)')
     ) then
    raise exception 'The court time is no longer available. Resolve the received payment with the customer before taking another action.';
  end if;

  v_record := v_attempt.booking_data || jsonb_build_object(
    'approvalStatus', 'approved_to_pay',
    'paymentStatus', 'Paid',
    'paymentMethod', v_attempt.payment_method,
    'paymentReference', v_attempt.payment_reference,
    'proofImage', v_attempt.proof_path,
    'paidAmountCents', v_attempt.expected_amount_cents,
    'refundStatus', 'none'
  );
  insert into public.bookings (
    reference, owner_id, booking_date, court_name, start_at, end_at, status, data
  )
  values (
    v_attempt.reference, v_attempt.owner_id, v_date, v_court_name, v_start, v_end, 'Pending', v_record
  );
  delete from public.booking_holds where id = v_attempt.hold_id;
  update public.booking_payment_attempts
  set status = 'paid',
      paid_amount_cents = expected_amount_cents,
      booking_reference = reference,
      booking_data = v_record,
      updated_at = now()
  where id = p_attempt_id;
  return jsonb_build_object('status', 'paid', 'reference', v_attempt.reference);
end;
$$;

create or replace function public.confirm_customer_product_manual_payment(
  p_product_type text,
  p_attempt_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
  v_session public.open_play_sessions%rowtype;
  v_max_players integer;
  v_joined integer;
  v_player_id text;
  v_player_record jsonb;
  v_membership_id text;
  v_member_record jsonb;
  v_target_reference text;
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  if p_product_type not in ('open_play', 'loyalty_membership') then
    raise exception 'The product type is invalid.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where id = p_attempt_id and product_type = p_product_type
  for update;
  if not found then
    raise exception 'The payment request was not found.';
  end if;
  if v_attempt.status = 'paid' then
    return jsonb_build_object('status', 'paid', 'targetReference', v_attempt.target_reference);
  end if;
  if v_attempt.status <> 'payment_submitted' or v_attempt.proof_path is null then
    raise exception 'There is no payment proof awaiting confirmation.';
  end if;

  if p_product_type = 'open_play' then
    select * into v_session
    from public.open_play_sessions
    where id = v_attempt.details ->> 'sessionId'
    for update;
    if not found or v_session.status <> 'Active' or v_session.session_date < current_date
       or not exists (
         select 1 from public.open_play_holds
         where id = v_attempt.hold_id
           and owner_id = v_attempt.owner_id
           and session_id = v_session.id
           and expires_at > now()
       ) then
      raise exception 'The open-play place is no longer available. Resolve the received payment with the customer.';
    end if;
    v_max_players := greatest(1, coalesce(nullif(v_session.data ->> 'maxPlayers', '')::integer, 1));
    select count(*) into v_joined
    from public.open_play_players
    where session_id = v_session.id and status <> 'Rejected';
    if v_joined + (
      select count(*) from public.open_play_holds
      where session_id = v_session.id and expires_at > now() and id <> v_attempt.hold_id
    ) >= v_max_players then
      raise exception 'The open play is full. Resolve the received payment with the customer.';
    end if;
    if exists (
      select 1 from public.open_play_players
      where session_id = v_session.id and owner_id = v_attempt.owner_id and status <> 'Rejected'
    ) then
      raise exception 'A registration already exists for this open play.';
    end if;

    v_player_id := 'PLAYER-' || gen_random_uuid()::text;
    v_player_record := (v_attempt.details - 'sessionDate' - 'sessionSnapshot') || jsonb_build_object(
      'id', v_player_id,
      'ownerId', v_attempt.owner_id,
      'joinedAt', now(),
      'approvalStatus', 'approved_to_pay',
      'status', 'Pending',
      'paymentStatus', 'Paid',
      'paymentMethod', v_attempt.payment_method,
      'paymentReference', v_attempt.payment_reference,
      'paymentAttemptReference', v_attempt.reference,
      'paymentProof', v_attempt.proof_path,
      'expectedPaymentAmount', v_attempt.expected_amount_cents::numeric / 100,
      'refundStatus', 'none'
    );
    insert into public.open_play_players (id, session_id, owner_id, status, data)
    values (v_player_id, v_session.id, v_attempt.owner_id, 'Pending', v_player_record);
    select count(*) into v_joined
    from public.open_play_players
    where session_id = v_session.id and status <> 'Rejected';
    update public.open_play_sessions
    set data = jsonb_set(data - 'players', '{joined}', to_jsonb(v_joined), true),
        updated_at = now()
    where id = v_session.id;
    delete from public.open_play_holds where id = v_attempt.hold_id;
    v_target_reference := v_player_id;
  else
    if exists (
      select 1 from public.loyalty_memberships
      where owner_id = v_attempt.owner_id
        and (status = 'PendingReview' or (status = 'Active' and valid_until >= now()))
    ) then
      raise exception 'An active or pending membership already exists.';
    end if;
    v_membership_id := 'LOY-' || upper(substr(replace(v_attempt.id::text, '-', ''), 1, 16));
    v_member_record := v_attempt.details || jsonb_build_object(
      'id', v_membership_id,
      'userId', v_attempt.owner_id,
      'startedAt', '',
      'validUntil', '',
      'approvalStatus', 'approved_to_pay',
      'membershipStatus', 'PendingReview',
      'paymentStatus', 'Paid',
      'paymentMethod', v_attempt.payment_method,
      'paymentReference', v_attempt.payment_reference,
      'paymentAttemptReference', v_attempt.reference,
      'proofImage', v_attempt.proof_path,
      'paymentSubmittedAt', now(),
      'paymentApprovedAt', '',
      'refundStatus', 'none'
    );
    insert into public.loyalty_memberships (id, owner_id, status, valid_until, data)
    values (v_membership_id, v_attempt.owner_id, 'PendingReview', null, v_member_record);
    v_target_reference := v_membership_id;
  end if;

  update public.customer_payment_attempts
  set status = 'paid',
      paid_amount_cents = expected_amount_cents,
      target_reference = v_target_reference,
      updated_at = now()
  where id = p_attempt_id;
  return jsonb_build_object('status', 'paid', 'targetReference', v_target_reference);
end;
$$;

revoke all on function public.submit_customer_booking_payment_proof(uuid, text, text, text) from public;
revoke all on function public.submit_customer_product_payment_proof(text, uuid, text, text, text) from public;
revoke all on function public.reject_customer_booking_payment_proof(uuid, text) from public;
revoke all on function public.reject_customer_product_payment_proof(text, uuid, text) from public;
revoke all on function public.confirm_customer_booking_manual_payment(uuid) from public;
revoke all on function public.confirm_customer_product_manual_payment(text, uuid) from public;

grant execute on function public.submit_customer_booking_payment_proof(uuid, text, text, text) to authenticated;
grant execute on function public.submit_customer_product_payment_proof(text, uuid, text, text, text) to authenticated;
grant execute on function public.reject_customer_booking_payment_proof(uuid, text) to authenticated;
grant execute on function public.reject_customer_product_payment_proof(text, uuid, text) to authenticated;
grant execute on function public.confirm_customer_booking_manual_payment(uuid) to authenticated;
grant execute on function public.confirm_customer_product_manual_payment(text, uuid) to authenticated;
