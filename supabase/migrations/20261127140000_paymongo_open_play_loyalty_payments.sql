create table if not exists public.customer_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  product_type text not null check (product_type in ('open_play', 'loyalty_membership')),
  reference text not null unique,
  hold_id text,
  expected_amount_cents integer not null check (expected_amount_cents > 0),
  details jsonb not null,
  status text not null default 'creating' check (
    status in (
      'creating', 'pending', 'paid', 'checkout_failed', 'late_payment',
      'amount_mismatch', 'refunded'
    )
  ),
  checkout_session_id text unique,
  checkout_url text,
  payment_id text unique,
  payment_method text,
  paid_amount_cents integer,
  target_reference text,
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

create unique index if not exists customer_payment_attempts_open_play_hold_idx
  on public.customer_payment_attempts (hold_id)
  where product_type = 'open_play'
    and hold_id is not null
    and status in ('creating', 'pending', 'paid', 'late_payment', 'amount_mismatch');

create unique index if not exists customer_payment_attempts_loyalty_owner_idx
  on public.customer_payment_attempts (owner_id)
  where product_type = 'loyalty_membership'
    and status in ('creating', 'pending', 'paid', 'late_payment', 'amount_mismatch');

create index if not exists customer_payment_attempts_owner_created_idx
  on public.customer_payment_attempts (owner_id, created_at desc);

alter table public.customer_payment_attempts enable row level security;
drop policy if exists "Customers and admins read product payment attempts"
  on public.customer_payment_attempts;
create policy "Customers and admins read product payment attempts"
  on public.customer_payment_attempts for select
  using (owner_id = auth.uid() or auth.jwt() -> 'app_metadata' ->> 'role' = 'admin');
revoke insert, update, delete on public.customer_payment_attempts from anon, authenticated;
grant select on public.customer_payment_attempts to authenticated;
grant all on public.customer_payment_attempts to service_role;

