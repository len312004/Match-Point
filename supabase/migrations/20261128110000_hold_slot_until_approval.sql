-- First come, first served: a booking request keeps its court time held for
-- 24 hours while it waits for admin approval.

-- 1) Sending a request now EXTENDS the hold instead of deleting it.
create or replace function public.defer_customer_booking_for_approval(p_attempt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
  v_expires_at timestamptz := now() + interval '24 hours';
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

  update public.booking_holds
  set expires_at = v_expires_at
  where id = v_attempt.hold_id and owner_id = v_attempt.owner_id;

  update public.booking_payment_attempts
  set status = 'awaiting_approval',
      booking_reference = reference,
      expires_at = v_expires_at,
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

-- 2) Closing checkout must not release a hold that belongs to a live request.
create or replace function public.release_booking_hold(p_id text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.booking_holds
  where id = p_id
    and owner_id = auth.uid()
    and not exists (
      select 1 from public.booking_payment_attempts a
      where a.hold_id = p_id
        and a.status in ('awaiting_approval', 'approved_to_pay', 'payment_submitted')
    );
$$;

-- 3) Approval: ignore the request's own hold, and refuse to approve a request
--    while an EARLIER request for an overlapping time is still waiting.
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
  -- This request's own waiting hold must not block its own approval.
  delete from public.booking_holds
  where id = v_attempt.hold_id and owner_id = v_attempt.owner_id;

  -- First come, first served: an earlier waiting request wins.
  if exists (
    select 1 from public.booking_payment_attempts o
    where o.id <> v_attempt.id
      and o.status = 'awaiting_approval'
      and o.created_at < v_attempt.created_at
      and o.updated_at > now() - interval '24 hours'
      and o.booking_data ->> 'court' = v_court_name
      and (o.booking_data ->> 'bookingDate')::date = v_date
      and tsrange(
        v_date + (o.booking_data ->> 'startTime')::time,
        v_date + (o.booking_data ->> 'endTime')::time,
        '[)'
      ) && tsrange(v_date + v_start, v_date + v_end, '[)')
  ) then
    raise exception 'An earlier request for this time is still waiting. Approve or reject that one first.';
  end if;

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