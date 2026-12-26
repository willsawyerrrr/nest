-- Temporary budget items are budget lines.
--
-- A Temporary line has a required end: `retired_on`, the first local day it no
-- longer applies, so its last active day is the day before. Unlike any other
-- line's, that end is stated when the line is written and can be changed, and it
-- needs no `retire_budget_line`. Everything else a budget line does (cadence,
-- funding account, spend rules, choices, the default, pay splits) applies to it.
--
-- Clients that decode a fixed list of budget groups read these items through
-- `temporary_item`, a view over the Temporary lines with triggers writing back
-- to them. A `budget_line` read returns Temporary lines only to a request that
-- says it understands them, so no client sees one item twice or a group it
-- cannot decode.

-- ── Shape ────────────────────────────────────────────────────────────────────

alter table public.budget_line
  add constraint budget_line_temporary check (
    line_group <> 'temporary'
    or (retired_on is not null and breakdown_id is null and not is_gift_line)
  );

alter table public.breakdown
  add constraint breakdown_not_temporary check (line_group <> 'temporary');

comment on column public.budget_line.retired_on is 'The first local day the item no longer applies (exclusive end). Required on a Temporary line, where it is the day after the last active day and can be changed; on any other line set once by retire_budget_line, never cleared, and null while it is live. An ended item keeps the spend counted toward it before this day.';

-- ── The end date ─────────────────────────────────────────────────────────────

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
     and (old.retired_on is not null
       or coalesce(current_setting('nest.retiring_budget_line', true), '') <> new.id::text)
    or new.line_group = 'temporary'
  then
    raise exception 'budget_line_retired_on_immutable' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
comment on function public.guard_budget_line_retired_on() is 'BEFORE INSERT/UPDATE on budget_line: only a Temporary line is written with an end or has it changed directly. Any other line''s is set once, by retire_budget_line. A line leaving Temporary before its end becomes open-ended; a retired line cannot join Temporary.';

drop trigger guard_budget_line_retired_on on public.budget_line;
create trigger guard_budget_line_retired_on
  before insert or update of retired_on, line_group on public.budget_line
  for each row execute function public.guard_budget_line_retired_on();

-- ── Existing temporary items ─────────────────────────────────────────────────

-- Copied, checked and dropped in one statement, so no write lands in between and
-- a mismatch leaves the table as it was.
do $$
begin
  lock table public.temporary_item in access exclusive mode;

  insert into public.budget_line (
    id, household_id, line_group, name, amount_cents, frequency, starts_on, retired_on, created_at, updated_at
  )
  select
    t.id, t.household_id, 'temporary', t.name, t.contribution_cents, 'fortnightly',
    least((t.created_at at time zone h.timezone)::date, t.target_date), t.target_date + 1,
    t.created_at, t.updated_at
  from public.temporary_item t
  join public.households h on h.id = t.household_id;

  if exists (
    select t.id, t.household_id, t.name, t.contribution_cents, t.target_date, t.created_at, t.updated_at
      from public.temporary_item t
    except
    select b.id, b.household_id, b.name, b.amount_cents, b.retired_on - 1, b.created_at, b.updated_at
      from public.budget_line b
      where b.line_group = 'temporary' and b.frequency = 'fortnightly'
  ) or (select count(*) from public.temporary_item)
    <> (select count(*) from public.budget_line where line_group = 'temporary')
  then
    raise exception 'temporary items were not all copied to budget_line';
  end if;

  drop table public.temporary_item;
end $$;

-- ── Which requests read Temporary lines from budget_line ─────────────────────

create function public.request_reads_temporary_lines()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
      nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-client-info', ''
    ) like '%temporary-lines%'
    or coalesce(current_setting('request.path', true), '') like '%/temporary_item';
$$;
comment on function public.request_reads_temporary_lines() is 'Whether this PostgREST request reads Temporary budget lines: its X-Client-Info header names temporary-lines, or it goes through the temporary_item view.';