create or replace function public.prepare_customer_product_payment(
  p_product_type text,
  p_hold_id text,
  p_details jsonb,
  p_client_expected_amount_cents integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := auth.uid();
  v_attempt public.customer_payment_attempts%rowtype;
  v_hold public.open_play_holds%rowtype;
  v_session public.open_play_sessions%rowtype;
  v_loyalty_settings jsonb;
  v_name text;
  v_email text;
  v_phone text;
  v_notes text;
  v_price numeric;
  v_months integer;
  v_expected_amount_cents integer;
  v_details jsonb;
  v_reference text;
  v_joined integer;
  v_held integer;
begin
  if v_owner_id is null then
    raise exception 'Sign in before starting a payment.';
  end if;
  if p_product_type is null
     or p_product_type not in ('open_play', 'loyalty_membership')
     or p_client_expected_amount_cents is null
     or p_client_expected_amount_cents < 1
     or p_details is null
     or jsonb_typeof(p_details) <> 'object' then
    raise exception 'The payment details are invalid.';
  end if;

  v_name := btrim(coalesce(p_details ->> 'name', ''));
  v_email := lower(btrim(coalesce(p_details ->> 'email', '')));
  v_phone := btrim(coalesce(p_details ->> 'phone', ''));
  v_notes := btrim(coalesce(p_details ->> 'notes', ''));
  if v_name = '' or length(v_name) > 120 or v_email = '' or length(v_email) > 254
     or v_phone = '' or length(v_phone) > 40 or length(v_notes) > 1000 then
    raise exception 'Enter valid customer details.';
  end if;

  if p_product_type = 'open_play' then
    if p_hold_id is null or length(p_hold_id) > 100 then
      raise exception 'The open play hold is invalid.';
    end if;
    select * into v_hold
    from public.open_play_holds
    where id = p_hold_id and owner_id = v_owner_id;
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
    select * into v_hold
    from public.open_play_holds
    where id = p_hold_id
      and owner_id = v_owner_id
      and session_id = v_session.id
      and expires_at > now()
    for update;
    if not found then
      raise exception 'Your place hold expired. Select the open play again.';
    end if;
    v_price := (v_session.data ->> 'pricePerHead')::numeric;
    if v_price is null or v_price < 0 then
      raise exception 'The open play price is invalid.';
    end if;
    v_expected_amount_cents := round((v_price + 5) * 100)::integer;
    v_details := jsonb_build_object(
      'name', v_name,
      'email', v_email,
      'phone', v_phone,
      'notes', v_notes,
      'sessionId', v_session.id,
      'sessionDate', v_session.session_date,
      'sessionSnapshot', v_session.data - 'joined' - 'players',
      'expectedPaymentAmount', v_price + 5
    );

    select count(*) into v_joined
    from public.open_play_players
    where session_id = v_session.id and status <> 'Rejected';
    select count(*) into v_held
    from public.open_play_holds
    where session_id = v_session.id and expires_at > now();
    if v_joined + v_held > greatest(1, coalesce(nullif(v_session.data ->> 'maxPlayers', '')::integer, 1)) then
      raise exception 'The open play reached capacity while your place was being held.';
    end if;
    if exists (
      select 1 from public.open_play_players
      where session_id = v_session.id and owner_id = v_owner_id and status <> 'Rejected'
    ) then
      raise exception 'You already have a registration for this open play.';
    end if;
    select * into v_attempt
    from public.customer_payment_attempts
    where product_type = 'open_play'
      and hold_id = p_hold_id
      and status in ('creating', 'pending')
    for update;
  else
    if p_hold_id is not null then
      raise exception 'The membership payment details are invalid.';
    end if;
    perform pg_advisory_xact_lock(hashtext(v_owner_id::text));
    select data into v_loyalty_settings
    from public.loyalty_program_settings
    where id = 'main';
    if v_loyalty_settings is null
       or nullif(v_loyalty_settings ->> 'membershipFee', '') is null
       or nullif(v_loyalty_settings ->> 'membershipMonths', '') is null
       or nullif(v_loyalty_settings ->> 'promoStartDate', '') is null
       or nullif(v_loyalty_settings ->> 'promoEndDate', '') is null then
      raise exception 'The venue has not configured the membership offer.';
    end if;
    v_price := (v_loyalty_settings ->> 'membershipFee')::numeric;
    v_months := (v_loyalty_settings ->> 'membershipMonths')::integer;
    if v_price is null or v_price <= 0 or v_months < 1 or v_months > 36
       or current_date < (v_loyalty_settings ->> 'promoStartDate')::date
       or current_date > (v_loyalty_settings ->> 'promoEndDate')::date then
      raise exception 'The membership offer is not currently accepting applications.';
    end if;
    if exists (
      select 1 from public.loyalty_memberships
      where owner_id = v_owner_id
        and (status = 'PendingReview' or (status = 'Active' and valid_until >= now()))
    ) then
      raise exception 'You already have an active or pending membership.';
    end if;
    v_expected_amount_cents := round(v_price * 100)::integer;
    v_details := jsonb_build_object(
      'name', v_name,
      'email', v_email,
      'phone', v_phone,
      'expectedPaymentAmount', v_price,
      'membershipDurationMonths', v_months
    );
    select * into v_attempt
    from public.customer_payment_attempts
    where owner_id = v_owner_id
      and product_type = 'loyalty_membership'
      and status in ('creating', 'pending')
    for update;
  end if;

  if p_client_expected_amount_cents <> v_expected_amount_cents then
    raise exception 'The price changed. Review the current exact amount before paying.';
  end if;
  if found then
    if v_attempt.expected_amount_cents <> v_expected_amount_cents then
      raise exception 'The price changed. Close this checkout and try again.';
    end if;
    if v_attempt.checkout_url is null then
      raise exception 'A payment checkout is already being prepared. Please try again shortly.';
    end if;
    return jsonb_build_object(
      'attemptId', v_attempt.id,
      'reference', v_attempt.reference,
      'expectedAmountCents', v_attempt.expected_amount_cents,
      'checkoutUrl', v_attempt.checkout_url
    );
  end if;

  v_reference := case
    when p_product_type = 'open_play' then 'OPP-'
    else 'LOY-'
  end || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
  insert into public.customer_payment_attempts (
    owner_id, product_type, reference, hold_id, expected_amount_cents, details
  )
  values (
    v_owner_id, p_product_type, v_reference, p_hold_id, v_expected_amount_cents, v_details
  )
  returning * into v_attempt;
  return jsonb_build_object(
    'attemptId', v_attempt.id,
    'reference', v_attempt.reference,
    'expectedAmountCents', v_attempt.expected_amount_cents,
    'checkoutUrl', null
  );
end;
$$;

create or replace function public.finish_customer_product_checkout(
  p_attempt_id uuid,
  p_session_id text,
  p_checkout_url text
)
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
  set checkout_session_id = p_session_id,
      checkout_url = p_checkout_url,
      status = 'pending',
      updated_at = now()
  where id = p_attempt_id and status = 'creating';
  if not found then
    raise exception 'The checkout attempt could not be saved.';
  end if;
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
  set status = 'checkout_failed', updated_at = now()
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

create or replace function public.begin_customer_product_payment_refund(
  p_product_type text,
  p_target_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;
  if p_product_type is null
     or p_product_type not in ('open_play', 'loyalty_membership') then
    raise exception 'The product type is invalid.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where product_type = p_product_type
    and target_reference = p_target_reference
  for update;
  if not found then
    return jsonb_build_object(
      'shouldSubmit', false,
      'refundStatus', 'manual_required',
      'message', 'No PayMongo payment is linked to this request; arrange any refund manually.'
    );
  end if;
  if v_attempt.refund_status in ('submitting', 'processing', 'succeeded', 'review_required') then
    return jsonb_build_object(
      'shouldSubmit', false,
      'attemptId', v_attempt.id,
      'refundStatus', v_attempt.refund_status,
      'message', 'A refund request is already in progress, complete, or needs review.'
    );
  end if;
  if v_attempt.status not in ('paid', 'late_payment', 'amount_mismatch')
     or v_attempt.payment_id is null
     or v_attempt.paid_amount_cents is null then
    raise exception 'This payment is not eligible for a refund.';
  end if;
  update public.customer_payment_attempts
  set refund_status = 'submitting',
      refund_error = null,
      updated_at = now()
  where id = v_attempt.id;
  if p_product_type = 'open_play' then
    update public.open_play_players
    set data = data || jsonb_build_object('refundStatus', 'submitting')
    where id = p_target_reference;
  else
    update public.loyalty_memberships
    set data = data || jsonb_build_object('refundStatus', 'submitting'),
        updated_at = now()
    where id = p_target_reference;
  end if;
  return jsonb_build_object(
    'shouldSubmit', true,
    'attemptId', v_attempt.id,
    'paymentId', v_attempt.payment_id,
    'amountCents', v_attempt.paid_amount_cents,
    'reference', v_attempt.reference,
    'refundStatus', 'submitting'
  );
end;
$$;

create or replace function public.save_customer_product_payment_refund(
  p_attempt_id uuid,
  p_refund_id text,
  p_refund_status text,
  p_refund_link text,
  p_refund_error text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
  v_joined integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;
  if p_refund_status not in ('processing', 'succeeded', 'failed', 'review_required') then
    raise exception 'The refund status is invalid.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where id = p_attempt_id
  for update;
  if not found then
    raise exception 'The product payment attempt was not found.';
  end if;

  update public.customer_payment_attempts
  set refund_id = coalesce(p_refund_id, refund_id),
      refund_status = p_refund_status,
      refund_link = coalesce(p_refund_link, refund_link),
      refund_error = nullif(p_refund_error, ''),
      status = case when p_refund_status = 'succeeded' then 'refunded' else status end,
      updated_at = now()
  where id = p_attempt_id;

  if v_attempt.target_reference is not null and v_attempt.product_type = 'open_play' then
    update public.open_play_players
    set status = case when p_refund_status = 'succeeded' then 'Rejected' else status end,
        data = data || jsonb_build_object(
          'status', case when p_refund_status = 'succeeded' then 'Rejected' else status end,
          'refundStatus', p_refund_status,
          'refundId', coalesce(p_refund_id, v_attempt.refund_id, ''),
          'refundError', coalesce(p_refund_error, '')
        )
    where id = v_attempt.target_reference;
    if p_refund_status = 'succeeded' then
      select count(*) into v_joined
      from public.open_play_players
      where session_id = (select session_id from public.open_play_players where id = v_attempt.target_reference)
        and status <> 'Rejected';
      update public.open_play_sessions
      set data = jsonb_set(data - 'players', '{joined}', to_jsonb(v_joined), true),
          updated_at = now()
      where id = (select session_id from public.open_play_players where id = v_attempt.target_reference);
    end if;
  elsif v_attempt.target_reference is not null then
    update public.loyalty_memberships
    set status = case when p_refund_status = 'succeeded' then 'Rejected' else status end,
        data = data || jsonb_build_object(
          'membershipStatus', case when p_refund_status = 'succeeded' then 'Rejected' else status end,
          'refundStatus', p_refund_status,
          'refundId', coalesce(p_refund_id, v_attempt.refund_id, ''),
          'refundError', coalesce(p_refund_error, '')
        ),
        updated_at = now()
    where id = v_attempt.target_reference;
  end if;

  return jsonb_build_object(
    'targetReference', coalesce(v_attempt.target_reference, ''),
    'productType', v_attempt.product_type,
    'refundStatus', p_refund_status
  );
end;
$$;

create or replace function public.get_customer_product_refund_attempt(p_refund_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service access is required.';
  end if;
  select * into v_attempt
  from public.customer_payment_attempts
  where refund_id = p_refund_id;
  if not found then
    return null;
  end if;
  return jsonb_build_object('attemptId', v_attempt.id, 'productType', v_attempt.product_type);
end;
$$;

create or replace function public.guard_verified_product_payment_status()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.customer_payment_attempts%rowtype;
  v_session_status text;
begin
  if tg_table_name = 'open_play_players' then
    select * into v_attempt
    from public.customer_payment_attempts
    where product_type = 'open_play' and target_reference = new.id
    for update;
    if found then
      if new.status = 'Confirmed' and old.status <> 'Confirmed' then
        if v_attempt.status <> 'paid' then
          raise exception 'A PayMongo-confirmed payment is required before approving this player.';
        end if;
        select status into v_session_status
        from public.open_play_sessions
        where id = (select session_id from public.open_play_players where id = new.id);
        if v_session_status is distinct from 'Active' then
          raise exception 'This open play is not active and cannot approve players.';
        end if;
      end if;
      if new.status = 'Rejected' and old.status <> 'Rejected'
         and v_attempt.refund_status <> 'succeeded'
         and coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'Request a refund before rejecting this paid player.';
      end if;
    end if;
  elsif tg_table_name = 'loyalty_memberships' then
    select * into v_attempt
    from public.customer_payment_attempts
    where product_type = 'loyalty_membership' and target_reference = new.id
    for update;
    if found then
      if new.status = 'Active' and old.status <> 'Active' and v_attempt.status <> 'paid' then
        raise exception 'A PayMongo-confirmed payment is required before activating this membership.';
      end if;
      if new.status = 'Rejected' and old.status <> 'Rejected'
         and v_attempt.refund_status <> 'succeeded'
         and coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'Request a refund before rejecting this paid membership.';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists open_play_player_verified_payment_guard on public.open_play_players;
create trigger open_play_player_verified_payment_guard
before update of status on public.open_play_players
for each row execute function public.guard_verified_product_payment_status();

drop trigger if exists loyalty_membership_verified_payment_guard on public.loyalty_memberships;
create trigger loyalty_membership_verified_payment_guard
before update of status on public.loyalty_memberships
for each row execute function public.guard_verified_product_payment_status();

drop function if exists public.submit_open_play_registration(jsonb, text, text);
drop function if exists public.submit_customer_loyalty_membership(jsonb, text);

revoke all on function public.prepare_customer_product_payment(text, text, jsonb, integer) from public;
revoke all on function public.finish_customer_product_checkout(uuid, text, text) from public;
revoke all on function public.fail_customer_product_checkout(uuid) from public;
revoke all on function public.complete_customer_product_payment(uuid, text, text, integer, text, text) from public;
revoke all on function public.begin_customer_product_payment_refund(text, text) from public;
revoke all on function public.save_customer_product_payment_refund(uuid, text, text, text, text) from public;
revoke all on function public.get_customer_product_refund_attempt(text) from public;
revoke all on function public.guard_verified_product_payment_status() from public;

grant execute on function public.prepare_customer_product_payment(text, text, jsonb, integer) to authenticated;
grant execute on function public.finish_customer_product_checkout(uuid, text, text) to service_role;
grant execute on function public.fail_customer_product_checkout(uuid) to service_role;
grant execute on function public.complete_customer_product_payment(uuid, text, text, integer, text, text) to service_role;
grant execute on function public.begin_customer_product_payment_refund(text, text) to service_role;
grant execute on function public.save_customer_product_payment_refund(uuid, text, text, text, text) to service_role;
grant execute on function public.get_customer_product_refund_attempt(text) to service_role;
