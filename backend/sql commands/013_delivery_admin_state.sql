-- Run once in the Supabase SQL Editor after 012, BEFORE deploying the matching backend.
-- 1) delivery options on editions  2) brand suspension  3) dispute status on reports
-- 4) collection (edition) fulfillment status. Existing rows keep working: every new
-- column has a default (editions: delivery off; reports: 'open'; brands: not suspended).
begin;

-- 1) Delivery options (off-chain metadata; they do not change on-chain pricing).
alter table public.editions
  add column if not exists allows_delivery boolean not null default false,
  add column if not exists delivery_fee_usd numeric(12, 2) not null default 0,
  add column if not exists delivery_notes text not null default '';
alter table public.editions add constraint editions_delivery_fee_valid
  check (delivery_fee_usd >= 0);
alter table public.editions add constraint editions_delivery_notes_valid
  check (char_length(delivery_notes) <= 2000);

-- update_edition_draft now also accepts allows_delivery, delivery_fee_usd, delivery_notes
-- (plus the existing social_links). Same draft-only rules as before.
create or replace function public.update_edition_draft(
  p_edition_id text,
  p_user_id uuid,
  p_wallet_address text,
  p_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  edition public.editions%rowtype;
  field_name text;
  field_value jsonb;
begin
  if not exists (
    select 1
    from public.users u
    where u.id = p_user_id
      and u.wallet_address = p_wallet_address
  ) then
    raise exception 'INVALID_OR_EXPIRED_SESSION';
  end if;

  select e.* into edition
  from public.editions e
  where e.id = p_edition_id
  for update;

  if not found then
    raise exception 'EDITION_NOT_FOUND';
  end if;

  if not exists (
    select 1
    from public.brand_memberships m
    where m.brand_id = edition.brand_id
      and m.user_id = p_user_id
      and m.role in ('owner', 'editor')
  ) then
    raise exception 'BRAND_ACCESS_DENIED';
  end if;

  -- Keep this endpoint limited to drafts without on-chain initialization.
  if edition.is_active
    or edition.chain_status not in ('pending', 'failed')
    or edition.chain_drop_address is not null
    or edition.initialization_tx_signature is not null
  then
    raise exception 'EDITION_NOT_EDITABLE';
  end if;

  if p_changes is null
    or jsonb_typeof(p_changes) <> 'object'
    or p_changes = '{}'::jsonb
  then
    raise exception 'INVALID_EDITION_CHANGES';
  end if;

  for field_name, field_value in
    select key, value from jsonb_each(p_changes)
  loop
    if field_name in (
      'name', 'description', 'fabric', 'headpiece', 'embroidery',
      'delivery_notes'
    ) then
      if jsonb_typeof(field_value) <> 'string' then
        raise exception 'INVALID_EDITION_CHANGES';
      end if;
    elsif field_name = 'allows_delivery' then
      if jsonb_typeof(field_value) <> 'boolean' then
        raise exception 'INVALID_EDITION_CHANGES';
      end if;
    elsif field_name = 'social_links' then
      if not public.circuit_valid_social_links(field_value) then raise exception 'INVALID_EDITION_CHANGES'; end if;
    elsif field_name in ('price_usd', 'max_supply', 'delivery_fee_usd') then
      if jsonb_typeof(field_value) <> 'number' then
        raise exception 'INVALID_EDITION_CHANGES';
      end if;
    else
      raise exception 'UNSUPPORTED_FIELDS';
    end if;
  end loop;

  if p_changes ? 'name' and
    char_length(trim(p_changes ->> 'name')) not between 1 and 120
  then
    raise exception 'INVALID_EDITION_CHANGES';
  end if;

  if char_length(p_changes ->> 'description') > 10000
    or char_length(p_changes ->> 'fabric') > 500
    or char_length(p_changes ->> 'headpiece') > 500
    or char_length(p_changes ->> 'embroidery') > 500
    or char_length(p_changes ->> 'delivery_notes') > 2000
  then
    raise exception 'INVALID_EDITION_CHANGES';
  end if;

  if p_changes ? 'price_usd' then
    if (p_changes ->> 'price_usd')::numeric <= 0
      or (p_changes ->> 'price_usd')::numeric > 9999999999.99
      or (p_changes ->> 'price_usd')::numeric <>
        round((p_changes ->> 'price_usd')::numeric, 2)
    then
      raise exception 'INVALID_EDITION_CHANGES';
    end if;
  end if;

  if p_changes ? 'delivery_fee_usd' then
    if (p_changes ->> 'delivery_fee_usd')::numeric < 0
      or (p_changes ->> 'delivery_fee_usd')::numeric > 9999999999.99
      or (p_changes ->> 'delivery_fee_usd')::numeric <>
        round((p_changes ->> 'delivery_fee_usd')::numeric, 2)
    then
      raise exception 'INVALID_EDITION_CHANGES';
    end if;
  end if;

  if p_changes ? 'max_supply' then
    if (p_changes ->> 'max_supply')::numeric < 1
      or (p_changes ->> 'max_supply')::numeric > 2147483647
      or (p_changes ->> 'max_supply')::numeric <>
        trunc((p_changes ->> 'max_supply')::numeric)
    then
      raise exception 'INVALID_EDITION_CHANGES';
    end if;
  end if;

  update public.editions
  set
    name = coalesce(trim(p_changes ->> 'name'), edition.name),
    description = coalesce(
      trim(p_changes ->> 'description'), edition.description
    ),
    fabric = coalesce(trim(p_changes ->> 'fabric'), edition.fabric),
    headpiece = coalesce(
      trim(p_changes ->> 'headpiece'), edition.headpiece
    ),
    embroidery = coalesce(
      trim(p_changes ->> 'embroidery'), edition.embroidery
    ),
    price_usd = coalesce(
      (p_changes ->> 'price_usd')::numeric, edition.price_usd
    ),
    max_supply = coalesce(
      (p_changes ->> 'max_supply')::numeric::integer,
      edition.max_supply
    ),
    social_links = coalesce(p_changes -> 'social_links', edition.social_links),
    allows_delivery = coalesce(
      (p_changes ->> 'allows_delivery')::boolean, edition.allows_delivery
    ),
    -- A fee only makes sense while delivery is offered; otherwise store 0.
    delivery_fee_usd = case
      when coalesce(
        (p_changes ->> 'allows_delivery')::boolean, edition.allows_delivery
      ) then coalesce(
        (p_changes ->> 'delivery_fee_usd')::numeric, edition.delivery_fee_usd
      )
      else 0
    end,
    delivery_notes = coalesce(
      trim(p_changes ->> 'delivery_notes'), edition.delivery_notes
    ),
    updated_at = now()
  where id = edition.id
  returning * into edition;

  return to_jsonb(edition);
end;
$$;

revoke all on function public.update_edition_draft(
  text, uuid, text, jsonb
) from public, anon, authenticated;

grant execute on function public.update_edition_draft(
  text, uuid, text, jsonb
) to service_role;

-- 2) Brand suspension, set by the on-chain admin authority through the backend.
alter table public.brands
  add column if not exists suspended_at timestamptz,
  add column if not exists suspension_reason text,
  add column if not exists suspended_by uuid references public.users(id);