revoke execute on function public.request_reads_temporary_lines() from public;
grant execute on function public.request_reads_temporary_lines() to authenticated, service_role;

create policy "temporary lines need a client that reads them" on public.budget_line
  as restrictive
  for select to authenticated
  using (line_group <> 'temporary' or (select public.request_reads_temporary_lines()));

-- ── temporary_item: Temporary lines as fortnightly contributions ─────────────

create view public.temporary_item
with (security_invoker = on) as
  select
    b.id,
    b.household_id,
    b.name,
    case b.frequency
      when 'fortnightly' then b.amount_cents
      else round(public.reconcile_annual_cents(b.amount_cents, b.frequency, b.interval_count) / 26.0)::bigint
    end as contribution_cents,
    b.retired_on - 1 as target_date,
    b.created_at,
    b.updated_at
  from public.budget_line b
  join public.households h on h.id = b.household_id
  where b.line_group = 'temporary'
    and b.starts_on <= (now() at time zone h.timezone)::date;

comment on view public.temporary_item is 'Each started Temporary budget line as a fortnightly contribution with the last day it applies, for clients that do not read the Temporary group from budget_line. Writes go to the budget line. Under the budget_line policies.';

create function public.write_temporary_item()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_line public.budget_line;
begin
  if tg_op = 'DELETE' then
    delete from public.budget_line where id = old.id;
    return old;
  end if;

  if tg_op = 'INSERT' then
    insert into public.budget_line (
      id, household_id, line_group, name, amount_cents, frequency, starts_on, retired_on
    )
    select
      coalesce(new.id, gen_random_uuid()), new.household_id, 'temporary', new.name,
      new.contribution_cents, 'fortnightly',
      least((now() at time zone h.timezone)::date, new.target_date), new.target_date + 1
    from public.households h
    where h.id = new.household_id
    returning * into v_line;
    if not found then
      raise exception 'household not found' using errcode = 'insufficient_privilege';
    end if;
  else
    update public.budget_line b set
      name = new.name,
      starts_on = least(b.starts_on, new.target_date),
      retired_on = new.target_date + 1
      where b.id = old.id;
    if new.contribution_cents is distinct from old.contribution_cents then
      update public.budget_line b set
        amount_cents = new.contribution_cents,
        frequency = 'fortnightly',
        interval_count = null,
        foreign_currency = null,
        foreign_amount_cents = null
        where b.id = old.id;
    end if;
    select b.* into v_line from public.budget_line b where b.id = old.id;
    if not found then
      return null;
    end if;
  end if;

  new.id := v_line.id;
  new.created_at := v_line.created_at;
  new.updated_at := v_line.updated_at;
  return new;
end;
$$;
comment on function public.write_temporary_item() is 'Writes a temporary_item row to its budget line, as the caller. A new item is fortnightly from today; a changed contribution makes the line fortnightly.';

revoke execute on function public.write_temporary_item() from public;

create trigger write_temporary_item
  instead of insert or update or delete on public.temporary_item
  for each row execute function public.write_temporary_item();

-- The view runs as its reader.
grant execute on function public.reconcile_annual_cents(bigint, public.frequency, integer) to authenticated, service_role;

revoke all on public.temporary_item from anon, authenticated, service_role;
grant select, insert, update, delete on public.temporary_item to authenticated;
grant select on public.temporary_item to service_role;

-- ── Rules on an ended line ───────────────────────────────────────────────────
--
-- A Temporary line's rules end with it rather than being closed at a
-- retirement, so an ended line's rules leave the household's live rules here.

create function public.budget_line_has_ended(p_budget_line_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.budget_line b
    where b.id = p_budget_line_id
      and b.household_id in (select public.household_ids_for_current_user())
      and b.retired_on <= public.household_today(b.household_id)
  );
$$;
comment on function public.budget_line_has_ended(uuid) is 'Whether a budget line of the caller''s household has reached its end (retired_on) today.';

revoke execute on function public.budget_line_has_ended(uuid) from public;
grant execute on function public.budget_line_has_ended(uuid) to authenticated;

