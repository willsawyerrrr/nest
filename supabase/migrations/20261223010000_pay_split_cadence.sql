-- The pay cadence a pay split was confirmed for.
--
-- A bank's pay split moves an amount per pay, so a confirmation belongs to the
-- cadence it was made on. `confirmed_fortnightly_cents` is always a fortnightly
-- amount, whatever the cadence, so every reader of it stays right. A weekly or
-- monthly confirmation keeps the amount actually set in `confirmed_cents` and
-- its fortnightly equivalent beside it.

alter table public.pay_split
  add column confirmed_cadence public.frequency not null default 'fortnightly'
    constraint pay_split_confirmed_cadence
      check (confirmed_cadence in ('weekly', 'fortnightly', 'monthly')),
  add column confirmed_cents bigint,
  add constraint pay_split_confirmed_cents
    check ((confirmed_cents is null) = (confirmed_cadence = 'fortnightly'));

comment on table public.pay_split is 'The pay split the household has confirmed as set in Up for an account, on the pay cadence it was confirmed for; compared against the recommended split to surface drift. App-side source, one row per account.';
comment on column public.pay_split.confirmed_fortnightly_cents is 'The confirmed split per fortnight: the amount itself on a fortnightly cadence, else its fortnightly equivalent. Writing it directly confirms a fortnightly split.';
comment on column public.pay_split.confirmed_cadence is 'The pay cadence the split was confirmed for.';
comment on column public.pay_split.confirmed_cents is 'The confirmed split per confirmed_cadence; null on a fortnightly one, whose amount is confirmed_fortnightly_cents.';

-- ── Writing the fortnightly amount confirms a fortnightly split ────────────────

create function public.reset_pay_split_cadence()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.confirmed_cadence := 'fortnightly';
  new.confirmed_cents := null;
  return new;
end;
$$;

revoke execute on function public.reset_pay_split_cadence() from public;

-- Fires whenever the column is written, its value changed or not.
create trigger fortnightly_confirmation before update of confirmed_fortnightly_cents
  on public.pay_split
  for each row execute function public.reset_pay_split_cadence();

-- ── confirm_pay_split ──────────────────────────────────────────────────────────

create function public.confirm_pay_split(
  p_account_id uuid,
  p_cents bigint,
  p_cadence public.frequency
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_household_id uuid;
begin
  select hid into v_household_id
    from public.household_ids_for_current_user() as hid
    limit 1;

  if v_household_id is null then
    raise exception 'caller has no household';
  end if;
  if p_cadence is null or p_cadence not in ('weekly', 'fortnightly', 'monthly') then
    raise exception 'pay_split_cadence_invalid' using errcode = 'check_violation';
  end if;

  -- Replaced rather than updated: an update of the fortnightly amount resets the cadence.
  delete from public.pay_split s
    where s.household_id = v_household_id and s.account_id = p_account_id;
  insert into public.pay_split (
    household_id, account_id, confirmed_fortnightly_cents, confirmed_cadence, confirmed_cents
  ) values (
    v_household_id,
    p_account_id,
    case p_cadence
      when 'weekly' then p_cents * 2
      when 'monthly' then round(p_cents * 12 / 26.0)
      else p_cents
    end,
    p_cadence,
    case when p_cadence <> 'fortnightly' then p_cents end
  );
end;
$$;

comment on function public.confirm_pay_split(uuid, bigint, public.frequency) is 'Records p_cents per p_cadence as the split the caller''s household has set for an account, replacing any earlier confirmation. Raises pay_split_cadence_invalid for a cadence other than weekly, fortnightly or monthly.';

revoke execute on function public.confirm_pay_split(uuid, bigint, public.frequency) from public;
grant execute on function public.confirm_pay_split(uuid, bigint, public.frequency) to authenticated;
