-- Customers who already own a physical loyalty card can claim the member
-- discount by sending a photo of the card. The venue verifies it in Admin >
-- Loyalty. Once verified, the claim becomes an ACTIVE membership, so the
-- existing booking price logic (PHP 50 off per booked hour) applies automatically.

create or replace function public.submit_physical_loyalty_card(
  p_name text,
  p_phone text,
  p_email text,
  p_card_number text,
  p_proof_path text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_phone text := btrim(coalesce(p_phone, ''));
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_card text := lower(btrim(coalesce(p_card_number, '')));
  v_id text;
  v_record jsonb;
begin
  if v_owner is null then
    raise exception 'Sign in before sending your loyalty card.';
  end if;
  if p_proof_path is null
     or length(p_proof_path) > 512
     or left(p_proof_path, length(v_owner::text || '/')) <> v_owner::text || '/'
     or p_proof_path like '%..%' then
    raise exception 'Upload a clear photo of your loyalty card.';
  end if;
  if v_name = '' or length(v_name) > 120
     or v_phone = '' or length(v_phone) > 40
     or length(v_email) > 254
     or length(v_card) > 60 then
    raise exception 'Enter your name, phone number, and a valid card number.';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_owner::text));

  if exists (
    select 1 from public.loyalty_memberships
    where owner_id = v_owner and status in ('PendingReview', 'Active')
  ) then
    raise exception 'You already have an active or pending membership.';
  end if;

  if v_card <> '' and exists (
    select 1 from public.loyalty_memberships
    where owner_id <> v_owner
      and status in ('PendingReview', 'Active')
      and lower(coalesce(data ->> 'cardNumber', '')) = v_card
  ) then
    raise exception 'This card number is already registered to another customer.';
  end if;

  v_id := 'LOY-CARD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
  v_record := jsonb_build_object(
    'id', v_id,
    'userId', v_owner,
    'name', v_name,
    'phone', v_phone,
    'email', v_email,
    'source', 'physical_card',
    'cardNumber', v_card,
    'startedAt', '',
    'validUntil', '',
    'membershipStatus', 'PendingReview',
    'proofImage', p_proof_path,
    'paymentStatus', 'NotRequired',
    'paymentMethod', 'Physical card',
    'paymentSubmittedAt', now(),
    'refundStatus', 'none'
  );

  insert into public.loyalty_memberships (id, owner_id, status, valid_until, data)
  values (v_id, v_owner, 'PendingReview', null, v_record);

  return v_record;
end;
$$;

revoke all on function public.submit_physical_loyalty_card(text, text, text, text, text) from public;
grant execute on function public.submit_physical_loyalty_card(text, text, text, text, text) to authenticated;