create or replace view public.current_spend_rules
with (security_invoker = on) as
  select
    r.id,
    r.household_id,
    r.target_kind,
    r.budget_line_id,
    r.allowance_member_id,
    r.created_at,
    v.version,
    v.valid_from,
    (select min(f.valid_from) from public.spend_rule_version f where f.rule_id = r.id) as first_valid_from,
    v.sort_order,
    v.description_pattern,
    v.description_match,
    v.up_category_ids,
    v.account_ids,
    v.amount_cents,
    v.amount_min_cents,
    v.amount_max_cents,
    v.text_pattern
  from public.spend_rule r
  join public.spend_rule_version v on v.rule_id = r.id and v.valid_until is null
  where r.budget_line_id is null or not public.budget_line_has_ended(r.budget_line_id);

comment on view public.current_spend_rules is 'Each spend rule in force now, with its current version''s conditions and order (sort_order ascending; first match wins) and first_valid_from, the earliest posting time it applies to. A rule whose budget line has ended is not in force. Under the spend_rule and spend_rule_version policies.';

create or replace function public.reorder_spend_rules(p_rule_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slots integer[];
  v_live uuid[];
  v_version public.spend_rule_version;
  v_index integer;
begin
  select array_agg(v.rule_id order by v.rule_id), array_agg(v.sort_order order by v.sort_order)
    into v_live, v_slots
    from public.spend_rule_version v
    join public.spend_rule r on r.id = v.rule_id
    where v.valid_until is null
      and (r.budget_line_id is null or not public.budget_line_has_ended(r.budget_line_id))
      and v.rule_id in (select public.visible_spend_rule_ids());

  if coalesce(v_live, '{}') <> coalesce((select array_agg(x order by x) from unnest(p_rule_ids) as x), '{}')
    or cardinality(p_rule_ids) <> (select count(distinct x) from unnest(p_rule_ids) as x)
  then
    raise exception 'spend_rule_order_mismatch' using errcode = 'check_violation';
  end if;

  for v_index in 1 .. coalesce(cardinality(p_rule_ids), 0) loop
    select v.* into v_version
      from public.spend_rule_version v
      where v.rule_id = p_rule_ids[v_index] and v.valid_until is null;

    if v_version.sort_order <> v_slots[v_index] then
      perform public.write_spend_rule_version(
        v_version.rule_id, now(), v_slots[v_index],
        v_version.description_pattern, v_version.description_match, v_version.up_category_ids,
        v_version.account_ids, v_version.amount_cents, v_version.amount_min_cents,
        v_version.amount_max_cents, v_version.text_pattern
      );
    end if;
  end loop;
end;
$$;

-- ── Implicit rules, retiring and the default ─────────────────────────────────

create or replace view public.item_spend_rules
with (security_invoker = on) as
  select
    b.id as budget_line_id,
    b.household_id,
    btrim(b.name) as description_pattern,
    b.amount_cents,
    (b.amount_cents * 9 + 9) / 10 as amount_min_cents,
    (b.amount_cents * 11) / 10 as amount_max_cents,
    b.destination_account_id as account_id,
    b.allowance_member_id,
    b.starts_on,
    b.retired_on
  from public.budget_line b
  where b.breakdown_id is null
    and not b.is_gift_line
    and b.line_group in ('needs', 'wants', 'discretionary', 'temporary')
    and btrim(b.name) <> ''
    and b.amount_cents > 0;

comment on view public.item_spend_rules is 'Each manual Needs, Wants, Discretionary or Temporary budget item''s implicit spend rule, derived from its current details and applying within its lifespan [starts_on, retired_on): the payee contains description_pattern (ignoring case), the absolute amount is within amount_min_cents..amount_max_cents (10% either side of amount_cents), and, when account_id is set, the spend is on that account. Implicit rules sit after the household''s explicit rules; among several matches the longest name wins, then the closest amount, then the lowest item id. Under the budget_line policy.';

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
  if v_line.breakdown_id is not null or v_line.is_gift_line then
    raise exception 'budget_line_derived' using errcode = 'check_violation';
  end if;
  if v_line.retired_on is not null
     and (v_line.line_group <> 'temporary' or p_on >= v_line.retired_on) then
    raise exception 'budget_line_retired' using errcode = 'check_violation';
  end if;
  if p_on <= v_line.starts_on then
    raise exception 'budget_line_retire_before_start' using errcode = 'check_violation';
  end if;

  return v_line;
end;
$$;

create or replace function public.write_household_default_budget_line(
  p_household_id uuid,
  p_from date,
  p_budget_line_id uuid
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_budget_line_id is not null and not exists (
    select 1 from public.budget_line b
    where b.id = p_budget_line_id
      and b.household_id = p_household_id
      and b.allowance_member_id is null
      and b.starts_on <= p_from
      and (b.retired_on is null or (b.line_group = 'temporary' and p_from < b.retired_on))
  ) then
    raise exception 'default_budget_line_invalid' using errcode = 'check_violation';
  end if;

  delete from public.household_default_budget_line d
    where d.household_id = p_household_id and d.valid_from >= p_from;

  insert into public.household_default_budget_line (household_id, valid_from, budget_line_id)
    values (p_household_id, p_from, p_budget_line_id);
end;
$$;

-- ── Changing a line from a date carries the end date ─────────────────────────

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

  insert into public.budget_line (
    household_id, line_group, name, amount_cents, frequency, interval_count, goal_id,
    destination_account_id, allowance_member_id, management_url, starts_on,
    foreign_currency, foreign_amount_cents, retired_on
  ) values (
    v_line.household_id, p_line_group, btrim(p_name), p_amount_cents, p_frequency,
    case when p_frequency in ('every_n_weeks', 'every_n_months') then p_interval_count end,
    v_goal_id, v_destination_account_id, v_allowance_member_id, v_management_url, v_on,
    v_foreign_currency, v_foreign_amount_cents, v_retired_on
  )
  returning id into v_new_id;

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

comment on function public.change_budget_line_from(uuid, date, public.budget_group, text, bigint, public.frequency, integer, jsonb) is 'Changes a manual budget line from local day p_change_on (default today) on: retires it that day and starts a replacement with the given group, name, amount and cadence. p_details sets the replacement''s goal_id, destination_account_id, allowance_member_id and management_url by key (JSON null clears one); an absent key keeps the old line''s value where the group and allowance allow it. foreign_currency and foreign_amount_cents, given together, price the replacement in another currency (both null: in AUD); with neither given the old line''s foreign price carries over only when p_amount_cents is unchanged. A replacement in Temporary ends on retired_on (exclusive), or on the old line''s end when that key is absent and the old line is Temporary. Each live rule is copied onto the replacement from that day, in the same place in the order, and the replacement takes over as the default where the line was. Returns the replacement''s id. Raises what retire_budget_line does, budget_line_change_details_invalid (an unknown key), budget_line_allowance_not_own (another member''s allowance), default_budget_line_invalid (drawing the default item from an allowance), allowance_overdrawn, and the budget_line checks.';

-- ── Planning mode carries the end date ───────────────────────────────────────

create or replace function public.commit_planning_changes(
  p_inflow_creates jsonb default '[]'::jsonb,
  p_inflow_updates jsonb default '{}'::jsonb,
  p_inflow_deletes uuid[] default '{}',
  p_budget_line_creates jsonb default '[]'::jsonb,
  p_budget_line_updates jsonb default '{}'::jsonb,
  p_budget_line_deletes uuid[] default '{}',
  p_savings_goal_creates jsonb default '[]'::jsonb,
  p_savings_goal_updates jsonb default '{}'::jsonb,
  p_savings_goal_deletes uuid[] default '{}'
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  -- Inflows -------------------------------------------------------------

  insert into public.inflows (
    id, household_id, member_id, name, type, schedule, amount_cents,
    hourly_rate_cents, hours_per_period, taxable, interval_count, starts_on,
    ends_on, attracts_super, pay_schedule, pay_interval_count,
    arrives_every_pay_period, paid_on, one_off_tax_treatment, years_of_service,
    is_joint, member_split_percent, pay_anchor_date
  )
  select
    (row_data ->> 'id')::uuid,
    (row_data ->> 'household_id')::uuid,
    nullif(row_data ->> 'member_id', '')::uuid,
    row_data ->> 'name',
    (row_data ->> 'type')::public.inflow_type,
    nullif(row_data ->> 'schedule', '')::public.frequency,
    nullif(row_data ->> 'amount_cents', '')::bigint,
    nullif(row_data ->> 'hourly_rate_cents', '')::bigint,
    nullif(row_data ->> 'hours_per_period', '')::numeric,
    coalesce((row_data ->> 'taxable')::boolean, true),
    nullif(row_data ->> 'interval_count', '')::integer,
    nullif(row_data ->> 'starts_on', '')::date,
    nullif(row_data ->> 'ends_on', '')::date,
    coalesce((row_data ->> 'attracts_super')::boolean, true),
    nullif(row_data ->> 'pay_schedule', '')::public.frequency,
    nullif(row_data ->> 'pay_interval_count', '')::integer,
    coalesce((row_data ->> 'arrives_every_pay_period')::boolean, true),
    nullif(row_data ->> 'paid_on', '')::date,
    nullif(row_data ->> 'one_off_tax_treatment', '')::public.one_off_tax_treatment,
    nullif(row_data ->> 'years_of_service', '')::integer,
    coalesce((row_data ->> 'is_joint')::boolean, false),
    nullif(row_data ->> 'member_split_percent', '')::integer,
    nullif(row_data ->> 'pay_anchor_date', '')::date
  from jsonb_array_elements(p_inflow_creates) as row_data;

  update public.inflows i set
    member_id = case when patch ? 'member_id'
      then nullif(patch ->> 'member_id', '')::uuid else i.member_id end,
    name = case when patch ? 'name' then patch ->> 'name' else i.name end,
    type = case when patch ? 'type'
      then (patch ->> 'type')::public.inflow_type else i.type end,
    schedule = case when patch ? 'schedule'
      then nullif(patch ->> 'schedule', '')::public.frequency else i.schedule end,
    amount_cents = case when patch ? 'amount_cents'
      then nullif(patch ->> 'amount_cents', '')::bigint else i.amount_cents end,
    hourly_rate_cents = case when patch ? 'hourly_rate_cents'
      then nullif(patch ->> 'hourly_rate_cents', '')::bigint else i.hourly_rate_cents end,
    hours_per_period = case when patch ? 'hours_per_period'
      then nullif(patch ->> 'hours_per_period', '')::numeric else i.hours_per_period end,
    taxable = case when patch ? 'taxable'
      then (patch ->> 'taxable')::boolean else i.taxable end,
    interval_count = case when patch ? 'interval_count'
      then nullif(patch ->> 'interval_count', '')::integer else i.interval_count end,
    starts_on = case when patch ? 'starts_on'
      then nullif(patch ->> 'starts_on', '')::date else i.starts_on end,
    ends_on = case when patch ? 'ends_on'
      then nullif(patch ->> 'ends_on', '')::date else i.ends_on end,
    attracts_super = case when patch ? 'attracts_super'
      then (patch ->> 'attracts_super')::boolean else i.attracts_super end,
    pay_schedule = case when patch ? 'pay_schedule'
      then nullif(patch ->> 'pay_schedule', '')::public.frequency else i.pay_schedule end,
    pay_interval_count = case when patch ? 'pay_interval_count'
      then nullif(patch ->> 'pay_interval_count', '')::integer else i.pay_interval_count end,
    arrives_every_pay_period = case when patch ? 'arrives_every_pay_period'
      then (patch ->> 'arrives_every_pay_period')::boolean else i.arrives_every_pay_period end,
    paid_on = case when patch ? 'paid_on'
      then nullif(patch ->> 'paid_on', '')::date else i.paid_on end,
    one_off_tax_treatment = case when patch ? 'one_off_tax_treatment'
      then nullif(patch ->> 'one_off_tax_treatment', '')::public.one_off_tax_treatment
      else i.one_off_tax_treatment end,
    years_of_service = case when patch ? 'years_of_service'
      then nullif(patch ->> 'years_of_service', '')::integer else i.years_of_service end,
    is_joint = case when patch ? 'is_joint'
      then (patch ->> 'is_joint')::boolean else i.is_joint end,
    member_split_percent = case when patch ? 'member_split_percent'
      then nullif(patch ->> 'member_split_percent', '')::integer else i.member_split_percent end,
    pay_anchor_date = case when patch ? 'pay_anchor_date'
      then nullif(patch ->> 'pay_anchor_date', '')::date else i.pay_anchor_date end
  from jsonb_each(p_inflow_updates) as u(row_id, patch)
  where i.id = u.row_id::uuid;

  delete from public.inflows where id = any(p_inflow_deletes);

  -- Budget lines ----------------------------------------------------------
  -- Planning mode never sandboxes a derived line (breakdown_id set or
  -- is_gift_line true) — the client disables editing those while active — but
  -- nothing here depends on that; a patch or create simply carries whatever
  -- columns the client sent. A create without a start date starts today; only a
  -- Temporary line may carry an end (guard_budget_line_retired_on); a
  -- delete of an item with counted spend is refused (budget_line_has_spend),
  -- failing the whole commit.

  insert into public.budget_line (
    id, household_id, line_group, name, amount_cents, frequency, goal_id,
    interval_count, destination_account_id, breakdown_id,
    gift_recipient_member_id, is_gift_line, management_url, allowance_member_id,
    starts_on, foreign_currency, foreign_amount_cents, retired_on
  )
  select
    (row_data ->> 'id')::uuid,
    (row_data ->> 'household_id')::uuid,
    (row_data ->> 'line_group')::public.budget_group,
    row_data ->> 'name',
    (row_data ->> 'amount_cents')::bigint,
    (row_data ->> 'frequency')::public.frequency,
    nullif(row_data ->> 'goal_id', '')::uuid,
    nullif(row_data ->> 'interval_count', '')::integer,
    nullif(row_data ->> 'destination_account_id', '')::uuid,
    nullif(row_data ->> 'breakdown_id', '')::uuid,
    nullif(row_data ->> 'gift_recipient_member_id', '')::uuid,
    coalesce((row_data ->> 'is_gift_line')::boolean, false),
    nullif(row_data ->> 'management_url', ''),
    nullif(row_data ->> 'allowance_member_id', '')::uuid,
    nullif(row_data ->> 'starts_on', '')::date,
    nullif(row_data ->> 'foreign_currency', ''),
    nullif(row_data ->> 'foreign_amount_cents', '')::bigint,
    nullif(row_data ->> 'retired_on', '')::date
  from jsonb_array_elements(p_budget_line_creates) as row_data;

  update public.budget_line b set
    line_group = case when patch ? 'line_group'
      then (patch ->> 'line_group')::public.budget_group else b.line_group end,
    name = case when patch ? 'name' then patch ->> 'name' else b.name end,
    -- A patch pricing the line in another currency carries the client's own
    -- conversion, which the database's replaces.
    amount_cents = case when patch ? 'amount_cents' and patch ->> 'foreign_currency' is null
      then nullif(patch ->> 'amount_cents', '')::bigint else b.amount_cents end,
    frequency = case when patch ? 'frequency'
      then (patch ->> 'frequency')::public.frequency else b.frequency end,
    goal_id = case when patch ? 'goal_id'
      then nullif(patch ->> 'goal_id', '')::uuid else b.goal_id end,
    interval_count = case when patch ? 'interval_count'
      then nullif(patch ->> 'interval_count', '')::integer else b.interval_count end,
    destination_account_id = case when patch ? 'destination_account_id'
      then nullif(patch ->> 'destination_account_id', '')::uuid else b.destination_account_id end,
    breakdown_id = case when patch ? 'breakdown_id'
      then nullif(patch ->> 'breakdown_id', '')::uuid else b.breakdown_id end,
    gift_recipient_member_id = case when patch ? 'gift_recipient_member_id'
      then nullif(patch ->> 'gift_recipient_member_id', '')::uuid else b.gift_recipient_member_id end,
    is_gift_line = case when patch ? 'is_gift_line'
      then (patch ->> 'is_gift_line')::boolean else b.is_gift_line end,
    management_url = case when patch ? 'management_url'
      then nullif(patch ->> 'management_url', '') else b.management_url end,
    allowance_member_id = case when patch ? 'allowance_member_id'
      then nullif(patch ->> 'allowance_member_id', '')::uuid else b.allowance_member_id end,
    starts_on = case when patch ? 'starts_on'
      then coalesce(nullif(patch ->> 'starts_on', '')::date, b.starts_on) else b.starts_on end,
    foreign_currency = case when patch ? 'foreign_currency'
      then nullif(patch ->> 'foreign_currency', '') else b.foreign_currency end,
    foreign_amount_cents = case when patch ? 'foreign_amount_cents'
      then nullif(patch ->> 'foreign_amount_cents', '')::bigint else b.foreign_amount_cents end,
    retired_on = case when patch ? 'retired_on'
      then nullif(patch ->> 'retired_on', '')::date else b.retired_on end
  from jsonb_each(p_budget_line_updates) as u(row_id, patch)
  where b.id = u.row_id::uuid;

  delete from public.budget_line where id = any(p_budget_line_deletes);

  -- Savings goals -----------------------------------------------------------

  insert into public.savings_goal (
    id, household_id, name, target_amount_cents, target_date,
    current_balance_cents, linked_account_id, annual_interest_bps,
    queue_position, planned_contribution_cents
  )
  select
    (row_data ->> 'id')::uuid,
    (row_data ->> 'household_id')::uuid,
    row_data ->> 'name',
    (row_data ->> 'target_amount_cents')::bigint,
    nullif(row_data ->> 'target_date', '')::date,
    coalesce((row_data ->> 'current_balance_cents')::bigint, 0),
    nullif(row_data ->> 'linked_account_id', '')::uuid,
    nullif(row_data ->> 'annual_interest_bps', '')::integer,
    nullif(row_data ->> 'queue_position', '')::integer,
    nullif(row_data ->> 'planned_contribution_cents', '')::bigint
  from jsonb_array_elements(p_savings_goal_creates) as row_data;

  update public.savings_goal g set
    name = case when patch ? 'name' then patch ->> 'name' else g.name end,
    target_amount_cents = case when patch ? 'target_amount_cents'
      then nullif(patch ->> 'target_amount_cents', '')::bigint else g.target_amount_cents end,
    target_date = case when patch ? 'target_date'
      then nullif(patch ->> 'target_date', '')::date else g.target_date end,
    current_balance_cents = case when patch ? 'current_balance_cents'
      then nullif(patch ->> 'current_balance_cents', '')::bigint else g.current_balance_cents end,
    linked_account_id = case when patch ? 'linked_account_id'
      then nullif(patch ->> 'linked_account_id', '')::uuid else g.linked_account_id end,
    annual_interest_bps = case when patch ? 'annual_interest_bps'
      then nullif(patch ->> 'annual_interest_bps', '')::integer else g.annual_interest_bps end,
    queue_position = case when patch ? 'queue_position'
      then nullif(patch ->> 'queue_position', '')::integer else g.queue_position end,
    planned_contribution_cents = case when patch ? 'planned_contribution_cents'
      then nullif(patch ->> 'planned_contribution_cents', '')::bigint else g.planned_contribution_cents end
  from jsonb_each(p_savings_goal_updates) as u(row_id, patch)
  where g.id = u.row_id::uuid;

  delete from public.savings_goal where id = any(p_savings_goal_deletes);
end;
$$;
