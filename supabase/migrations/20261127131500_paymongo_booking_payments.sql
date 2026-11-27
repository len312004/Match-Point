create table if not exists public.booking_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  hold_id text not null,
  reference text not null unique,
  session_id text unique,
  checkout_url text,
  booking_data jsonb not null,
  expected_amount_cents integer not null check (expected_amount_cents > 0),
  expires_at timestamptz not null,
  status text not null default 'creating' check (
    status in (
      'creating', 'pending', 'paid', 'checkout_failed', 'late_payment',
      'amount_mismatch', 'refund_required', 'refunded'
    )
  ),
  payment_id text unique,
  paid_amount_cents integer,
  payment_method text,
  booking_reference text,
  refund_id text unique,
  refund_status text not null default 'none' check (
    refund_status in (
      'none', 'submitting', 'processing', 'succeeded', 'failed',
      'review_required', 'manual_required'
    )
  ),
  refund_link text,
  refund_error text,
  refund_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists booking_payment_attempts_active_hold_idx
  on public.booking_payment_attempts (hold_id)
  where status in ('creating', 'pending');

create index if not exists booking_payment_attempts_owner_created_idx
  on public.booking_payment_attempts (owner_id, created_at desc);

alter table public.booking_payment_attempts enable row level security;

drop policy if exists "Customers and admins read booking payment attempts"
  on public.booking_payment_attempts;
create policy "Customers and admins read booking payment attempts"
  on public.booking_payment_attempts for select
  to authenticated
  using (owner_id = auth.uid() or public.is_app_admin());

grant select on public.booking_payment_attempts to authenticated;

