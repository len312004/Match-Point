alter table public.booking_payment_attempts
  drop constraint if exists booking_payment_attempts_status_check;
alter table public.booking_payment_attempts
  add constraint booking_payment_attempts_status_check check (
    status in (
      'creating', 'pending', 'paid', 'checkout_failed', 'late_payment',
      'amount_mismatch', 'refund_required', 'refunded', 'awaiting_approval',
      'approved_to_pay', 'payment_submitted', 'rejected', 'expired'
    )
  );

alter table public.customer_payment_attempts
  drop constraint if exists customer_payment_attempts_status_check;
alter table public.customer_payment_attempts
  add constraint customer_payment_attempts_status_check check (
    status in (
      'creating', 'pending', 'paid', 'checkout_failed', 'late_payment',
      'amount_mismatch', 'refunded', 'awaiting_approval', 'approved_to_pay',
      'payment_submitted', 'rejected', 'expired'
    )
  );

drop index if exists public.booking_payment_attempts_active_hold_idx;
create unique index booking_payment_attempts_active_hold_idx
  on public.booking_payment_attempts (hold_id)
  where status in ('creating', 'pending', 'approved_to_pay', 'payment_submitted');

drop index if exists public.customer_payment_attempts_open_play_hold_idx;
create unique index customer_payment_attempts_open_play_hold_idx
  on public.customer_payment_attempts (hold_id)
  where product_type = 'open_play'
    and hold_id is not null
    and status in ('creating', 'pending', 'paid', 'late_payment', 'amount_mismatch', 'approved_to_pay', 'payment_submitted');

drop index if exists public.customer_payment_attempts_loyalty_owner_idx;
create unique index customer_payment_attempts_loyalty_owner_idx
  on public.customer_payment_attempts (owner_id)
  where product_type = 'loyalty_membership'
    and status in ('creating', 'pending', 'paid', 'late_payment', 'amount_mismatch', 'awaiting_approval', 'approved_to_pay', 'payment_submitted');

create unique index if not exists customer_payment_attempts_open_play_request_idx
  on public.customer_payment_attempts (owner_id, (details ->> 'sessionId'))
  where product_type = 'open_play'
    and status in ('awaiting_approval', 'approved_to_pay', 'payment_submitted', 'creating', 'pending', 'paid');

create or replace function public.defer_customer_booking_for_approval(p_attempt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sign in before submitting a booking request.';
  end if;
  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id and owner_id = auth.uid()
  for update;
  if not found or v_attempt.status <> 'creating' or v_attempt.checkout_url is not null then
    raise exception 'This booking request is no longer available for review.';
  end if;
  if not exists (
    select 1 from public.booking_holds
    where id = v_attempt.hold_id and owner_id = v_attempt.owner_id and expires_at > now()
  ) then
    raise exception 'Your court-time hold expired. Select the time again.';
  end if;

  delete from public.booking_holds
  where id = v_attempt.hold_id and owner_id = v_attempt.owner_id;
  update public.booking_payment_attempts
  set status = 'awaiting_approval',
      booking_reference = reference,
      booking_data = booking_data || jsonb_build_object(
        'status', 'Pending',
        'paymentStatus', 'AwaitingApproval',
        'approvalStatus', 'awaiting_approval'
      ),
      updated_at = now()
  where id = p_attempt_id
  returning * into v_attempt;

  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'reference', v_attempt.reference,
    'expectedAmountCents', v_attempt.expected_amount_cents,
    'status', v_attempt.status
  );
end;
$$;

