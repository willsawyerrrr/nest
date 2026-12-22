-- A household's pay cycle over time: how often its pay arrives, and the payday
-- its periods step from.
--
-- A row is in force from local day `valid_from` until the next row's, so a past
-- period keeps the cycle that applied then. Every household opens on
-- fortnightly, from a day before any of its data. A null `payday_anchor` leaves
-- the payday to the household's inflows (`payCycleAnchor` in `@nest/plan`).

create table public.household_pay_cycle (
  household_id uuid not null references public.households on delete cascade,
  valid_from date not null,
  cadence public.frequency not null
    constraint household_pay_cycle_cadence check (cadence in ('weekly', 'fortnightly', 'monthly')),
  payday_anchor date,
  created_at timestamptz not null default now(),
  primary key (household_id, valid_from)
);

comment on table public.household_pay_cycle is 'The household pay cycle over time: in force from local day valid_from until the next row. Written through set_household_pay_cycle.';
comment on column public.household_pay_cycle.payday_anchor is 'A payday the cycle''s periods step from, both ways; null takes the earliest payday confirmed on the household''s salary and wage inflows.';

alter table public.household_pay_cycle enable row level security;

create policy "household members read their pay cycle" on public.household_pay_cycle
  for select to authenticated
  using (household_id in (select public.household_ids_for_current_user()));

revoke all on public.household_pay_cycle from anon, authenticated, service_role;
grant select on public.household_pay_cycle to authenticated;

-- ── Every household has a cycle ────────────────────────────────────────────────

create function public.add_household_pay_cycle()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.household_pay_cycle (household_id, valid_from, cadence)
    values (new.id, '1970-01-01', 'fortnightly');
  return new;
end;
$$;

revoke execute on function public.add_household_pay_cycle() from public;

create trigger add_pay_cycle after insert on public.households
  for each row execute function public.add_household_pay_cycle();

insert into public.household_pay_cycle (household_id, valid_from, cadence)
  select h.id, '1970-01-01', 'fortnightly' from public.households h;

-- ── set_household_pay_cycle ────────────────────────────────────────────────────

create function public.set_household_pay_cycle(
  p_cadence public.frequency,
  p_payday_anchor date default null,
  p_from date default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_household_id uuid;
  v_today date;
  v_from date;
  v_previous public.household_pay_cycle;
begin
  select hid into v_household_id
    from public.household_ids_for_current_user() as hid
    limit 1;

  if v_household_id is null then
    raise exception 'caller has no household';
  end if;

  -- One change at a time, so two members never leave two pending.
  perform 1 from public.households h where h.id = v_household_id for update;

  v_today := public.household_today(v_household_id);
  v_from := coalesce(p_from, v_today);

  if p_cadence is null or p_cadence not in ('weekly', 'fortnightly', 'monthly') then
    raise exception 'pay_cycle_cadence_invalid' using errcode = 'check_violation';
  end if;
  if v_from < v_today then
    raise exception 'pay_cycle_from_past' using errcode = 'check_violation';
  end if;

  delete from public.household_pay_cycle c
    where c.household_id = v_household_id
      and (c.valid_from > v_today or c.valid_from = v_from);

  select c.* into v_previous
    from public.household_pay_cycle c
    where c.household_id = v_household_id and c.valid_from < v_from
    order by c.valid_from desc
    limit 1;

  if v_previous.cadence is distinct from p_cadence
     or v_previous.payday_anchor is distinct from p_payday_anchor then
    insert into public.household_pay_cycle (household_id, valid_from, cadence, payday_anchor)
      values (v_household_id, v_from, p_cadence, p_payday_anchor);
  end if;
end;
$$;

comment on function public.set_household_pay_cycle(public.frequency, date, date) is 'Changes the caller''s household pay cycle from local day p_from (default today) on, replacing any change made that day or still to come; setting the cycle already in force only cancels those. Raises pay_cycle_cadence_invalid for a cadence other than weekly, fortnightly or monthly, and pay_cycle_from_past for a day before today.';

revoke execute on function public.set_household_pay_cycle(public.frequency, date, date) from public;
grant execute on function public.set_household_pay_cycle(public.frequency, date, date) to authenticated;