create or replace function public.prepare_customer_booking_payment(
  p_hold_id text,
  p_customer jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := auth.uid();
  v_hold public.booking_holds%rowtype;
  v_attempt public.booking_payment_attempts%rowtype;
  v_attempt_id uuid;
  v_reference text;
  v_date date;
  v_court_name text;
  v_start time;
  v_end time;
  v_start_min integer;
  v_end_min integer;
  v_hour integer;
  v_duration integer;
  v_day_name text;
  v_schedule jsonb;
  v_schedule_start time;
  v_schedule_end time;
  v_court jsonb;
  v_settings jsonb;
  v_customer_type text := 'Regular';
  v_regular_rate numeric;
  v_rate numeric;
  v_subtotal numeric := 0;
  v_fee_plan text;
  v_fee_payer text;
  v_fee_amount numeric;
  v_fee_blocks integer;
  v_due numeric;
  v_expected_amount_cents integer;
  v_name text;
  v_email text;
  v_phone text;
  v_notes text;
  v_client_expected_amount_cents integer;
  v_name_parts text[];
  v_booking_data jsonb;
begin
  if v_owner_id is null then
    raise exception 'Sign in before starting a booking payment.';
  end if;
  if p_hold_id is null or jsonb_typeof(p_customer) <> 'object' then
    raise exception 'The booking details are invalid.';
  end if;

  v_name := btrim(coalesce(p_customer ->> 'name', ''));
  v_email := btrim(coalesce(p_customer ->> 'email', ''));
  v_phone := btrim(coalesce(p_customer ->> 'phone', ''));
  v_notes := btrim(coalesce(p_customer ->> 'notes', ''));
  if p_customer ? 'expectedAmountCents' then
    if coalesce(p_customer ->> 'expectedAmountCents', '') !~ '^[0-9]+$' then
      raise exception 'The displayed booking total is invalid. Review the price and try again.';
    end if;
    v_client_expected_amount_cents := (p_customer ->> 'expectedAmountCents')::integer;
  end if;
  if v_name = '' or length(v_name) > 120
     or v_email = ''
     or v_email !~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
     or v_phone = ''
     or length(v_email) > 254
     or length(v_phone) > 40
     or length(v_notes) > 500 then
    raise exception 'Enter a valid name, email, and phone number.';
  end if;

  select * into v_hold
  from public.booking_holds
  where id = p_hold_id and owner_id = v_owner_id
  for update;
  if not found or v_hold.expires_at <= now() then
    raise exception 'Your court-time hold expired. Select the time again.';
  end if;

  v_date := v_hold.booking_date;
  v_court_name := v_hold.court_name;
  v_start := v_hold.start_at;
  v_end := v_hold.end_at;
  perform pg_advisory_xact_lock(hashtext(v_court_name), hashtext(v_date::text));

  select * into v_attempt
  from public.booking_payment_attempts
  where hold_id = p_hold_id
    and owner_id = v_owner_id
    and status in ('creating', 'pending')
    and expires_at > now()
  order by created_at desc
  limit 1
  for update;
  if found then
    if v_attempt.checkout_url is not null then
      if v_client_expected_amount_cents is not null
         and v_client_expected_amount_cents <> v_attempt.expected_amount_cents then
        raise exception 'The booking price changed. Close checkout and review the updated price.';
      end if;
      return jsonb_build_object(
        'attemptId', v_attempt.id,
        'reference', v_attempt.reference,
        'expectedAmountCents', v_attempt.expected_amount_cents,
        'checkoutUrl', v_attempt.checkout_url,
        'status', v_attempt.status
      );
    end if;
    raise exception 'Your secure checkout is already being prepared. Please try again shortly.';
  end if;

  if v_date < current_date or v_end <= v_start
     or extract(minute from v_start) <> 0 or extract(minute from v_end) <> 0 then
    raise exception 'The selected court time is no longer available.';
  end if;

  select data into v_court
  from public.courts
  where name = v_court_name and published;
  if v_court is null then
    raise exception 'This court is not available for booking.';
  end if;

  select data into v_settings from public.venue_settings where id = 'main';
  v_settings := coalesce(v_settings, '{}'::jsonb);

  if exists (
    select 1 from public.special_date_overrides o
    where o.override_date = v_date
      and (
        coalesce((o.data ->> 'closedAllDay')::boolean, false)
        or (
          (o.data ->> 'start') is not null
          and (o.data ->> 'end') is not null
          and tsrange(
            v_date + (o.data ->> 'start')::time,
            v_date + (o.data ->> 'end')::time,
            '[)'
          ) && tsrange(v_date + v_start, v_date + v_end, '[)')
        )
      )
  ) then
    raise exception 'The venue has closed the selected time.';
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
    raise exception 'The selected time is outside this court schedule.';
  end if;

  if exists (
    select 1 from public.bookings b
    where b.court_name = v_court_name
      and b.booking_date = v_date
      and b.status <> 'Cancelled'
      and tsrange(v_date + b.start_at, v_date + b.end_at, '[)')
        && tsrange(v_date + v_start, v_date + v_end, '[)')
  ) then
    raise exception 'That court time has already been booked.';
  end if;

  if exists (
    select 1 from public.loyalty_memberships lm
    where lm.owner_id = v_owner_id
      and lm.status = 'Active'
      and lm.valid_until >= now()
  ) then
    v_customer_type := 'Member';
  end if;

  v_start_min := extract(hour from v_start)::integer * 60 + extract(minute from v_start)::integer;
  v_end_min := extract(hour from v_end)::integer * 60 + extract(minute from v_end)::integer;
  v_duration := (v_end_min - v_start_min) / 60;
  if v_duration < 1 or v_duration > 24 then
    raise exception 'The booking duration is invalid.';
  end if;

  for v_hour in
    select generate_series(v_start_min / 60, (v_end_min / 60) - 1)
  loop
    v_regular_rate := case when v_hour >= 6 and v_hour < 17
      then coalesce(nullif(v_court ->> 'regularDayRate', '')::numeric, 350)
      else coalesce(nullif(v_court ->> 'regularNightRate', '')::numeric, 350)
    end;
    v_rate := case
      when v_customer_type = 'Member' then greatest(0, v_regular_rate - 50)
      else v_regular_rate
    end;
    v_subtotal := v_subtotal + v_rate;
  end loop;

  v_fee_plan := case when v_settings ->> 'feePlan' = 'perBooking' then 'perBooking' else 'per3Hours' end;
  v_fee_payer := case when v_settings ->> 'feePayer' = 'venue' then 'venue' else 'player' end;
  v_fee_blocks := floor(v_duration / 3.0)::integer;
  v_fee_amount := case when v_fee_plan = 'perBooking' then 18 else v_fee_blocks * 5 end;
  v_due := v_subtotal + case when v_fee_payer = 'player' then v_fee_amount else 0 end;
  v_expected_amount_cents := round(v_due * 100)::integer;
  if v_expected_amount_cents < 100 then
    raise exception 'The booking price is below PayMongo''s minimum charge.';
  end if;
  if v_client_expected_amount_cents is not null
     and v_client_expected_amount_cents <> v_expected_amount_cents then
    raise exception 'The booking price changed. Close checkout and review the updated price.';
  end if;

  v_attempt_id := gen_random_uuid();
  v_reference := 'RSV-' || to_char(v_date, 'YYYYMMDD') || '-' ||
    upper(substr(replace(v_attempt_id::text, '-', ''), 1, 6));
  v_name_parts := regexp_split_to_array(v_name, '[[:space:]]+');
  v_booking_data := jsonb_build_object(
    'reference', v_reference,
    'userId', v_owner_id,
    'date', to_char(v_date, 'Dy, Mon FMDD, YYYY'),
    'customer', v_name,
    'email', v_email,
    'phone', v_phone,
    'notes', v_notes,
    'initials', upper(left(v_name_parts[1], 1) || left(v_name_parts[array_length(v_name_parts, 1)], 1)),
    'customerType', v_customer_type,
    'court', v_court_name,
    'time', to_char(v_start, 'FMHH12:MI AM') || ' – ' || to_char(v_end, 'FMHH12:MI AM'),
    'duration', '(' || v_duration::text || 'h)',
    'amount', v_subtotal::text,
    'feeAmount', v_fee_amount,
    'feePayer', v_fee_payer,
    'feePlan', v_fee_plan,
    'feeBlocks', v_fee_blocks,
    'status', 'Pending',
    'paymentStatus', 'Pending',
    'paymentMethod', 'PayMongo (GCash)',
    'paymentReference', '',
    'proofImage', '',
    'bookingDate', v_date::text,
    'startTime', v_start::text,
    'endTime', v_end::text
  );

  insert into public.booking_payment_attempts (
    id, owner_id, hold_id, reference, booking_data, expected_amount_cents, expires_at
  )
  values (
    v_attempt_id, v_owner_id, p_hold_id, v_reference, v_booking_data,
    v_expected_amount_cents, v_hold.expires_at
  );

  return jsonb_build_object(
    'attemptId', v_attempt_id,
    'reference', v_reference,
    'expectedAmountCents', v_expected_amount_cents,
    'status', 'creating'
  );
end;
$$;

create or replace function public.finish_customer_booking_checkout(
  p_attempt_id uuid,
  p_session_id text,
  p_checkout_url text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;
  if p_session_id is null or p_session_id = ''
     or p_checkout_url is null or p_checkout_url !~ '^https://checkout\.paymongo\.com/' then
    raise exception 'PayMongo returned an invalid checkout session.';
  end if;

  update public.booking_payment_attempts
  set session_id = p_session_id,
      checkout_url = p_checkout_url,
      status = 'pending',
      updated_at = now()
  where id = p_attempt_id
    and status = 'creating'
  returning * into v_attempt;
  if not found then
    raise exception 'The booking payment session could not be saved.';
  end if;

  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'reference', v_attempt.reference,
    'expectedAmountCents', v_attempt.expected_amount_cents,
    'checkoutUrl', v_attempt.checkout_url,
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
  set status = 'checkout_failed', updated_at = now()
  where id = p_attempt_id
    and status = 'creating';
end;
$$;

create or replace function public.complete_customer_booking_payment(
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
  v_attempt public.booking_payment_attempts%rowtype;
  v_date date;
  v_court_name text;
  v_start time;
  v_end time;
  v_court jsonb;
  v_day_name text;
  v_schedule jsonb;
  v_schedule_start time;
  v_schedule_end time;
  v_reason text;
  v_record jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;

  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id
  for update;
  if not found then
    raise exception 'The booking payment attempt was not found.';
  end if;

  if v_attempt.status = 'paid' then
    return jsonb_build_object(
      'status', 'paid',
      'shouldRefund', false,
      'bookingReference', v_attempt.booking_reference
    );
  end if;
  if v_attempt.status in ('refund_required', 'late_payment', 'amount_mismatch', 'refunded')
     and v_attempt.refund_status <> 'none' then
    return jsonb_build_object(
      'status', v_attempt.status,
      'refundStatus', v_attempt.refund_status,
      'shouldRefund', false,
      'bookingReference', v_attempt.booking_reference
    );
  end if;
  if v_attempt.status <> 'pending'
     or p_session_id is distinct from v_attempt.session_id
     or p_payment_id is null or p_payment_id = ''
     or p_paid_amount_cents is null or p_paid_amount_cents < 1 then
    raise exception 'The PayMongo payment does not match this checkout session.';
  end if;

  if p_currency is distinct from 'PHP' or p_paid_amount_cents <> v_attempt.expected_amount_cents then
    update public.booking_payment_attempts
    set status = 'amount_mismatch',
        payment_id = p_payment_id,
        paid_amount_cents = p_paid_amount_cents,
        payment_method = p_payment_method,
        refund_status = 'submitting',
        refund_reason = 'The paid amount did not match the booking total.',
        updated_at = now()
    where id = p_attempt_id;
    return jsonb_build_object(
      'status', 'amount_mismatch',
      'shouldRefund', true,
      'refundAmountCents', p_paid_amount_cents,
      'reason', 'The paid amount did not match the booking total.'
    );
  end if;

  v_date := (v_attempt.booking_data ->> 'bookingDate')::date;
  v_court_name := v_attempt.booking_data ->> 'court';
  v_start := (v_attempt.booking_data ->> 'startTime')::time;
  v_end := (v_attempt.booking_data ->> 'endTime')::time;
  perform pg_advisory_xact_lock(hashtext(v_court_name), hashtext(v_date::text));

  if v_date < current_date then
    v_reason := 'The booking date passed before payment was confirmed.';
  elsif not exists (
    select 1 from public.booking_holds h
    where h.id = v_attempt.hold_id
      and h.owner_id = v_attempt.owner_id
      and h.court_name = v_court_name
      and h.booking_date = v_date
      and h.start_at = v_start
      and h.end_at = v_end
      and h.expires_at > now()
  ) then
    v_reason := 'The court-time hold expired before payment was confirmed.';
  elsif exists (
    select 1 from public.bookings b
    where b.court_name = v_court_name
      and b.booking_date = v_date
      and b.status <> 'Cancelled'
      and tsrange(v_date + b.start_at, v_date + b.end_at, '[)')
        && tsrange(v_date + v_start, v_date + v_end, '[)')
  ) then
    v_reason := 'The court time is no longer available.';
  else
    select data into v_court
    from public.courts
    where name = v_court_name and published;
    if v_court is null then
      v_reason := 'The court is no longer available.';
    elsif exists (
      select 1 from public.special_date_overrides o
      where o.override_date = v_date
        and (
          coalesce((o.data ->> 'closedAllDay')::boolean, false)
          or (
            (o.data ->> 'start') is not null
            and (o.data ->> 'end') is not null
            and tsrange(
              v_date + (o.data ->> 'start')::time,
              v_date + (o.data ->> 'end')::time,
              '[)'
            ) && tsrange(v_date + v_start, v_date + v_end, '[)')
          )
        )
    ) then
      v_reason := 'The venue closed the selected time before payment was confirmed.';
    else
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
        v_reason := 'The selected time is outside the current court schedule.';
      end if;
    end if;
  end if;

  if v_reason is not null then
    update public.booking_payment_attempts
    set status = 'late_payment',
        payment_id = p_payment_id,
        paid_amount_cents = p_paid_amount_cents,
        payment_method = p_payment_method,
        refund_status = 'submitting',
        refund_reason = v_reason,
        updated_at = now()
    where id = p_attempt_id;
    return jsonb_build_object(
      'status', 'late_payment',
      'shouldRefund', true,
      'refundAmountCents', p_paid_amount_cents,
      'reason', v_reason
    );
  end if;

  v_record := v_attempt.booking_data || jsonb_build_object(
    'paymentStatus', 'Paid',
    'paymentMethod', 'PayMongo (GCash)',
    'paymentReference', p_payment_id,
    'proofImage', '',
    'paymongoPaymentId', p_payment_id,
    'paymongoCheckoutSessionId', p_session_id,
    'paidAmountCents', p_paid_amount_cents,
    'refundStatus', 'none'
  );

  insert into public.bookings (
    reference, owner_id, booking_date, court_name, start_at, end_at, status, data
  )
  values (
    v_attempt.reference, v_attempt.owner_id, v_date, v_court_name, v_start, v_end, 'Pending', v_record
  );

  delete from public.booking_holds
  where id = v_attempt.hold_id and owner_id = v_attempt.owner_id;

  update public.booking_payment_attempts
  set status = 'paid',
      payment_id = p_payment_id,
      paid_amount_cents = p_paid_amount_cents,
      payment_method = p_payment_method,
      booking_reference = v_attempt.reference,
      updated_at = now()
  where id = p_attempt_id;

  return jsonb_build_object(
    'status', 'paid',
    'shouldRefund', false,
    'bookingReference', v_attempt.reference
  );
end;
$$;

create or replace function public.begin_booking_payment_refund(p_reference text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_booking public.bookings%rowtype;
  v_attempt public.booking_payment_attempts%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;

  select * into v_booking
  from public.bookings
  where reference = p_reference
  for update;
  if not found then
    raise exception 'The selected booking could not be found.';
  end if;

  select * into v_attempt
  from public.booking_payment_attempts
  where booking_reference = p_reference
  for update;

  if not found or v_attempt.payment_id is null then
    update public.bookings
    set status = 'Cancelled',
        data = data || jsonb_build_object(
          'status', 'Cancelled',
          'rejected', true,
          'refundStatus', 'manual_required'
        ),
        updated_at = now()
    where reference = p_reference;
    return jsonb_build_object(
      'bookingStatus', 'Cancelled',
      'refundStatus', 'manual_required',
      'message', 'This booking was not paid through PayMongo and needs a manual refund.'
    );
  end if;

  if v_attempt.refund_status in ('submitting', 'processing', 'succeeded', 'review_required') then
    return jsonb_build_object(
      'bookingStatus', v_booking.status,
      'refundStatus', v_attempt.refund_status,
      'message', case
        when v_attempt.refund_status = 'review_required'
          then 'The refund request outcome needs to be checked in PayMongo before trying again.'
        else 'A refund request is already in progress or complete.'
      end
    );
  end if;

  if v_attempt.status <> 'paid' or v_attempt.paid_amount_cents is null then
    raise exception 'The payment is not eligible for an automatic refund.';
  end if;

  update public.booking_payment_attempts
  set refund_status = 'submitting',
      refund_error = null,
      updated_at = now()
  where id = v_attempt.id;
  update public.bookings
  set status = 'Pending',
      data = data || jsonb_build_object(
        'status', 'Pending',
        'refundStatus', 'submitting',
        'refundError', ''
      ),
      updated_at = now()
  where reference = p_reference;

  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'paymentId', v_attempt.payment_id,
    'amountCents', v_attempt.paid_amount_cents,
    'bookingStatus', 'Pending',
    'refundStatus', 'submitting',
    'shouldSubmit', true
  );
end;
$$;

create or replace function public.save_booking_payment_refund(
  p_attempt_id uuid,
  p_refund_id text,
  p_refund_status text,
  p_refund_link text default null,
  p_refund_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
  v_booking_status text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;
  if p_refund_status not in ('processing', 'succeeded', 'failed', 'review_required') then
    raise exception 'The refund status is invalid.';
  end if;

  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id
  for update;
  if not found then
    raise exception 'The booking payment attempt was not found.';
  end if;

  update public.booking_payment_attempts
  set refund_id = coalesce(p_refund_id, refund_id),
      refund_status = p_refund_status,
      refund_link = coalesce(p_refund_link, refund_link),
      refund_error = nullif(p_refund_error, ''),
      status = case when p_refund_status = 'succeeded' then 'refunded' else status end,
      updated_at = now()
  where id = p_attempt_id;

  if v_attempt.booking_reference is not null then
    update public.bookings
    set status = case when p_refund_status = 'succeeded' then 'Cancelled' else status end,
        data = data || jsonb_build_object(
          'status', case when p_refund_status = 'succeeded' then 'Cancelled' else status end,
          'rejected', p_refund_status = 'succeeded',
          'refundStatus', p_refund_status,
          'refundId', coalesce(p_refund_id, v_attempt.refund_id, ''),
          'refundTransferLink', coalesce(p_refund_link, v_attempt.refund_link, ''),
          'refundError', coalesce(p_refund_error, '')
        ),
        updated_at = now()
    where reference = v_attempt.booking_reference
    returning status into v_booking_status;
  end if;

  return jsonb_build_object(
    'bookingStatus', coalesce(v_booking_status, ''),
    'refundStatus', p_refund_status
  );
end;
$$;

create or replace function public.get_booking_payment_refund_attempt(p_refund_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;
  select * into v_attempt
  from public.booking_payment_attempts
  where refund_id = p_refund_id;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'bookingReference', v_attempt.booking_reference
  );
end;
$$;

drop function if exists public.create_customer_booking(jsonb, text, text);
revoke all on function public.prepare_customer_booking_payment(text, jsonb) from public;
revoke all on function public.finish_customer_booking_checkout(uuid, text, text) from public;
revoke all on function public.fail_customer_booking_checkout(uuid) from public;
revoke all on function public.complete_customer_booking_payment(uuid, text, text, integer, text, text) from public;
revoke all on function public.begin_booking_payment_refund(text) from public;
revoke all on function public.save_booking_payment_refund(uuid, text, text, text, text) from public;
revoke all on function public.get_booking_payment_refund_attempt(text) from public;

grant execute on function public.prepare_customer_booking_payment(text, jsonb) to authenticated;
grant execute on function public.finish_customer_booking_checkout(uuid, text, text) to service_role;
grant execute on function public.fail_customer_booking_checkout(uuid) to service_role;
grant execute on function public.complete_customer_booking_payment(uuid, text, text, integer, text, text) to service_role;
grant execute on function public.begin_booking_payment_refund(text) to service_role;
grant execute on function public.save_booking_payment_refund(uuid, text, text, text, text) to service_role;
grant execute on function public.get_booking_payment_refund_attempt(text) to service_role;