create or replace function public.approve_customer_booking_payment_request(p_attempt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
  v_date date;
  v_start time;
  v_end time;
  v_court_name text;
  v_court jsonb;
  v_day_name text;
  v_schedule jsonb;
  v_schedule_start time;
  v_schedule_end time;
  v_hold_id text;
  v_expires_at timestamptz;
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id
  for update;
  if not found or not (
    v_attempt.status in ('awaiting_approval', 'expired')
    or (v_attempt.status = 'approved_to_pay' and v_attempt.expires_at <= now())
  ) then
    raise exception 'This booking request is no longer awaiting approval.';
  end if;

  v_date := (v_attempt.booking_data ->> 'bookingDate')::date;
  v_start := (v_attempt.booking_data ->> 'startTime')::time;
  v_end := (v_attempt.booking_data ->> 'endTime')::time;
  v_court_name := v_attempt.booking_data ->> 'court';
  if v_date < current_date or v_date + v_end <= now() or v_end <= v_start then
    raise exception 'The requested court time is no longer available.';
  end if;
  perform pg_advisory_xact_lock(hashtext(v_court_name), hashtext(v_date::text));
  delete from public.booking_holds where expires_at <= now();

  select data into v_court
  from public.courts where name = v_court_name and published;
  if v_court is null then
    raise exception 'This court is no longer available.';
  end if;
  v_day_name := case extract(dow from v_date)::integer
    when 0 then 'Sunday'
    when 1 then 'Monday'
    when 2 then 'Tuesday'
    when 3 then 'Wednesday'
    when 4 then 'Thursday'
    when 5 then 'Friday'
    else 'Saturday'
  end;
  v_schedule := v_court -> 'daySchedules' -> v_day_name;
  v_schedule_start := coalesce(
    nullif(v_schedule ->> 'start', ''),
    nullif(v_court ->> 'scheduleStart', ''),
    '06:00'
  )::time;
  v_schedule_end := coalesce(
    nullif(v_schedule ->> 'end', ''),
    nullif(v_court ->> 'scheduleEnd', ''),
    '24:00'
  )::time;
  if v_start < v_schedule_start or v_end > v_schedule_end then
    raise exception 'The requested time is no longer within the court schedule.';
  end if;
  if exists (
    select 1 from public.bookings b
    where b.court_name = v_court_name
      and b.booking_date = v_date
      and b.status <> 'Cancelled'
      and tsrange(v_date + b.start_at, v_date + b.end_at, '[)')
        && tsrange(v_date + v_start, v_date + v_end, '[)')
  ) or exists (
    select 1 from public.booking_holds h
    where h.court_name = v_court_name
      and h.booking_date = v_date
      and h.expires_at > now()
      and tsrange(v_date + h.start_at, v_date + h.end_at, '[)')
        && tsrange(v_date + v_start, v_date + v_end, '[)')
  ) then
    raise exception 'The requested court time is no longer available.';
  end if;
  if exists (
    select 1 from public.special_date_overrides o
    where o.override_date = v_date
      and (
        coalesce((o.data ->> 'closedAllDay')::boolean, false)
        or (
          (o.data ->> 'start') is not null
          and (o.data ->> 'end') is not null
          and tsrange(v_date + (o.data ->> 'start')::time, v_date + (o.data ->> 'end')::time, '[)')
            && tsrange(v_date + v_start, v_date + v_end, '[)')
        )
      )
  ) then
    raise exception 'The venue has closed the requested time.';
  end if;

  v_hold_id := 'approved-' || v_attempt.id::text;
  v_expires_at := now() + interval '24 hours';
  insert into public.booking_holds (id, owner_id, court_name, booking_date, start_at, end_at, expires_at)
  values (v_hold_id, v_attempt.owner_id, v_court_name, v_date, v_start, v_end, v_expires_at)
  on conflict (id) do update set expires_at = excluded.expires_at;

  update public.booking_payment_attempts
  set status = 'approved_to_pay',
      hold_id = v_hold_id,
      expires_at = v_expires_at,
      booking_data = booking_data || jsonb_build_object(
        'paymentStatus', 'AwaitingPayment',
        'approvalStatus', 'approved_to_pay',
        'paymentExpiresAt', v_expires_at
      ),
      updated_at = now()
  where id = v_attempt.id
  returning * into v_attempt;

  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'reference', v_attempt.reference,
    'status', v_attempt.status,
    'expiresAt', v_attempt.expires_at
  );
end;
$$;

