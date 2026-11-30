-- Pay first, block the court time only when the admin verifies payment.
-- Waiting-for-verification requests do NOT hold the slot.

-- 0) Release holds still attached to open requests from the old flow.
delete from public.booking_holds h
using public.booking_payment_attempts a
where a.hold_id = h.id
  and a.status in ('awaiting_approval', 'approved_to_pay', 'payment_submitted');

-- 1) Customer submits payment proof straight from checkout.
--    Accepts a fresh request ('creating') or one returned for correction ('approved_to_pay').
--    The checkout hold is deleted, so other customers can still book the time.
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
  if not found
     or v_attempt.status not in ('creating', 'approved_to_pay')
     or v_attempt.checkout_url is not null then
    raise exception 'This booking is not awaiting payment proof.';
  end if;

  -- Waiting for verification must not block the court time.
  delete from public.booking_holds
  where id = v_attempt.hold_id and owner_id = auth.uid();

  update public.booking_payment_attempts
  set status = 'payment_submitted',
      booking_reference = reference,
      payment_method = btrim(p_payment_method),
      payment_reference = nullif(btrim(coalesce(p_payment_reference, '')), ''),
      proof_path = p_proof_path,
      booking_data = booking_data || jsonb_build_object(
        'status', 'Pending',
        'paymentStatus', 'PaymentSubmitted',
        'approvalStatus', 'payment_submitted',
        'paymentProofSubmittedAt', now(),
        'paymentProofRejectedReason', null
      ),
      updated_at = now()
  where id = p_attempt_id;
end;
$$;

-- 2) Admin verifies payment: block the slot only now.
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

  -- Only one approval at a time per court and date.
  perform pg_advisory_xact_lock(hashtext(v_court_name), hashtext(v_date::text));

  if v_date < current_date or v_date + v_end <= now() then
    raise exception 'The booking time has already passed. Reject this request and refund the customer.';
  end if;
  if exists (
    select 1 from public.bookings b
    where b.court_name = v_court_name
      and b.booking_date = v_date
      and b.status <> 'Cancelled'
      and tsrange(v_date + b.start_at, v_date + b.end_at, '[)')
        && tsrange(v_date + v_start, v_date + v_end, '[)')
  ) then
    raise exception 'This court time is already booked by another customer. Reject this request and refund the customer.';
  end if;

  v_record := v_attempt.booking_data || jsonb_build_object(
    'approvalStatus', 'approved_to_pay',  -- keeps the trigger that sets status to Confirmed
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

-- 3) Admin returns a bad screenshot for correction. No hold is created.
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

  update public.booking_payment_attempts
  set status = 'approved_to_pay',
      expires_at = v_expires_at,
      payment_method = null,
      payment_reference = null,
      proof_path = null,
      booking_data = booking_data || jsonb_build_object(
        'paymentStatus', 'AwaitingPayment',
        'approvalStatus', 'approved_to_pay',
        'paymentExpiresAt', v_expires_at,
        'paymentProofRejectedAt', now(),
        'paymentProofRejectedReason', left(coalesce(nullif(btrim(p_reason), ''), 'Please upload a clear proof showing the exact payment amount.'), 500)
      ),
      updated_at = now()
  where id = p_attempt_id;
end;
$$;

-- 4) Admin rejects a request completely, including one where the customer already paid.
create or replace function public.reject_customer_booking_payment_request(p_attempt_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.booking_payment_attempts%rowtype;
  v_customer_paid boolean;
begin
  if not public.is_app_admin() then
    raise exception 'Administrator access is required.';
  end if;
  select * into v_attempt
  from public.booking_payment_attempts
  where id = p_attempt_id
  for update;
  if not found or v_attempt.status not in ('awaiting_approval', 'approved_to_pay', 'expired', 'payment_submitted') then
    raise exception 'This booking request cannot be rejected here.';
  end if;
  if v_attempt.payment_id is not null then
    raise exception 'A PayMongo payment exists; use the refund process instead.';
  end if;
  v_customer_paid := v_attempt.status = 'payment_submitted'
    or v_attempt.booking_data ->> 'paymentProofRejectedAt' is not null;
  delete from public.booking_holds where id = v_attempt.hold_id;
  update public.booking_payment_attempts
  set status = 'rejected',
      refund_status = case when v_customer_paid then 'manual_required' else refund_status end,
      refund_reason = case when v_customer_paid
        then 'Rejected after the customer sent payment. Refund the transfer manually.'
        else 'Rejected by the venue before payment.'
      end,
      booking_data = booking_data || jsonb_build_object(
        'status', 'Cancelled',
        'paymentStatus', case when v_customer_paid then 'RefundRequired' else 'NotPaid' end,
        'approvalStatus', 'rejected',
        'refundStatus', case when v_customer_paid then 'manual_required' else 'none' end
      ),
      updated_at = now()
  where id = p_attempt_id;
end;
$$;