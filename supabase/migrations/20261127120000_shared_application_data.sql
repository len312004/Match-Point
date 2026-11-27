create or replace function public.is_app_admin()
returns boolean
language sql
stable
as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role' = 'admin', false);
$$;

grant execute on function public.is_app_admin() to anon, authenticated;

create table if not exists public.courts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  published boolean not null default false,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.venue_settings (
  id text primary key default 'main' check (id = 'main'),
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.special_date_overrides (
  id text primary key,
  override_date date not null,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  owner_id uuid references auth.users(id) on delete set null,
  booking_date date not null,
  court_name text not null,
  start_at time not null,
  end_at time not null,
  status text not null default 'Pending' check (status in ('Pending', 'Confirmed', 'Cancelled')),
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_at > start_at)
);

create index if not exists bookings_court_date_idx
  on public.bookings (court_name, booking_date)
  where status <> 'Cancelled';

create index if not exists bookings_owner_created_idx
  on public.bookings (owner_id, created_at desc);

create table if not exists public.booking_admin_notes (
  reference text primary key references public.bookings(reference) on delete cascade,
  note text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.booking_holds (
  id text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  court_name text not null,
  booking_date date not null,
  start_at time not null,
  end_at time not null,
  expires_at timestamptz not null,
  check (end_at > start_at)
);

create index if not exists booking_holds_slot_idx
  on public.booking_holds (court_name, booking_date, expires_at);

create table if not exists public.open_play_sessions (
  id text primary key,
  session_date date not null,
  status text not null check (status in ('Active', 'Completed', 'Cancelled')),
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.open_play_players (
  id text primary key,
  session_id text not null references public.open_play_sessions(id) on delete cascade,
  owner_id uuid references auth.users(id) on delete set null,
  status text not null default 'Pending' check (status in ('Pending', 'Confirmed', 'Rejected')),
  data jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists open_play_players_session_idx
  on public.open_play_players (session_id, status);

create table if not exists public.open_play_holds (
  id text primary key,
  session_id text not null references public.open_play_sessions(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null
);

create table if not exists public.loyalty_memberships (
  id text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in ('PendingReview', 'Active', 'Rejected')),
  valid_until timestamptz,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists loyalty_memberships_owner_idx
  on public.loyalty_memberships (owner_id, created_at desc);

create table if not exists public.loyalty_program_settings (
  id text primary key default 'main' check (id = 'main'),
  data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.courts enable row level security;
alter table public.venue_settings enable row level security;
alter table public.special_date_overrides enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_admin_notes enable row level security;
alter table public.booking_holds enable row level security;
alter table public.open_play_sessions enable row level security;
alter table public.open_play_players enable row level security;
alter table public.open_play_holds enable row level security;
alter table public.loyalty_memberships enable row level security;
alter table public.loyalty_program_settings enable row level security;

create policy "Published courts are public"
on public.courts for select
to anon, authenticated
using (published or public.is_app_admin());

create policy "Admins manage courts"
on public.courts for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create policy "Venue settings are public"
on public.venue_settings for select
to anon, authenticated
using (true);

create policy "Admins manage venue settings"
on public.venue_settings for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create policy "Special date overrides are public"
on public.special_date_overrides for select
to anon, authenticated
using (true);

create policy "Admins manage special date overrides"
on public.special_date_overrides for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create policy "Customers and admins read bookings"
on public.bookings for select
to authenticated
using (owner_id = auth.uid() or public.is_app_admin());

create policy "Admins manage bookings"
on public.bookings for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create policy "Admins manage booking notes"
on public.booking_admin_notes for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create policy "Customers and admins read their booking holds"
on public.booking_holds for select
to authenticated
using (owner_id = auth.uid() or public.is_app_admin());

create policy "Active open plays are public"
on public.open_play_sessions for select
to anon, authenticated
using (status = 'Active' or public.is_app_admin());

create policy "Admins manage open play sessions"
on public.open_play_sessions for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create policy "Players and admins read open play registrations"
on public.open_play_players for select
to authenticated
using (owner_id = auth.uid() or public.is_app_admin());

create policy "Admins manage open play registrations"
on public.open_play_players for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create policy "Players and admins read their open play holds"
on public.open_play_holds for select
to authenticated
using (owner_id = auth.uid() or public.is_app_admin());

create policy "Admins manage open play holds"
on public.open_play_holds for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create policy "Customers and admins read loyalty memberships"
on public.loyalty_memberships for select
to authenticated
using (owner_id = auth.uid() or public.is_app_admin());

create policy "Customers submit pending memberships"
on public.loyalty_memberships for insert
to authenticated
with check (
  owner_id = auth.uid()
  and status = 'PendingReview'
  and valid_until is null
);

create policy "Admins manage loyalty memberships"
on public.loyalty_memberships for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create policy "Loyalty program settings are public"
on public.loyalty_program_settings for select
to anon, authenticated
using (true);

create policy "Admins manage loyalty program settings"
on public.loyalty_program_settings for all
to authenticated
using (public.is_app_admin())
with check (public.is_app_admin());

create or replace view public.booking_availability
with (security_invoker = false)
as
select id::text as id, booking_date, court_name, start_at, end_at, status, null::timestamptz as expires_at
from public.bookings
where status <> 'Cancelled'
union all
select id, booking_date, court_name, start_at, end_at, 'Held'::text as status, expires_at
from public.booking_holds
where expires_at > now();

grant select on public.booking_availability to anon, authenticated;

create or replace function public.create_booking_hold(
  p_id text,
  p_court_name text,
  p_booking_date date,
  p_start_at time,
  p_end_at time
)
returns timestamptz
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := auth.uid();
  v_expires_at timestamptz;
  v_hold_minutes integer;
  v_settings jsonb;
  v_court jsonb;
  v_day_name text;
  v_schedule jsonb;
  v_schedule_start time;
  v_schedule_end time;
begin
  if v_owner_id is null then
    raise exception 'Sign in before holding a court time.';
  end if;
  if p_id is null or length(p_id) > 100 or p_end_at <= p_start_at then
    raise exception 'The selected court time is invalid.';
  end if;
  select data into v_court from public.courts where name = p_court_name and published;
  if v_court is null then
    raise exception 'This court is not available for booking.';
  end if;

  if p_booking_date < current_date then
    raise exception 'The selected date is no longer available.';
  end if;
  v_day_name := case extract(dow from p_booking_date)::integer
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
  if p_start_at < v_schedule_start or p_end_at > v_schedule_end then
    raise exception 'The selected time is outside this court schedule.';
  end if;
  if exists (
    select 1 from public.special_date_overrides o
    where o.override_date = p_booking_date
      and (
        coalesce((o.data ->> 'closedAllDay')::boolean, false)
        or (
          (o.data ->> 'start') is not null
          and (o.data ->> 'end') is not null
          and tsrange(
            p_booking_date + (o.data ->> 'start')::time,
            p_booking_date + (o.data ->> 'end')::time,
            '[)'
          ) && tsrange(p_booking_date + p_start_at, p_booking_date + p_end_at, '[)')
        )
      )
  ) then
    raise exception 'The venue has closed the selected time.';
  end if;

  select data into v_settings from public.venue_settings where id = 'main';
  v_hold_minutes := greatest(1, coalesce(nullif(v_settings ->> 'reservationHold', '')::integer, 5));

  perform pg_advisory_xact_lock(hashtext(p_court_name), hashtext(p_booking_date::text));
  delete from public.booking_holds where expires_at <= now();

  if exists (
    select 1
    from public.bookings b
    where b.court_name = p_court_name
      and b.booking_date = p_booking_date
      and b.status <> 'Cancelled'
      and tsrange(
        b.booking_date + b.start_at,
        b.booking_date + b.end_at,
        '[)'
      ) && tsrange(
        p_booking_date + p_start_at,
        p_booking_date + p_end_at,
        '[)'
      )
  ) or exists (
    select 1
    from public.booking_holds h
    where h.court_name = p_court_name
      and h.booking_date = p_booking_date
      and h.expires_at > now()
      and h.id <> p_id
      and tsrange(
        h.booking_date + h.start_at,
        h.booking_date + h.end_at,
        '[)'
      ) && tsrange(
        p_booking_date + p_start_at,
        p_booking_date + p_end_at,
        '[)'
      )
  ) or exists (
    select 1
    from public.open_play_sessions s
    cross join lateral jsonb_array_elements_text(s.data -> 'slots') slot
    where s.status = 'Active'
      and s.session_date = p_booking_date
      and btrim(split_part(slot.value, ' · ', 1)) = p_court_name
      and tsrange(
        p_booking_date + p_start_at,
        p_booking_date + p_end_at,
        '[)'
      ) && tsrange(
        p_booking_date + make_interval(mins => public.open_play_time_minutes(split_part(split_part(slot.value, ' · ', 2), '–', 1))),
        p_booking_date + make_interval(mins => public.open_play_time_minutes(split_part(split_part(slot.value, ' · ', 2), '–', 2))),
        '[)'
      )
  ) then
    raise exception 'That court time has already been taken.';
  end if;

  v_expires_at := now() + make_interval(mins => v_hold_minutes);
  insert into public.booking_holds (id, owner_id, court_name, booking_date, start_at, end_at, expires_at)
  values (p_id, v_owner_id, p_court_name, p_booking_date, p_start_at, p_end_at, v_expires_at)
  on conflict (id) do update
    set owner_id = excluded.owner_id,
        court_name = excluded.court_name,
        booking_date = excluded.booking_date,
        start_at = excluded.start_at,
        end_at = excluded.end_at,
        expires_at = excluded.expires_at
    where public.booking_holds.owner_id = v_owner_id;

  if not found then
    raise exception 'This hold belongs to another customer.';
  end if;
  return v_expires_at;
end;
$$;

create or replace function public.release_booking_hold(p_id text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.booking_holds
  where id = p_id and owner_id = auth.uid();
$$;

create or replace function public.create_customer_booking(
  p_booking jsonb,
  p_hold_id text,
  p_proof_path text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := auth.uid();
  v_date date;
  v_court_name text;
  v_start time;
  v_end time;
  v_start_min integer;
  v_end_min integer;
  v_hour integer;
  v_day_name text;
  v_schedule jsonb;
  v_schedule_start time;
  v_schedule_end time;
  v_court jsonb;
  v_settings jsonb;
  v_customer_type text := 'Regular';
  v_rate numeric;
  v_subtotal numeric := 0;
  v_fee_plan text;
  v_fee_payer text;
  v_fee_amount numeric;
  v_fee_blocks integer;
  v_duration integer;
  v_reference text;
  v_record jsonb;
begin
  if v_owner_id is null then
    raise exception 'Sign in before creating a booking.';
  end if;
  v_date := (p_booking ->> 'bookingDate')::date;
  v_court_name := btrim(p_booking ->> 'court');
  v_start := (p_booking ->> 'startTime')::time;
  v_end := (p_booking ->> 'endTime')::time;
  v_reference := btrim(p_booking ->> 'reference');

  if v_date < current_date or v_court_name = '' or v_reference = ''
     or v_end <= v_start or extract(minute from v_start) <> 0 or extract(minute from v_end) <> 0 then
    raise exception 'The booking details are invalid.';
  end if;
  if p_proof_path is null or p_proof_path not like v_owner_id::text || '/bookings/%' then
    raise exception 'Upload a valid payment proof before submitting the booking.';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_court_name), hashtext(v_date::text));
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

  if not exists (
    select 1 from public.booking_holds h
    where h.id = p_hold_id
      and h.owner_id = v_owner_id
      and h.court_name = v_court_name
      and h.booking_date = v_date
      and h.start_at = v_start
      and h.end_at = v_end
      and h.expires_at > now()
  ) then
    raise exception 'Your court-time hold expired. Select the time again.';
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
    if v_customer_type = 'Member' then
      v_rate := case when v_hour >= 6 and v_hour < 17
        then coalesce((v_court ->> 'memberDayRate')::numeric, 300)
        else coalesce((v_court ->> 'memberNightRate')::numeric, 300)
      end;
    else
      v_rate := case when v_hour >= 6 and v_hour < 17
        then coalesce((v_court ->> 'regularDayRate')::numeric, 350)
        else coalesce((v_court ->> 'regularNightRate')::numeric, 350)
      end;
    end if;
    v_subtotal := v_subtotal + v_rate;
  end loop;

  v_fee_plan := case when v_settings ->> 'feePlan' = 'perBooking' then 'perBooking' else 'per3Hours' end;
  v_fee_payer := case when v_settings ->> 'feePayer' = 'venue' then 'venue' else 'player' end;
  v_fee_blocks := floor(v_duration / 3.0)::integer;
  v_fee_amount := case when v_fee_plan = 'perBooking' then 18 else v_fee_blocks * 5 end;
  v_record := p_booking
    || jsonb_build_object(
      'userId', v_owner_id,
      'customerType', v_customer_type,
      'status', 'Pending',
      'amount', v_subtotal::text,
      'feeAmount', v_fee_amount,
      'feePayer', v_fee_payer,
      'feePlan', v_fee_plan,
      'feeBlocks', v_fee_blocks,
      'proofImage', p_proof_path
    );

  insert into public.bookings (
    reference, owner_id, booking_date, court_name, start_at, end_at, status, data
  )
  values (
    v_reference, v_owner_id, v_date, v_court_name, v_start, v_end, 'Pending', v_record
  );
  delete from public.booking_holds where id = p_hold_id and owner_id = v_owner_id;
  return v_record;
end;
$$;

revoke all on function public.create_booking_hold(text, text, date, time, time) from public;
revoke all on function public.release_booking_hold(text) from public;
revoke all on function public.create_customer_booking(jsonb, text, text) from public;
grant execute on function public.create_booking_hold(text, text, date, time, time) to authenticated;
grant execute on function public.release_booking_hold(text) to authenticated;
grant execute on function public.create_customer_booking(jsonb, text, text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('match-point-payment-proofs', 'match-point-payment-proofs', false, 2097152, array['image/jpeg', 'image/png', 'image/webp']),
  ('match-point-public-assets', 'match-point-public-assets', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create policy "Customers and admins read payment proofs"
on storage.objects for select
to authenticated
using (
  bucket_id = 'match-point-payment-proofs'
  and (
    (storage.foldername(name))[1] = auth.uid()::text
    or public.is_app_admin()
  )
);

create policy "Customers upload their own payment proofs"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'match-point-payment-proofs'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy "Admins manage public venue assets"
on storage.objects for all
to authenticated
using (bucket_id = 'match-point-public-assets' and public.is_app_admin())
with check (bucket_id = 'match-point-public-assets' and public.is_app_admin());

create or replace view public.open_play_public_players
with (security_invoker = false)
as
select
  p.session_id,
  p.id,
  coalesce(nullif(split_part(btrim(p.data ->> 'name'), ' ', 1), ''), 'Player') as name,
  p.status
from public.open_play_players p
join public.open_play_sessions s on s.id = p.session_id
where s.status = 'Active'
  and p.status <> 'Rejected';

grant select on public.open_play_public_players to anon, authenticated;

create or replace function public.create_open_play_hold(p_id text, p_session_id text)
returns timestamptz
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := auth.uid();
  v_session public.open_play_sessions%rowtype;
  v_settings jsonb;
  v_hold_minutes integer;
  v_expires_at timestamptz;
  v_max_players integer;
  v_occupied integer;
begin
  if v_owner_id is null then
    raise exception 'Sign in before holding an open play place.';
  end if;
  if p_id is null or length(p_id) > 100 or p_session_id is null then
    raise exception 'The selected open play is invalid.';
  end if;

  select * into v_session
  from public.open_play_sessions
  where id = p_session_id
  for update;
  if not found or v_session.status <> 'Active' or v_session.session_date < current_date then
    raise exception 'This open play is no longer accepting players.';
  end if;
  v_max_players := greatest(1, coalesce(nullif(v_session.data ->> 'maxPlayers', '')::integer, 1));
  perform pg_advisory_xact_lock(hashtext(p_session_id));
  delete from public.open_play_holds where expires_at <= now();

  if exists (
    select 1 from public.open_play_players
    where session_id = p_session_id and owner_id = v_owner_id and status <> 'Rejected'
  ) then
    raise exception 'You already have a registration for this open play.';
  end if;

  select count(*) into v_occupied
  from public.open_play_players
  where session_id = p_session_id and status <> 'Rejected';
  v_occupied := v_occupied + (
    select count(*) from public.open_play_holds
    where session_id = p_session_id and expires_at > now() and id <> p_id
  );
  if v_occupied >= v_max_players then
    raise exception 'This open play is full.';
  end if;

  select data into v_settings from public.venue_settings where id = 'main';
  v_hold_minutes := greatest(1, coalesce(nullif(v_settings ->> 'reservationHold', '')::integer, 5));
  v_expires_at := now() + make_interval(mins => v_hold_minutes);
  insert into public.open_play_holds (id, session_id, owner_id, expires_at)
  values (p_id, p_session_id, v_owner_id, v_expires_at)
  on conflict (id) do update
    set session_id = excluded.session_id,
        owner_id = excluded.owner_id,
        expires_at = excluded.expires_at
    where public.open_play_holds.owner_id = v_owner_id;
  if not found then
    raise exception 'This place hold belongs to another customer.';
  end if;
  return v_expires_at;
end;
$$;

create or replace function public.release_open_play_hold(p_id text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.open_play_holds
  where id = p_id and owner_id = auth.uid();
$$;

create or replace function public.submit_open_play_registration(
  p_player jsonb,
  p_hold_id text,
  p_proof_path text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := auth.uid();
  v_hold public.open_play_holds%rowtype;
  v_session public.open_play_sessions%rowtype;
  v_player jsonb;
  v_player_id text;
  v_name text;
  v_email text;
  v_phone text;
  v_reference text;
  v_joined integer;
  v_session_price numeric;
  v_settings jsonb;
begin
  if v_owner_id is null then
    raise exception 'Sign in before registering for an open play.';
  end if;
  if p_proof_path is null or p_proof_path not like v_owner_id::text || '/open-plays/%' then
    raise exception 'Upload a valid payment proof before submitting your registration.';
  end if;
  v_name := coalesce(btrim(p_player ->> 'name'), '');
  v_email := lower(coalesce(btrim(p_player ->> 'email'), ''));
  v_phone := coalesce(btrim(p_player ->> 'phone'), '');
  v_reference := coalesce(btrim(p_player ->> 'paymentReference'), '');
  if v_name = '' or length(v_name) > 120 or v_email = '' or length(v_email) > 254
     or v_phone = '' or length(v_phone) > 40 or v_reference = '' or length(v_reference) > 80 then
    raise exception 'Enter valid player and payment details.';
  end if;

  select * into v_hold
  from public.open_play_holds
  where id = p_hold_id and owner_id = v_owner_id and expires_at > now()
  for update;
  if not found then
    raise exception 'Your place hold expired. Select the open play again.';
  end if;
  select * into v_session
  from public.open_play_sessions
  where id = v_hold.session_id
  for update;
  if not found or v_session.status <> 'Active' or v_session.session_date < current_date then
    raise exception 'This open play is no longer available.';
  end if;
  v_session_price := (v_session.data ->> 'pricePerHead')::numeric;
  if v_session_price is null or v_session_price < 0 then
    raise exception 'The open play price is invalid.';
  end if;
  select data into v_settings from public.venue_settings where id = 'main';
  if coalesce(jsonb_typeof(v_settings -> 'paymentMethods'), 'null') <> 'array' then
    raise exception 'The venue has not configured a payment method.';
  end if;
  if not exists (
    select 1
    from jsonb_array_elements(v_settings -> 'paymentMethods') method
    where method ->> 'label' = p_player ->> 'paymentMethod'
      and btrim(coalesce(method ->> 'label', '')) <> ''
  ) then
    raise exception 'The selected payment method is not configured by the venue.';
  end if;
  if exists (
    select 1 from public.open_play_players
    where session_id = v_session.id and owner_id = v_owner_id and status <> 'Rejected'
  ) then
    raise exception 'You already have a registration for this open play.';
  end if;
  if (
    select count(*) from public.open_play_players
    where session_id = v_session.id and status <> 'Rejected'
  ) + (
    select count(*) from public.open_play_holds
    where session_id = v_session.id and expires_at > now()
  ) > greatest(1, coalesce(nullif(v_session.data ->> 'maxPlayers', '')::integer, 1)) then
    raise exception 'The open play reached capacity while your registration was being submitted.';
  end if;

  v_player_id := 'PLAYER-' || gen_random_uuid()::text;
  v_player := (p_player - 'paymentProof')
    || jsonb_build_object(
      'id', v_player_id,
      'ownerId', v_owner_id,
      'name', v_name,
      'email', v_email,
      'phone', v_phone,
      'paymentReference', v_reference,
      'expectedPaymentAmount', v_session_price + 5,
      'joinedAt', now(),
      'status', 'Pending',
      'paymentProof', p_proof_path
    );
  insert into public.open_play_players (id, session_id, owner_id, status, data)
  values (v_player_id, v_session.id, v_owner_id, 'Pending', v_player);

  select count(*) into v_joined
  from public.open_play_players
  where session_id = v_session.id and status <> 'Rejected';
  update public.open_play_sessions
  set data = jsonb_set(data - 'players', '{joined}', to_jsonb(v_joined), true),
      updated_at = now()
  where id = v_session.id;
  delete from public.open_play_holds where id = p_hold_id and owner_id = v_owner_id;
  return v_player;
end;
$$;

revoke all on function public.create_open_play_hold(text, text) from public;
revoke all on function public.release_open_play_hold(text) from public;
revoke all on function public.submit_open_play_registration(jsonb, text, text) from public;
grant execute on function public.create_open_play_hold(text, text) to authenticated;
grant execute on function public.release_open_play_hold(text) to authenticated;
grant execute on function public.submit_open_play_registration(jsonb, text, text) to authenticated;

create or replace function public.open_play_time_minutes(p_value text)
returns integer
language plpgsql
immutable
as $$
declare
  v_parts text[];
  v_hour integer;
begin
  v_parts := regexp_match(upper(btrim(p_value)), '^([0-9]{1,2})(AM|PM|MN)$');
  if v_parts is null then
    raise exception 'An open play time slot is invalid.';
  end if;
  v_hour := v_parts[1]::integer;
  if v_hour < 1 or v_hour > 12 then
    raise exception 'An open play time slot is invalid.';
  end if;
  if v_parts[2] = 'MN' then return 1440; end if;
  if v_parts[2] = 'AM' then return (v_hour % 12) * 60; end if;
  return (v_hour % 12 + 12) * 60;
end;
$$;

create or replace function public.save_admin_open_play_session(p_session jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id text := coalesce(btrim(p_session ->> 'id'), '');
  v_date date := (p_session ->> 'date')::date;
  v_status text := p_session ->> 'status';
  v_max_players integer := (p_session ->> 'maxPlayers')::integer;
  v_price numeric := (p_session ->> 'pricePerHead')::numeric;
  v_slots jsonb := p_session -> 'slots';
  v_slot text;
  v_court_name text;
  v_time_range text;
  v_start_text text;
  v_end_text text;
  v_start_min integer;
  v_end_min integer;
  v_start_ts timestamp;
  v_end_ts timestamp;
  v_court jsonb;
  v_day_name text;
  v_schedule jsonb;
  v_schedule_start time;
  v_schedule_end time;
  v_settings jsonb;
  v_active_players integer;
  v_existing_session record;
  v_existing_slot text;
  v_existing_time_range text;
  v_existing_start_min integer;
  v_existing_end_min integer;
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  if jsonb_typeof(p_session) <> 'object'
     or v_id = '' or length(v_id) > 100 or v_date is null or v_date < current_date
     or v_status is null or v_status not in ('Active', 'Completed', 'Cancelled')
     or v_max_players is null or v_max_players < 1 or v_max_players > 100
     or v_price is null or v_price < 0 or coalesce(jsonb_typeof(v_slots), 'null') <> 'array'
     or coalesce(jsonb_array_length(case when jsonb_typeof(v_slots) = 'array' then v_slots else '[]'::jsonb end), 0) = 0 then
    raise exception 'The open play details are invalid.';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_id));
  perform 1 from public.open_play_sessions where id = v_id for update;
  select count(*) into v_active_players
  from public.open_play_players
  where session_id = v_id and status <> 'Rejected';
  if v_max_players < v_active_players + (
    select count(*) from public.open_play_holds
    where session_id = v_id and expires_at > now()
  ) then
    raise exception 'Maximum players cannot be lower than the current registrations.';
  end if;

  v_day_name := case extract(dow from v_date)::integer
    when 0 then 'Sunday' when 1 then 'Monday' when 2 then 'Tuesday'
    when 3 then 'Wednesday' when 4 then 'Thursday' when 5 then 'Friday'
    else 'Saturday'
  end;
  select data into v_settings from public.venue_settings where id = 'main';

  for v_slot in select jsonb_array_elements_text(v_slots)
  loop
    v_court_name := btrim(split_part(v_slot, ' · ', 1));
    v_time_range := split_part(v_slot, ' · ', 2);
    v_start_text := split_part(v_time_range, '–', 1);
    v_end_text := split_part(v_time_range, '–', 2);
    v_start_min := public.open_play_time_minutes(v_start_text);
    v_end_min := public.open_play_time_minutes(v_end_text);
    if v_court_name = '' or v_start_min < 0 or v_end_min <= v_start_min or v_end_min > 1440 then
      raise exception 'An open play time slot is invalid.';
    end if;
    perform pg_advisory_xact_lock(hashtext(v_court_name), hashtext(v_date::text));
    select data into v_court from public.courts where name = v_court_name and published;
    if v_court is null then
      raise exception 'Open plays must use a published court.';
    end if;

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
    v_start_ts := v_date + make_interval(mins => v_start_min);
    v_end_ts := v_date + make_interval(mins => v_end_min);
    if v_start_ts < v_date + v_schedule_start or v_end_ts > v_date + v_schedule_end then
      raise exception 'An open play slot is outside the court schedule.';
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
              && tsrange(v_start_ts, v_end_ts, '[)')
          )
        )
    ) then
      raise exception 'An open play slot conflicts with a venue closure.';
    end if;
    if v_status = 'Active' and exists (
      select 1 from public.bookings b
      where b.court_name = v_court_name and b.booking_date = v_date and b.status <> 'Cancelled'
        and tsrange(v_date + b.start_at, v_date + b.end_at, '[)')
          && tsrange(v_start_ts, v_end_ts, '[)')
      union all
      select 1 from public.booking_holds h
      where h.court_name = v_court_name and h.booking_date = v_date and h.expires_at > now()
        and tsrange(v_date + h.start_at, v_date + h.end_at, '[)')
          && tsrange(v_start_ts, v_end_ts, '[)')
    ) then
      raise exception 'An open play slot conflicts with a court booking.';
    end if;
    if v_status = 'Active' then
      for v_existing_session in
        select id, data -> 'slots' as slots
        from public.open_play_sessions
        where status = 'Active' and session_date = v_date and id <> v_id
      loop
        for v_existing_slot in select jsonb_array_elements_text(v_existing_session.slots)
        loop
          if btrim(split_part(v_existing_slot, ' · ', 1)) = v_court_name then
            v_existing_time_range := split_part(v_existing_slot, ' · ', 2);
            v_existing_start_min := public.open_play_time_minutes(split_part(v_existing_time_range, '–', 1));
            v_existing_end_min := public.open_play_time_minutes(split_part(v_existing_time_range, '–', 2));
            if v_start_min < v_existing_end_min and v_existing_start_min < v_end_min then
              raise exception 'An open play slot conflicts with another active session.';
            end if;
          end if;
        end loop;
      end loop;
    end if;
  end loop;

  insert into public.open_play_sessions (id, session_date, status, data)
  values (
    v_id,
    v_date,
    v_status,
    p_session - 'players'
  )
  on conflict (id) do update
    set session_date = excluded.session_date,
        status = excluded.status,
        data = excluded.data,
        updated_at = now();
end;
$$;

revoke all on function public.open_play_time_minutes(text) from public;
revoke all on function public.save_admin_open_play_session(jsonb) from public;
grant execute on function public.open_play_time_minutes(text) to anon, authenticated;
grant execute on function public.save_admin_open_play_session(jsonb) to authenticated;

create or replace view public.booking_availability
with (security_invoker = false)
as
select id::text as id, booking_date, court_name, start_at, end_at, status, null::timestamptz as expires_at
from public.bookings
where status <> 'Cancelled'
union all
select id, booking_date, court_name, start_at, end_at, 'Held'::text as status, expires_at
from public.booking_holds
where expires_at > now()
union all
select
  'open-play:' || s.id || ':' || md5(slot.value),
  s.session_date,
  btrim(split_part(slot.value, ' · ', 1)),
  (time '00:00' + make_interval(mins => public.open_play_time_minutes(split_part(split_part(slot.value, ' · ', 2), '–', 1))))::time,
  case
    when public.open_play_time_minutes(split_part(split_part(slot.value, ' · ', 2), '–', 2)) = 1440 then time '24:00'
    else (time '00:00' + make_interval(mins => public.open_play_time_minutes(split_part(split_part(slot.value, ' · ', 2), '–', 2))))::time
  end,
  'Confirmed'::text,
  null::timestamptz
from public.open_play_sessions s
cross join lateral jsonb_array_elements_text(s.data -> 'slots') slot
where s.status = 'Active';

grant select on public.booking_availability to anon, authenticated;

drop policy if exists "Customers submit pending memberships" on public.loyalty_memberships;

create or replace function public.submit_customer_loyalty_membership(
  p_membership jsonb,
  p_proof_path text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := auth.uid();
  v_settings jsonb;
  v_membership_id text;
  v_name text;
  v_phone text;
  v_email text;
  v_reference text;
  v_fee numeric;
  v_months integer;
  v_today date := current_date;
  v_record jsonb;
  v_venue_settings jsonb;
begin
  if v_owner_id is null then
    raise exception 'Sign in before applying for membership.';
  end if;
  if p_proof_path is null or p_proof_path not like v_owner_id::text || '/loyalty/%' then
    raise exception 'Upload a valid membership payment proof before submitting.';
  end if;
  select data into v_settings from public.loyalty_program_settings where id = 'main';
  if v_settings is null then
    raise exception 'The venue has not configured the membership offer yet.';
  end if;
  if nullif(v_settings ->> 'membershipFee', '') is null
     or nullif(v_settings ->> 'membershipMonths', '') is null
     or nullif(v_settings ->> 'promoStartDate', '') is null
     or nullif(v_settings ->> 'promoEndDate', '') is null then
    raise exception 'The membership offer settings are incomplete.';
  end if;
  v_fee := (v_settings ->> 'membershipFee')::numeric;
  v_months := (v_settings ->> 'membershipMonths')::integer;
  if v_fee is null or v_months is null or v_fee <= 0 or v_months < 1 or v_months > 36
     or v_today < (v_settings ->> 'promoStartDate')::date
     or v_today > (v_settings ->> 'promoEndDate')::date then
    raise exception 'The membership offer is not currently accepting applications.';
  end if;
  select data into v_venue_settings from public.venue_settings where id = 'main';
  if coalesce(jsonb_typeof(v_venue_settings -> 'paymentMethods'), 'null') <> 'array' then
    raise exception 'The venue has not configured a payment method.';
  end if;
  if not exists (
    select 1
    from jsonb_array_elements(v_venue_settings -> 'paymentMethods') method
    where method ->> 'label' = p_membership ->> 'paymentMethod'
      and btrim(coalesce(method ->> 'label', '')) <> ''
  ) then
    raise exception 'The selected payment method is not configured by the venue.';
  end if;
  perform pg_advisory_xact_lock(hashtext(v_owner_id::text));

  v_membership_id := coalesce(btrim(p_membership ->> 'id'), '');
  v_name := coalesce(btrim(p_membership ->> 'name'), '');
  v_phone := coalesce(btrim(p_membership ->> 'phone'), '');
  v_email := lower(coalesce(btrim(p_membership ->> 'email'), ''));
  v_reference := coalesce(btrim(p_membership ->> 'paymentReference'), '');
  if v_membership_id = '' or length(v_membership_id) > 100 or v_name = '' or length(v_name) > 120
     or v_phone = '' or length(v_phone) > 40 or length(v_email) > 254
     or v_reference = '' or length(v_reference) > 80 then
    raise exception 'Enter valid membership and payment details.';
  end if;
  if exists (
    select 1 from public.loyalty_memberships
    where owner_id = v_owner_id and status in ('PendingReview', 'Active')
  ) then
    raise exception 'You already have an active or pending membership.';
  end if;

  v_record := (p_membership - 'proofImage')
    || jsonb_build_object(
      'id', v_membership_id,
      'userId', v_owner_id,
      'name', v_name,
      'phone', v_phone,
      'email', v_email,
      'startedAt', '',
      'validUntil', '',
      'membershipStatus', 'PendingReview',
      'expectedPaymentAmount', v_fee,
      'membershipDurationMonths', v_months,
      'paymentProof', p_proof_path,
      'paymentSubmittedAt', now()
    );
  insert into public.loyalty_memberships (id, owner_id, status, valid_until, data)
  values (v_membership_id, v_owner_id, 'PendingReview', null, v_record);
  return v_record;
end;
$$;

revoke all on function public.submit_customer_loyalty_membership(jsonb, text) from public;
grant execute on function public.submit_customer_loyalty_membership(jsonb, text) to authenticated;

create or replace function public.admin_reschedule_booking(
  p_reference text,
  p_booking_date date,
  p_start_at time,
  p_end_at time,
  p_changes jsonb
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_booking public.bookings%rowtype;
  v_court jsonb;
  v_settings jsonb;
  v_day_name text;
  v_schedule jsonb;
  v_schedule_start time;
  v_schedule_end time;
  v_start_ts timestamp;
  v_end_ts timestamp;
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  if p_reference is null or p_booking_date < current_date or p_end_at <= p_start_at
     or extract(minute from p_start_at) <> 0 or extract(minute from p_end_at) <> 0
     or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'The new booking schedule is invalid.';
  end if;

  select * into v_booking
  from public.bookings
  where reference = p_reference
  for update;
  if not found then
    raise exception 'The selected booking no longer exists.';
  end if;
  perform pg_advisory_xact_lock(hashtext(v_booking.court_name), hashtext(p_booking_date::text));
  select data into v_court from public.courts where name = v_booking.court_name and published;
  if v_court is null then
    raise exception 'The selected court is not available.';
  end if;

  v_day_name := case extract(dow from p_booking_date)::integer
    when 0 then 'Sunday' when 1 then 'Monday' when 2 then 'Tuesday'
    when 3 then 'Wednesday' when 4 then 'Thursday' when 5 then 'Friday'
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
  if p_start_at < v_schedule_start or p_end_at > v_schedule_end then
    raise exception 'The new time is outside this court schedule.';
  end if;
  if exists (
    select 1 from public.special_date_overrides o
    where o.override_date = p_booking_date
      and (
        coalesce((o.data ->> 'closedAllDay')::boolean, false)
        or (
          (o.data ->> 'start') is not null
          and (o.data ->> 'end') is not null
          and tsrange(p_booking_date + (o.data ->> 'start')::time, p_booking_date + (o.data ->> 'end')::time, '[)')
            && tsrange(p_booking_date + p_start_at, p_booking_date + p_end_at, '[)')
        )
      )
  ) then
    raise exception 'The venue is closed during the selected time.';
  end if;
  v_start_ts := p_booking_date + p_start_at;
  v_end_ts := p_booking_date + p_end_at;
  if v_booking.status <> 'Cancelled' and (
    exists (
      select 1 from public.bookings b
      where b.reference <> p_reference
        and b.court_name = v_booking.court_name
        and b.booking_date = p_booking_date
        and b.status <> 'Cancelled'
        and tsrange(p_booking_date + b.start_at, p_booking_date + b.end_at, '[)')
          && tsrange(v_start_ts, v_end_ts, '[)')
    )
    or exists (
      select 1 from public.booking_holds h
      where h.court_name = v_booking.court_name
        and h.booking_date = p_booking_date
        and h.expires_at > now()
        and tsrange(p_booking_date + h.start_at, p_booking_date + h.end_at, '[)')
          && tsrange(v_start_ts, v_end_ts, '[)')
    )
    or exists (
      select 1
      from public.open_play_sessions s
      cross join lateral jsonb_array_elements_text(s.data -> 'slots') slot
      where s.status = 'Active'
        and s.session_date = p_booking_date
        and btrim(split_part(slot.value, ' · ', 1)) = v_booking.court_name
        and tsrange(v_start_ts, v_end_ts, '[)') && tsrange(
          p_booking_date + make_interval(mins => public.open_play_time_minutes(split_part(split_part(slot.value, ' · ', 2), '–', 1))),
          p_booking_date + make_interval(mins => public.open_play_time_minutes(split_part(split_part(slot.value, ' · ', 2), '–', 2))),
          '[)'
        )
    )
  ) then
    raise exception 'The selected court time is already reserved.';
  end if;

  update public.bookings
  set booking_date = p_booking_date,
      start_at = p_start_at,
      end_at = p_end_at,
      data = v_booking.data || jsonb_build_object(
        'date', p_changes ->> 'date',
        'time', p_changes ->> 'time',
        'duration', p_changes ->> 'duration',
        'amount', p_changes ->> 'amount',
        'bookingDate', p_booking_date::text,
        'startTime', p_start_at::text,
        'endTime', p_end_at::text
      ),
      updated_at = now()
  where reference = p_reference;
end;
$$;

revoke all on function public.admin_reschedule_booking(text, date, time, time, jsonb) from public;
grant execute on function public.admin_reschedule_booking(text, date, time, time, jsonb) to authenticated;