create or replace function public.reject_customer_booking_payment_request(p_attempt_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
  v_proof_was_returned boolean;
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id
  for update;
  if not found or v_attempt.status not in ('awaiting_approval', 'approved_to_pay', 'expired') then
    raise exception 'This unpaid booking request cannot be rejected here.';
  end if;
  if v_attempt.payment_id is not null then
    raise exception 'A payment exists; use the refund process instead.';
  end if;
  v_proof_was_returned := v_attempt.booking_data ->> 'paymentProofRejectedAt' is not null;
  delete from public.booking_holds where id = v_attempt.hold_id;
  update public.booking_payment_attempts
  set status = 'rejected',
      refund_status = case when v_proof_was_returned then 'manual_required' else refund_status end,
      refund_reason = case when v_proof_was_returned
        then 'Payment proof was previously returned; verify whether an off-platform transfer arrived and refund manually if needed.'
        else 'Rejected by the venue before payment.'
      end,
      booking_data = booking_data || jsonb_build_object(
        'status', 'Cancelled',
        'paymentStatus', 'NotPaid',
        'approvalStatus', 'rejected',
        'refundStatus', case when v_proof_was_returned then 'manual_required' else 'none' end
      ),
      updated_at = now()
  where id = p_attempt_id;
end;
$$;

create or replace function public.prepare_approved_customer_booking_payment(p_attempt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sign in before paying for this booking.';
  end if;
  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id and owner_id = auth.uid()
  for update;
  if not found then
    raise exception 'The approved booking request could not be found.';
  end if;
  if v_attempt.status = 'pending' and v_attempt.checkout_url is not null then
    return jsonb_build_object(
      'attemptId', v_attempt.id,
      'reference', v_attempt.reference,
      'expectedAmountCents', v_attempt.expected_amount_cents,
      'checkoutUrl', v_attempt.checkout_url,
      'status', v_attempt.status
    );
  end if;
  if v_attempt.status <> 'approved_to_pay' then
    raise exception 'This booking is not approved for payment.';
  end if;
  if v_attempt.expires_at <= now() or not exists (
    select 1 from public.booking_holds
    where id = v_attempt.hold_id and owner_id = v_attempt.owner_id and expires_at > now()
  ) then
    delete from public.booking_holds where id = v_attempt.hold_id;
    update public.booking_payment_attempts
    set status = 'expired', updated_at = now()
    where id = p_attempt_id;
    select * into v_attempt from public.booking_payment_attempts where id = p_attempt_id;
    return jsonb_build_object(
      'attemptId', v_attempt.id,
      'reference', v_attempt.reference,
      'expectedAmountCents', v_attempt.expected_amount_cents,
      'checkoutUrl', null,
      'status', v_attempt.status
    );
  end if;
  update public.booking_payment_attempts
  set status = 'creating', updated_at = now()
  where id = p_attempt_id
  returning * into v_attempt;
  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'reference', v_attempt.reference,
    'expectedAmountCents', v_attempt.expected_amount_cents,
    'checkoutUrl', null,
    'status', v_attempt.status
  );
end;
$$;

create or replace function public.fail_customer_booking_checkout(p_attempt_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;
  update public.booking_payment_attempts
  set status = case
        when booking_data ->> 'approvalStatus' = 'approved_to_pay' then 'approved_to_pay'
        else 'checkout_failed'
      end,
      updated_at = now()
  where id = p_attempt_id and status = 'creating';
end;
$$;

create or replace function public.defer_customer_product_for_approval(p_attempt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
  v_session public.open_play_sessions%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sign in before submitting this request.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where id = p_attempt_id and owner_id = auth.uid()
  for update;
  if not found or v_attempt.status <> 'creating' or v_attempt.checkout_url is not null then
    raise exception 'This request is no longer available for review.';
  end if;
  if v_attempt.product_type = 'open_play' then
    select * into v_session
    from public.open_play_sessions
    where id = v_attempt.details ->> 'sessionId'
    for update;
    if not found or v_session.status <> 'Active' or v_session.session_date < current_date
       or not exists (
         select 1 from public.open_play_holds
         where id = v_attempt.hold_id and owner_id = v_attempt.owner_id
           and session_id = v_session.id and expires_at > now()
       ) then
      raise exception 'The open-play place hold expired. Select the session again.';
    end if;
  end if;
  delete from public.open_play_holds where id = v_attempt.hold_id and owner_id = v_attempt.owner_id;
  update public.customer_payment_attempts
  set status = 'awaiting_approval',
      details = details || jsonb_build_object('approvalStatus', 'awaiting_approval'),
      updated_at = now()
  where id = p_attempt_id
  returning * into v_attempt;
  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'reference', v_attempt.reference,
    'productType', v_attempt.product_type,
    'status', v_attempt.status,
    'expectedAmountCents', v_attempt.expected_amount_cents
  );
end;
$$;

create or replace function public.find_customer_product_payment_request(
  p_product_type text,
  p_hold_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := auth.uid();
  v_session_id text;
  v_attempt public.customer_payment_attempts%rowtype;
begin
  if v_owner_id is null then
    raise exception 'Sign in before checking payment requests.';
  end if;
  if p_product_type = 'open_play' then
    select session_id into v_session_id
    from public.open_play_holds
    where id = p_hold_id and owner_id = v_owner_id;
    if v_session_id is null then
      return null;
    end if;
    select * into v_attempt
    from public.customer_payment_attempts
    where owner_id = v_owner_id
      and product_type = 'open_play'
      and details ->> 'sessionId' = v_session_id
      and status in ('awaiting_approval', 'approved_to_pay', 'payment_submitted', 'pending', 'paid')
    order by created_at desc
    limit 1;
  elsif p_product_type = 'loyalty_membership' then
    select * into v_attempt
    from public.customer_payment_attempts
    where owner_id = v_owner_id
      and product_type = 'loyalty_membership'
      and status in ('awaiting_approval', 'approved_to_pay', 'payment_submitted', 'pending', 'paid')
    order by created_at desc
    limit 1;
  else
    raise exception 'The product type is invalid.';
  end if;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'reference', v_attempt.reference,
    'productType', v_attempt.product_type,
    'status', v_attempt.status,
    'expectedAmountCents', v_attempt.expected_amount_cents
  );
end;
$$;

create or replace function public.approve_customer_product_payment_request(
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
  v_joined integer;
  v_held integer;
  v_max_players integer;
  v_hold_id text;
  v_expires_at timestamptz;
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where id = p_attempt_id and product_type = p_product_type
  for update;
  if not found or not (
    v_attempt.status in ('awaiting_approval', 'expired')
    or (
      v_attempt.status = 'approved_to_pay'
      and coalesce((v_attempt.details ->> 'paymentExpiresAt')::timestamptz <= now(), false)
    )
  ) then
    raise exception 'This request is no longer awaiting approval.';
  end if;

  if p_product_type = 'open_play' then
    perform pg_advisory_xact_lock(hashtext(v_attempt.details ->> 'sessionId'));
    select * into v_session
    from public.open_play_sessions
    where id = v_attempt.details ->> 'sessionId'
    for update;
    if not found or v_session.status <> 'Active' or v_session.session_date < current_date
       or v_attempt.details ->> 'sessionDate' is distinct from v_session.session_date::text
       or v_attempt.details -> 'sessionSnapshot'
          is distinct from (v_session.data - 'joined' - 'players')
       or round(((v_session.data ->> 'pricePerHead')::numeric + 5) * 100)::integer
          <> v_attempt.expected_amount_cents then
      raise exception 'The open-play session changed or is no longer available.';
    end if;
    v_max_players := greatest(1, coalesce(nullif(v_session.data ->> 'maxPlayers', '')::integer, 1));
    select count(*) into v_joined
    from public.open_play_players
    where session_id = v_session.id and status <> 'Rejected';
    select count(*) into v_held
    from public.open_play_holds
    where session_id = v_session.id and expires_at > now() and id <> v_attempt.hold_id;
    if v_joined + v_held >= v_max_players then
      raise exception 'The open play is full. No payment is due for this request.';
    end if;
    if exists (
      select 1 from public.open_play_players
      where session_id = v_session.id and owner_id = v_attempt.owner_id and status <> 'Rejected'
    ) then
      raise exception 'A registration already exists for this open play.';
    end if;
    v_hold_id := 'approved-' || v_attempt.id::text;
    v_expires_at := now() + interval '24 hours';
    insert into public.open_play_holds (id, session_id, owner_id, expires_at)
    values (v_hold_id, v_session.id, v_attempt.owner_id, v_expires_at)
    on conflict (id) do update set expires_at = excluded.expires_at;
    update public.customer_payment_attempts
    set status = 'approved_to_pay',
        hold_id = v_hold_id,
        details = details || jsonb_build_object(
          'approvalStatus', 'approved_to_pay',
          'paymentExpiresAt', v_expires_at
        ),
        updated_at = now()
    where id = p_attempt_id
    returning * into v_attempt;
  else
    if exists (
      select 1 from public.loyalty_memberships
      where owner_id = v_attempt.owner_id and status in ('PendingReview', 'Active')
    ) then
      raise exception 'The customer already has a pending or active membership.';
    end if;
    update public.customer_payment_attempts
    set status = 'approved_to_pay',
        details = details || jsonb_build_object(
          'approvalStatus', 'approved_to_pay',
          'paymentExpiresAt', now() + interval '24 hours'
        ),
        updated_at = now()
    where id = p_attempt_id
    returning * into v_attempt;
  end if;

  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'reference', v_attempt.reference,
    'status', v_attempt.status,
    'expectedAmountCents', v_attempt.expected_amount_cents,
    'targetReference', v_attempt.target_reference
  );
end;
$$;

create or replace function public.reject_customer_product_payment_request(
  p_product_type text,
  p_attempt_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
  v_proof_was_returned boolean;
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where id = p_attempt_id and product_type = p_product_type
  for update;
  if not found or v_attempt.status not in ('awaiting_approval', 'approved_to_pay', 'expired') then
    raise exception 'This unpaid request cannot be rejected here.';
  end if;
  if v_attempt.payment_id is not null then
    raise exception 'A payment exists; use the refund process instead.';
  end if;
  v_proof_was_returned := v_attempt.details ->> 'paymentProofRejectedAt' is not null;
  if p_product_type = 'open_play' then
    delete from public.open_play_holds where id = v_attempt.hold_id;
  end if;
  update public.customer_payment_attempts
  set status = 'rejected',
      details = details || jsonb_build_object(
        'approvalStatus', 'rejected',
        'refundStatus', case when v_proof_was_returned then 'manual_required' else 'none' end
      ),
      refund_status = case when v_proof_was_returned then 'manual_required' else refund_status end,
      refund_reason = case when v_proof_was_returned
        then 'Payment proof was previously returned; verify whether an off-platform transfer arrived and refund manually if needed.'
        else 'Rejected by the venue before payment.'
      end,
      updated_at = now()
  where id = p_attempt_id;
end;
$$;

create or replace function public.prepare_approved_customer_product_payment(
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
begin
  if auth.uid() is null then
    raise exception 'Sign in before paying for this request.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where id = p_attempt_id
    and owner_id = auth.uid()
    and product_type = p_product_type
  for update;
  if not found then
    raise exception 'The approved request could not be found.';
  end if;
  if v_attempt.status = 'pending' and v_attempt.checkout_url is not null then
    return jsonb_build_object(
      'attemptId', v_attempt.id,
      'reference', v_attempt.reference,
      'expectedAmountCents', v_attempt.expected_amount_cents,
      'checkoutUrl', v_attempt.checkout_url,
      'details', v_attempt.details,
      'status', v_attempt.status
    );
  end if;
  if v_attempt.status <> 'approved_to_pay' then
    raise exception 'This request is not approved for payment.';
  end if;
  if p_product_type = 'open_play' and not exists (
    select 1 from public.open_play_holds
    where id = v_attempt.hold_id
      and owner_id = v_attempt.owner_id
      and session_id = v_attempt.details ->> 'sessionId'
      and expires_at > now()
  ) then
    delete from public.open_play_holds where id = v_attempt.hold_id;
    update public.customer_payment_attempts
    set status = 'expired', updated_at = now()
    where id = p_attempt_id;
    select * into v_attempt from public.customer_payment_attempts where id = p_attempt_id;
    return jsonb_build_object(
      'attemptId', v_attempt.id,
      'reference', v_attempt.reference,
      'expectedAmountCents', v_attempt.expected_amount_cents,
      'checkoutUrl', null,
      'details', v_attempt.details,
      'status', v_attempt.status
    );
  end if;
  update public.customer_payment_attempts
  set status = 'creating', updated_at = now()
  where id = p_attempt_id
  returning * into v_attempt;
  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'reference', v_attempt.reference,
    'expectedAmountCents', v_attempt.expected_amount_cents,
    'checkoutUrl', null,
    'details', v_attempt.details,
    'status', v_attempt.status
  );
end;
$$;

create or replace function public.fail_customer_product_checkout(p_attempt_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;
  update public.customer_payment_attempts
  set status = case
        when details ->> 'approvalStatus' = 'approved_to_pay' then 'approved_to_pay'
        else 'checkout_failed'
      end,
      updated_at = now()
  where id = p_attempt_id and status = 'creating';
end;
$$;

create or replace function public.complete_customer_product_payment(
  p_attempt_id uuid,
  p_session_id text,
  p_payment_id text,
  p_paid_amount_cents integer,
  p_currency text,
  p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
  v_hold public.open_play_holds%rowtype;
  v_session public.open_play_sessions%rowtype;
  v_settings jsonb;
  v_price numeric;
  v_membership_id text;
  v_member_record jsonb;
  v_player_id text;
  v_player_record jsonb;
  v_target_reference text;
  v_joined integer;
  v_max_players integer;
  v_reason text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where id = p_attempt_id
  for update;
  if not found then
    raise exception 'The product payment attempt was not found.';
  end if;
  if v_attempt.status = 'paid' then
    return jsonb_build_object('status', 'paid', 'shouldRefund', false);
  end if;
  if v_attempt.status in ('refunded', 'late_payment', 'amount_mismatch') then
    return jsonb_build_object('status', v_attempt.status, 'shouldRefund', false);
  end if;
  if v_attempt.checkout_session_id is distinct from p_session_id
     or p_payment_id is null or p_payment_id = ''
     or p_paid_amount_cents is null or p_paid_amount_cents < 1 then
    raise exception 'The PayMongo payment does not match this checkout session.';
  end if;
  if p_currency is distinct from 'PHP' or p_paid_amount_cents <> v_attempt.expected_amount_cents then
    update public.customer_payment_attempts
    set status = 'amount_mismatch',
        payment_id = p_payment_id,
        paid_amount_cents = p_paid_amount_cents,
        payment_method = p_payment_method,
        refund_status = 'submitting',
        refund_reason = 'The paid amount did not match the exact checkout amount.',
        updated_at = now()
    where id = p_attempt_id;
    return jsonb_build_object('status', 'amount_mismatch', 'shouldRefund', true);
  end if;

  if v_attempt.product_type = 'open_play' then
    select * into v_session
    from public.open_play_sessions
    where id = v_attempt.details ->> 'sessionId'
    for update;
    if not found or v_session.status <> 'Active' or v_session.session_date < current_date then
      v_reason := 'The open play is no longer available.';
    else
      select * into v_hold
      from public.open_play_holds
      where id = v_attempt.hold_id
        and owner_id = v_attempt.owner_id
        and session_id = v_session.id
        and expires_at > now()
      for update;
      if not found then
        v_reason := 'The open play place hold expired before payment was confirmed.';
      elsif v_attempt.details ->> 'sessionDate' is distinct from v_session.session_date::text
         or v_attempt.details -> 'sessionSnapshot'
            is distinct from (v_session.data - 'joined' - 'players') then
        v_reason := 'The open play details changed before payment was confirmed.';
      else
        v_price := (v_session.data ->> 'pricePerHead')::numeric;
        if v_price is null or round((v_price + 5) * 100)::integer <> v_attempt.expected_amount_cents then
          v_reason := 'The open play price changed before payment was confirmed.';
        else
          v_max_players := greatest(1, coalesce(nullif(v_session.data ->> 'maxPlayers', '')::integer, 1));
          select count(*) into v_joined
          from public.open_play_players
          where session_id = v_session.id and status <> 'Rejected';
          if v_joined + (
            select count(*) from public.open_play_holds
            where session_id = v_session.id and expires_at > now() and id <> v_hold.id
          ) >= v_max_players then
            v_reason := 'The open play reached capacity before payment was confirmed.';
          elsif exists (
            select 1 from public.open_play_players
            where session_id = v_session.id and owner_id = v_attempt.owner_id and status <> 'Rejected'
          ) then
            v_reason := 'A registration already exists for this open play.';
          end if;
        end if;
      end if;
    end if;
  elsif v_attempt.details ->> 'approvalStatus' = 'approved_to_pay' then
    if exists (
      select 1 from public.loyalty_memberships
      where owner_id = v_attempt.owner_id
        and (status = 'PendingReview' or (status = 'Active' and valid_until >= now()))
    ) then
      v_reason := 'An active or pending membership already exists.';
    end if;
  else
    select data into v_settings
    from public.loyalty_program_settings
    where id = 'main';
    if v_settings is null
       or current_date < (v_settings ->> 'promoStartDate')::date
       or current_date > (v_settings ->> 'promoEndDate')::date
       or round((v_settings ->> 'membershipFee')::numeric * 100)::integer <> v_attempt.expected_amount_cents
       or (v_settings ->> 'membershipMonths')::integer
          <> (v_attempt.details ->> 'membershipDurationMonths')::integer then
      v_reason := 'The membership offer changed or ended before payment was confirmed.';
    elsif exists (
      select 1 from public.loyalty_memberships
      where owner_id = v_attempt.owner_id
        and (status = 'PendingReview' or (status = 'Active' and valid_until >= now()))
    ) then
      v_reason := 'An active or pending membership already exists.';
    end if;
  end if;

  if v_reason is not null then
    update public.customer_payment_attempts
    set status = 'late_payment',
        payment_id = p_payment_id,
        paid_amount_cents = p_paid_amount_cents,
        payment_method = p_payment_method,
        refund_status = 'submitting',
        refund_reason = v_reason,
        updated_at = now()
    where id = p_attempt_id;
    return jsonb_build_object('status', 'late_payment', 'shouldRefund', true, 'reason', v_reason);
  end if;

  if v_attempt.product_type = 'open_play' then
    v_player_id := 'PLAYER-' || gen_random_uuid()::text;
    v_player_record := (v_attempt.details - 'sessionDate' - 'sessionSnapshot') || jsonb_build_object(
      'id', v_player_id,
      'ownerId', v_attempt.owner_id,
      'joinedAt', now(),
      'status', 'Pending',
      'paymentStatus', 'Paid',
      'paymentMethod', 'PayMongo (GCash)',
      'paymentReference', p_payment_id,
      'paymentAttemptReference', v_attempt.reference,
      'paymentId', p_payment_id,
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
    delete from public.open_play_holds where id = v_hold.id;
    v_target_reference := v_player_id;
  else
    v_membership_id := 'LOY-' || upper(substr(replace(v_attempt.id::text, '-', ''), 1, 16));
    v_member_record := v_attempt.details || jsonb_build_object(
      'id', v_membership_id,
      'userId', v_attempt.owner_id,
      'startedAt', '',
      'validUntil', '',
      'membershipStatus', 'PendingReview',
      'paymentStatus', 'Paid',
      'paymentMethod', 'PayMongo (GCash)',
      'paymentReference', p_payment_id,
      'paymentAttemptReference', v_attempt.reference,
      'paymentId', p_payment_id,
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
      payment_id = p_payment_id,
      paid_amount_cents = p_paid_amount_cents,
      payment_method = p_payment_method,
      target_reference = v_target_reference,
      updated_at = now()
  where id = p_attempt_id;
  return jsonb_build_object(
    'status', 'paid',
    'shouldRefund', false,
    'targetReference', v_target_reference
  );
end;
$$;

create or replace function public.guard_approved_payment_activation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_started_at timestamptz := now();
  v_months integer;
  v_valid_until timestamptz;
begin
  if tg_table_name = 'bookings'
     and new.data ->> 'approvalStatus' = 'approved_to_pay'
     and new.data ->> 'paymentStatus' = 'Paid' then
    new.status := 'Confirmed';
    new.data := new.data || jsonb_build_object('status', 'Confirmed');
  elsif tg_table_name = 'open_play_players'
     and new.data ->> 'approvalStatus' = 'approved_to_pay'
     and new.data ->> 'paymentStatus' = 'Paid' then
    new.status := 'Confirmed';
    new.data := new.data || jsonb_build_object('status', 'Confirmed');
  elsif tg_table_name = 'loyalty_memberships'
     and new.data ->> 'approvalStatus' = 'approved_to_pay'
     and new.data ->> 'paymentStatus' = 'Paid' then
    v_months := (new.data ->> 'membershipDurationMonths')::integer;
    if v_months < 1 or v_months > 36 then
      raise exception 'The approved membership duration is invalid.';
    end if;
    v_valid_until := v_started_at + make_interval(months => v_months);
    new.status := 'Active';
    new.valid_until := v_valid_until;
    new.data := new.data || jsonb_build_object(
      'membershipStatus', 'Active',
      'startedAt', v_started_at,
      'validUntil', v_valid_until,
      'paymentApprovedAt', v_started_at
    );
  end if;
  return new;
end;
$$;

drop trigger if exists booking_approval_payment_activation on public.bookings;
create trigger booking_approval_payment_activation
before insert on public.bookings
for each row execute function public.guard_approved_payment_activation();

drop trigger if exists open_play_approval_payment_activation on public.open_play_players;
create trigger open_play_approval_payment_activation
before insert on public.open_play_players
for each row execute function public.guard_approved_payment_activation();

drop trigger if exists loyalty_approval_payment_activation on public.loyalty_memberships;
create trigger loyalty_approval_payment_activation
before insert on public.loyalty_memberships
for each row execute function public.guard_approved_payment_activation();

create or replace function public.get_public_open_play_hold_counts()
returns table(session_id text, held_count bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select h.session_id, count(*)
  from public.open_play_holds h
  join public.open_play_sessions s on s.id = h.session_id
  where h.expires_at > now()
    and s.status = 'Active'
    and s.session_date >= current_date
  group by h.session_id
$$;

revoke all on function public.defer_customer_booking_for_approval(uuid) from public;
revoke all on function public.approve_customer_booking_payment_request(uuid) from public;
revoke all on function public.reject_customer_booking_payment_request(uuid) from public;
revoke all on function public.prepare_approved_customer_booking_payment(uuid) from public;
revoke all on function public.defer_customer_product_for_approval(uuid) from public;
revoke all on function public.find_customer_product_payment_request(text, text) from public;
revoke all on function public.approve_customer_product_payment_request(text, uuid) from public;
revoke all on function public.reject_customer_product_payment_request(text, uuid) from public;
revoke all on function public.prepare_approved_customer_product_payment(text, uuid) from public;
revoke all on function public.guard_approved_payment_activation() from public;
revoke all on function public.get_public_open_play_hold_counts() from public;

grant execute on function public.defer_customer_booking_for_approval(uuid) to authenticated;
grant execute on function public.approve_customer_booking_payment_request(uuid) to authenticated;
grant execute on function public.reject_customer_booking_payment_request(uuid) to authenticated;
grant execute on function public.prepare_approved_customer_booking_payment(uuid) to authenticated;
grant execute on function public.defer_customer_product_for_approval(uuid) to authenticated;
grant execute on function public.find_customer_product_payment_request(text, text) to authenticated;
grant execute on function public.approve_customer_product_payment_request(text, uuid) to authenticated;
grant execute on function public.reject_customer_product_payment_request(text, uuid) to authenticated;
grant execute on function public.prepare_approved_customer_product_payment(text, uuid) to authenticated;
grant execute on function public.get_public_open_play_hold_counts() to anon, authenticated;
