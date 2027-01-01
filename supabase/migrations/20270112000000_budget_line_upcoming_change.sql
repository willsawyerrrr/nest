-- A change from a date belongs to the item it changes. The version it starts names
-- the item it replaces (`replaces_id`), so the two read as one item with a change
-- coming, and until that day the change can be cancelled or replaced, leaving the
-- item as it was. An end still to come is cleared or moved the same way.

-- ── budget_line.replaces_id ──────────────────────────────────────────────────

alter table public.budget_line
  add column replaces_id uuid references public.budget_line (id) on delete set null,
  add column replaced_retired_on date;
create index on public.budget_line (replaces_id);

comment on column public.budget_line.replaces_id is 'The item this one took over from on its start day, set by change_budget_line_from. Until that day this is the other item''s coming change, not an item of its own.';
comment on column public.budget_line.replaced_retired_on is 'The end the replaced item had before the change, for a Temporary item, which gets it back if the change is cancelled.';

-- A change leaves a version of the same name starting the day the other ends.
update public.budget_line b
  set replaces_id = o.id,
    replaced_retired_on = case when o.line_group = 'temporary' then b.retired_on end
  from public.budget_line o
  where o.household_id = b.household_id and o.id <> b.id and o.name = b.name
    and o.retired_on = b.starts_on
    and o.allowance_member_id is not distinct from b.allowance_member_id
    and b.breakdown_id is null and not b.is_gift_line and b.managed_by is null
    and o.breakdown_id is null and not o.is_gift_line and o.managed_by is null
    and (select count(*) from public.budget_line x
      where x.household_id = b.household_id and x.name = b.name and x.retired_on = b.starts_on and x.id <> b.id) = 1
    and (select count(*) from public.budget_line x
      where x.household_id = b.household_id and x.name = b.name and x.starts_on = b.starts_on and x.id <> o.id) = 1;

create function public.guard_budget_line_replaces()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.replaces_id is not null
     and (tg_op = 'INSERT' or new.replaces_id is distinct from old.replaces_id)
     and coalesce(current_setting('nest.changing_budget_line', true), '') <> new.replaces_id::text
  then
    raise exception 'budget_line_replaces_immutable' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
comment on function public.guard_budget_line_replaces() is 'BEFORE INSERT/UPDATE on budget_line: only change_budget_line_from names the item a line replaces.';
revoke execute on function public.guard_budget_line_replaces() from public, anon, authenticated;

create trigger guard_budget_line_replaces
  before insert or update of replaces_id on public.budget_line
  for each row execute function public.guard_budget_line_replaces();

-- ── The change coming to an item ─────────────────────────────────────────────

create function public.upcoming_budget_line_change(p_line public.budget_line)
returns public.budget_line
language sql
stable
security definer
set search_path = ''
as $$
  select b.*
  from public.budget_line b
  where b.replaces_id = p_line.id and b.household_id = p_line.household_id
    and b.starts_on > public.household_today(p_line.household_id)
  order by b.starts_on, b.id
  limit 1;
$$;
comment on function public.upcoming_budget_line_change(public.budget_line) is 'The version due to take over from a budget line on a day still to come, null with none.';
revoke execute on function public.upcoming_budget_line_change(public.budget_line) from public, anon, authenticated;