alter table public.brands add constraint brands_suspension_reason_valid
  check (suspension_reason is null or char_length(suspension_reason) <= 2000);

-- 3) Dispute handling on buyer reports (chain_reports.order_id is the report's key).
alter table public.chain_reports
  add column if not exists status text not null default 'open',
  add column if not exists admin_note text,
  add column if not exists resolved_at timestamptz,
  add column if not exists updated_by uuid references public.users(id),
  add column if not exists updated_at timestamptz not null default now();
alter table public.chain_reports add constraint chain_reports_status_valid
  check (status in ('open', 'under_review', 'resolved', 'dismissed'));
alter table public.chain_reports add constraint chain_reports_admin_note_valid
  check (admin_note is null or char_length(admin_note) <= 2000);

-- 4) Collection fulfillment. Kept in its own table because public.editions is frozen
-- by guard_chain_edition once a batch starts initializing, and service_role cannot
-- update editions directly. No row means 'pending'.
create table if not exists public.edition_fulfillment (
  edition_id text primary key references public.editions(id),
  status text not null default 'pending'
    check (status in ('pending', 'in_production', 'ready_for_collection', 'fulfilled')),
  note text not null default '' check (char_length(note) <= 2000),
  updated_by uuid references public.users(id),
  updated_at timestamptz not null default now()
);
alter table public.edition_fulfillment enable row level security;
revoke all on public.edition_fulfillment from public, anon, authenticated;
grant select, insert, update on public.edition_fulfillment to service_role;

notify pgrst, 'reload schema';
commit;