-- Removes the change coming to `p_line`, with any change to that change, and
-- reopens the rules the line's coming end closed. A Temporary line gets back the end
-- it had; any other is left open-ended, or as it is where `p_keep_end` (the caller
-- sets another). `p_deleting` is the line or version the calling statement is itself deleting.
create function public.write_budget_line_withdrawal(
  p_line public.budget_line, p_keep_end boolean, p_deleting uuid default null
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_change public.budget_line := public.upcoming_budget_line_change(p_line);
  v_versions uuid[];
  v_at timestamptz := public.household_day_start(p_line.household_id, p_line.retired_on);
begin
  with recursive versions as (
    select v_change.id as id where v_change.id is not null
    union
    select b.id from public.budget_line b join versions v on b.replaces_id = v.id
  )
  select coalesce(array_agg(id), '{}') into v_versions from versions;

  update public.household_default_budget_line
    set budget_line_id = p_line.id
    where household_id = p_line.household_id and budget_line_id = any(v_versions);

  perform set_config('nest.withdrawing_budget_line', p_line.id::text, true);
  delete from public.budget_line where id = any(v_versions) and id is distinct from p_deleting;
  perform set_config('nest.withdrawing_budget_line', '', true);

  -- The version the end closed is its rule's last.
  update public.spend_rule_version v
    set valid_until = null
    from public.spend_rule r
    where r.id = v.rule_id and r.budget_line_id = p_line.id and v.valid_until = v_at
      and not exists (
        select 1 from public.spend_rule_version later
        where later.rule_id = v.rule_id and later.version > v.version
      );

  if p_line.id is distinct from p_deleting and (p_line.line_group = 'temporary' or not p_keep_end) then
    perform set_config('nest.retiring_budget_line', p_line.id::text, true);
    update public.budget_line
      set retired_on = case when p_line.line_group = 'temporary'
        then coalesce(v_change.replaced_retired_on, p_line.retired_on) end
      where id = p_line.id;
    perform set_config('nest.retiring_budget_line', '', true);
  end if;
end;
$$;
comment on function public.write_budget_line_withdrawal(public.budget_line, boolean, uuid) is 'Removes the change coming to a budget line and reopens the rules its coming end closed; internal to the functions that cancel or replace that end.';
revoke execute on function public.write_budget_line_withdrawal(public.budget_line, boolean, uuid) from public, anon, authenticated;

-- ── Ends still to come can move ──────────────────────────────────────────────

create or replace function public.guard_budget_line_retired_on()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.retired_on is not null and new.line_group <> 'temporary' then
      raise exception 'budget_line_retired_on_immutable' using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if old.line_group = 'temporary' then
    -- While a change is coming, the line ends where that change starts.
    if new.retired_on is distinct from old.retired_on
       and coalesce(current_setting('nest.retiring_budget_line', true), '') <> new.id::text
       and (public.upcoming_budget_line_change(old)).id is not null
    then
      raise exception 'budget_line_retired_on_immutable' using errcode = 'check_violation';
    end if;
    -- Leaving Temporary drops an end still to come; an ended line stays ended.
    if new.line_group <> 'temporary' then
      new.retired_on := case
        when old.retired_on <= public.household_today(old.household_id) then old.retired_on
      end;
    end if;
    return new;
  end if;

  -- Joining Temporary states an end, unless the line has already been retired.
  if new.line_group = 'temporary' and old.retired_on is null then
    return new;
  end if;

  if new.retired_on is distinct from old.retired_on
     and (old.retired_on <= public.household_today(old.household_id)
       or coalesce(current_setting('nest.retiring_budget_line', true), '') <> new.id::text)
    or new.line_group = 'temporary'
  then
    raise exception 'budget_line_retired_on_immutable' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

comment on function public.guard_budget_line_retired_on() is 'BEFORE INSERT/UPDATE on budget_line: only a Temporary line with no change coming is written with an end or has it changed directly. Any other line''s is written by retire_budget_line, change_budget_line_from and keep_budget_line, until it comes. A line leaving Temporary before its end becomes open-ended; a retired line cannot join Temporary.';
comment on column public.budget_line.retired_on is 'The first local day the item no longer applies (exclusive end). Required on a Temporary line, where it is the day after the last active day and can be changed; on any other line set by retire_budget_line or change_budget_line_from, moved or cleared only before that day, and null while the item is open-ended. An ended item keeps the spend counted toward it before this day.';

-- An item whose end is cleared has to fit the allowance it draws on.
create or replace function public.prevent_allowance_overdraw_by_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowance bigint;
  v_drawn bigint;
  v_annual bigint :=
    public.reconcile_annual_cents(new.amount_cents, new.frequency, new.interval_count);
begin
  if new.retired_on is not null then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and old.retired_on is null
     and old.allowance_member_id is not distinct from new.allowance_member_id
     and v_annual <= public.reconcile_annual_cents(old.amount_cents, old.frequency, old.interval_count) then
    return new;
  end if;

  select public.reconcile_annual_cents(a.amount_cents, a.frequency, a.interval_count)
    into v_allowance
    from public.member_allowance a
    where a.member_id = new.allowance_member_id and a.household_id = new.household_id
    for update;
  if not found then
    return new;
  end if;

  select coalesce(sum(public.reconcile_annual_cents(b.amount_cents, b.frequency, b.interval_count)), 0)
    into v_drawn
    from public.budget_line b
    where b.allowance_member_id = new.allowance_member_id
      and b.household_id = new.household_id
      and b.retired_on is null
      and b.id <> new.id;

  if v_drawn + v_annual > coalesce(v_allowance, 0) then
    raise exception 'allowance_overdrawn' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger prevent_allowance_overdraw on public.budget_line;
create trigger prevent_allowance_overdraw
  before insert or update of
    amount_cents, frequency, interval_count, allowance_member_id, foreign_currency, foreign_amount_cents,
    retired_on
  on public.budget_line
  for each row
  when (new.allowance_member_id is not null)
  execute function public.prevent_allowance_overdraw_by_line();

create or replace function public.retirable_budget_line(p_budget_line_id uuid, p_on date)
returns public.budget_line
language plpgsql
stable
set search_path = ''
as $$
declare
  v_line public.budget_line;
begin
  select b.* into v_line
    from public.budget_line b
    where b.id = p_budget_line_id
      and b.household_id in (select public.household_ids_for_current_user())
      and (b.allowance_member_id is null or b.allowance_member_id in (select public.current_member_ids()));

  if not found then
    raise exception 'budget_line_not_found' using errcode = 'no_data_found';
  end if;
  if v_line.managed_by is not null then
    raise exception 'budget_line_managed' using errcode = 'check_violation';
  end if;
  if v_line.breakdown_id is not null or v_line.is_gift_line then
    raise exception 'budget_line_derived' using errcode = 'check_violation';
  end if;
  if v_line.retired_on is not null
     and (v_line.retired_on <= public.household_today(v_line.household_id)
       or (v_line.line_group = 'temporary' and p_on >= v_line.retired_on)) then
    raise exception 'budget_line_retired' using errcode = 'check_violation';
  end if;
  if p_on <= v_line.starts_on then
    raise exception 'budget_line_retire_before_start' using errcode = 'check_violation';
  end if;

  return v_line;
end;
$$;

-- ── Stopping or changing an item replaces what was coming to it ──────────────

create function public.withdraw_budget_line_end(p_budget_line_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_line public.budget_line;
begin
  select b.* into v_line
    from public.budget_line b
    where b.id = p_budget_line_id and b.managed_by is null
      and b.household_id in (select public.household_ids_for_current_user())
      and (b.allowance_member_id is null or b.allowance_member_id in (select public.current_member_ids()))
    for update;
  if v_line.retired_on > public.household_today(v_line.household_id) then
    perform public.write_budget_line_withdrawal(v_line, true);
  end if;
end;
$$;
comment on function public.withdraw_budget_line_end(uuid) is 'Withdraws whatever is coming to a budget line the caller can manage, before another end or change is written; internal to retire_budget_line and change_budget_line_from.';
revoke execute on function public.withdraw_budget_line_end(uuid) from public, anon, authenticated;

create or replace function public.retire_budget_line(
  p_budget_line_id uuid,
  p_retire_on date default null,
  p_new_default_budget_line_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_household_id uuid;
  v_on date;
  v_line public.budget_line;
begin
  select b.household_id into v_household_id from public.budget_line b where b.id = p_budget_line_id;
  v_on := coalesce(p_retire_on, public.household_today(v_household_id));
  perform public.withdraw_budget_line_end(p_budget_line_id);
  v_line := public.retirable_budget_line(p_budget_line_id, v_on);

  if public.is_default_budget_line_from(v_line, v_on) then
    if p_new_default_budget_line_id is null then
      raise exception 'budget_line_default_replacement_required' using errcode = 'check_violation';
    end if;
    if p_new_default_budget_line_id = v_line.id then
      raise exception 'default_budget_line_invalid' using errcode = 'check_violation';
    end if;
    perform public.write_household_default_budget_line(v_line.household_id, v_on, p_new_default_budget_line_id);
  end if;

  perform public.write_budget_line_retirement(v_line, v_on);
end;
$$;

create or replace function public.change_budget_line_from(
  p_budget_line_id uuid,
  p_change_on date,
  p_line_group public.budget_group,
  p_name text,
  p_amount_cents bigint,
  p_frequency public.frequency,
  p_interval_count integer default null,
  p_details jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_household_id uuid;
  v_on date;
  v_at timestamptz;
  v_line public.budget_line;
  v_is_default boolean;
  v_details jsonb := coalesce(p_details, '{}'::jsonb);
  v_goal_id uuid;
  v_destination_account_id uuid;
  v_allowance_member_id uuid;
  v_management_url text;
  v_foreign_currency text;
  v_foreign_amount_cents bigint;
  v_retired_on date;
  v_rules jsonb;
  v_rule record;
  v_new_id uuid;
  v_new_rule_id uuid;
begin
  if jsonb_typeof(v_details) <> 'object' or exists (
    select 1 from jsonb_object_keys(v_details) k
    where k not in ('goal_id', 'destination_account_id', 'allowance_member_id', 'management_url',
      'foreign_currency', 'foreign_amount_cents', 'retired_on')
  ) then
    raise exception 'budget_line_change_details_invalid' using errcode = 'check_violation';
  end if;

  select b.household_id into v_household_id from public.budget_line b where b.id = p_budget_line_id;
  v_on := coalesce(p_change_on, public.household_today(v_household_id));
  perform public.withdraw_budget_line_end(p_budget_line_id);
  v_line := public.retirable_budget_line(p_budget_line_id, v_on);
  v_at := public.household_day_start(v_line.household_id, v_on);
  v_is_default := public.is_default_budget_line_from(v_line, v_on);

  v_goal_id := case
    when v_details ? 'goal_id' then (v_details ->> 'goal_id')::uuid
    when p_line_group in ('savings', 'investments') then v_line.goal_id
  end;
  v_allowance_member_id := case
    when v_details ? 'allowance_member_id' then (v_details ->> 'allowance_member_id')::uuid
    when p_line_group = 'discretionary' then v_line.allowance_member_id
  end;
  v_destination_account_id := case
    when v_details ? 'destination_account_id' then (v_details ->> 'destination_account_id')::uuid
    when p_line_group not in ('savings', 'investments') and v_allowance_member_id is null
      then v_line.destination_account_id
  end;
  v_management_url := case
    when v_details ? 'management_url' then v_details ->> 'management_url'
    else v_line.management_url
  end;
  -- A changed AUD amount with no foreign price stated is an AUD price.
  if v_details ?| array['foreign_currency', 'foreign_amount_cents'] then
    v_foreign_currency := v_details ->> 'foreign_currency';
    v_foreign_amount_cents := (v_details ->> 'foreign_amount_cents')::bigint;
  elsif p_amount_cents = v_line.amount_cents then
    v_foreign_currency := v_line.foreign_currency;
    v_foreign_amount_cents := v_line.foreign_amount_cents;
  end if;

  -- Only a Temporary line states its end up front.
  if p_line_group = 'temporary' then
    v_retired_on := case
      when v_details ? 'retired_on' then (v_details ->> 'retired_on')::date
      else v_line.retired_on
    end;
  end if;

  if v_allowance_member_id is not null
     and v_allowance_member_id not in (select public.current_member_ids()) then
    raise exception 'budget_line_allowance_not_own' using errcode = 'insufficient_privilege';
  end if;
  -- The default item is never drawn from an allowance.
  if v_is_default and v_allowance_member_id is not null then
    raise exception 'default_budget_line_invalid' using errcode = 'check_violation';
  end if;

  -- Each live rule's current conditions, in force on the replacement from the
  -- change (or from a later start of its own).
  select coalesce(jsonb_agg(jsonb_build_object(
      'valid_from', greatest(v.valid_from, v_at), 'sort_order', v.sort_order,
      'description_pattern', v.description_pattern, 'description_match', v.description_match,
      'up_category_ids', v.up_category_ids, 'account_ids', v.account_ids,
      'amount_cents', v.amount_cents, 'amount_min_cents', v.amount_min_cents,
      'amount_max_cents', v.amount_max_cents, 'text_pattern', v.text_pattern
    ) order by v.sort_order, r.created_at, r.id), '[]')
    into v_rules
    from public.spend_rule r
    join public.spend_rule_version v on v.rule_id = r.id and v.valid_until is null
    where r.budget_line_id = v_line.id;

  -- Retired first, so the replacement is the only live line drawing on an
  -- allowance.
  perform public.write_budget_line_retirement(v_line, v_on);

  perform set_config('nest.changing_budget_line', v_line.id::text, true);
  insert into public.budget_line (
    household_id, line_group, name, amount_cents, frequency, interval_count, goal_id,
    destination_account_id, allowance_member_id, management_url, starts_on,
    foreign_currency, foreign_amount_cents, retired_on, replaces_id, replaced_retired_on
  ) values (
    v_line.household_id, p_line_group, btrim(p_name), p_amount_cents, p_frequency,
    case when p_frequency in ('every_n_weeks', 'every_n_months') then p_interval_count end,
    v_goal_id, v_destination_account_id, v_allowance_member_id, v_management_url, v_on,
    v_foreign_currency, v_foreign_amount_cents, v_retired_on, v_line.id,
    case when v_line.line_group = 'temporary' then v_line.retired_on end
  )
  returning id into v_new_id;
  perform set_config('nest.changing_budget_line', '', true);

  if v_is_default then
    update public.household_default_budget_line d
      set budget_line_id = v_new_id
      where d.household_id = v_line.household_id and d.valid_from >= v_on and d.budget_line_id = v_line.id;
    if public.household_default_budget_line_on(v_line.household_id, v_on) is not distinct from v_line.id then
      insert into public.household_default_budget_line (household_id, valid_from, budget_line_id)
        values (v_line.household_id, v_on, v_new_id);
    end if;
  end if;

  for v_rule in
    select * from jsonb_to_recordset(v_rules) as x(
      valid_from timestamptz, sort_order integer, description_pattern text,
      description_match public.spend_rule_text_match, up_category_ids text[], account_ids uuid[],
      amount_cents bigint, amount_min_cents bigint, amount_max_cents bigint, text_pattern text)
  loop
    insert into public.spend_rule (household_id, target_kind, budget_line_id)
      values (v_line.household_id, 'budget_line', v_new_id)
      returning id into v_new_rule_id;
    perform public.write_spend_rule_version(
      v_new_rule_id, v_rule.valid_from, v_rule.sort_order, v_rule.description_pattern,
      v_rule.description_match, v_rule.up_category_ids, v_rule.account_ids, v_rule.amount_cents,
      v_rule.amount_min_cents, v_rule.amount_max_cents, v_rule.text_pattern
    );
  end loop;

  return v_new_id;
end;
$$;

comment on function public.retire_budget_line(uuid, date, uuid) is 'Stops budgeting for a manual budget line the caller can manage from local day p_retire_on (default today), after its start: it leaves the plan from that day, its rules stop there, and spend already counted toward it stays. Replaces any end or change still to come. Retiring the household default needs p_new_default_budget_line_id, the default from that day. Raises budget_line_not_found, budget_line_derived, budget_line_retired, budget_line_retire_before_start, budget_line_default_replacement_required, default_budget_line_invalid.';

-- ── keep_budget_line ─────────────────────────────────────────────────────────

create function public.keep_budget_line(p_budget_line_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line public.budget_line;
begin
  select b.* into v_line
    from public.budget_line b
    where b.id = p_budget_line_id
      and b.household_id in (select public.household_ids_for_current_user())
      and (b.allowance_member_id is null or b.allowance_member_id in (select public.current_member_ids()))
    for update;

  if not found then
    raise exception 'budget_line_not_found' using errcode = 'no_data_found';
  end if;
  if v_line.managed_by is not null then
    raise exception 'budget_line_managed' using errcode = 'check_violation';
  end if;
  if v_line.breakdown_id is not null or v_line.is_gift_line then
    raise exception 'budget_line_derived' using errcode = 'check_violation';
  end if;
  if v_line.retired_on <= public.household_today(v_line.household_id) then
    raise exception 'budget_line_retired' using errcode = 'check_violation';
  end if;
  if v_line.retired_on is null
     or (v_line.line_group = 'temporary' and (public.upcoming_budget_line_change(v_line)).id is null) then
    raise exception 'budget_line_not_ending' using errcode = 'check_violation';
  end if;

  perform public.write_budget_line_withdrawal(v_line, false);
end;
$$;
comment on function public.keep_budget_line(uuid) is 'Keeps a manual budget line the caller can manage as it is: cancels the change coming to it, or clears an end still to come, and reopens the rules that end closed. A default handed to another item stays there. Raises budget_line_not_found, budget_line_managed, budget_line_derived, budget_line_retired (already ended), budget_line_not_ending (nothing is coming; a Temporary line''s own end is edited), allowance_overdrawn.';
revoke execute on function public.keep_budget_line(uuid) from public, anon;
grant execute on function public.keep_budget_line(uuid) to authenticated;

-- ── Deleting an item, or its coming version ──────────────────────────────────

create function public.settle_deleted_budget_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_replaced public.budget_line;
begin
  -- A withdrawal is already settling both, and a household's removal takes every line.
  if coalesce(current_setting('nest.withdrawing_budget_line', true), '') <> ''
     or not exists (select 1 from public.households h where h.id = old.household_id) then
    return old;
  end if;

  if (public.upcoming_budget_line_change(old)).id is not null then
    perform public.write_budget_line_withdrawal(old, true, old.id);
  end if;

  if old.replaces_id is not null and old.starts_on > public.household_today(old.household_id) then
    select b.* into v_replaced from public.budget_line b
      where b.id = old.replaces_id and b.household_id = old.household_id
      for update;
    if v_replaced.retired_on > public.household_today(old.household_id) then
      perform public.write_budget_line_withdrawal(v_replaced, false, old.id);
    end if;
  end if;
  return old;
end;
$$;
comment on function public.settle_deleted_budget_line() is 'BEFORE DELETE on budget_line: an item takes the change coming to it along, and deleting that change leaves the item it would have replaced as it was.';
revoke execute on function public.settle_deleted_budget_line() from public, anon, authenticated;

create trigger settle_deleted_budget_line
  before delete on public.budget_line
  for each row execute function public.settle_deleted_budget_line();
