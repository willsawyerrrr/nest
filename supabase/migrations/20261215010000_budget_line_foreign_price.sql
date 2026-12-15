-- A manual budget line can be priced in another currency.
--
-- `foreign_currency` and `foreign_amount_cents` hold the price as charged
-- (US$27.50 is 'USD' and 2750); `amount_cents` stays the AUD figure every reader
-- uses, converted at the latest rate in `exchange_rate`. Every currency is held
-- in hundredths of its unit, whether or not it has a minor unit, so one
-- conversion serves them all.

-- ── exchange_rate: the latest daily rates ────────────────────────────────────

create table public.exchange_rate (
  currency text primary key check (currency ~ '^[A-Z]{3}$' and currency <> 'AUD'),
  units_per_aud numeric not null check (units_per_aud > 0),
  rate_on date not null
);

comment on table public.exchange_rate is 'The latest daily reference rate for each currency a budget line can be priced in, shared by every household. Written only by apply_exchange_rates.';
comment on column public.exchange_rate.units_per_aud is 'How many units of the currency one Australian dollar buys.';
comment on column public.exchange_rate.rate_on is 'The day the rate was published for.';

alter table public.exchange_rate enable row level security;

create policy "members read exchange rates" on public.exchange_rate
  for select to authenticated
  using (true);

grant select on public.exchange_rate to authenticated;

-- ── budget_line: the price as charged ────────────────────────────────────────

alter table public.budget_line
  add column foreign_currency text references public.exchange_rate (currency),
  add column foreign_amount_cents bigint,
  add constraint budget_line_foreign_price check (
    (foreign_currency is null) = (foreign_amount_cents is null)
    and (foreign_amount_cents is null or foreign_amount_cents >= 0)
    and (foreign_currency is null or (breakdown_id is null and not is_gift_line))
  );

create index on public.budget_line (foreign_currency);

comment on column public.budget_line.foreign_currency is 'The currency a manual line is priced in, when not AUD; set with foreign_amount_cents.';
comment on column public.budget_line.foreign_amount_cents is 'The price in hundredths of a unit of foreign_currency. amount_cents is its AUD conversion.';

create function public.foreign_to_aud_cents(p_amount_cents bigint, p_currency text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select round(p_amount_cents / r.units_per_aud)::bigint
  from public.exchange_rate r
  where r.currency = p_currency
$$;
comment on function public.foreign_to_aud_cents(bigint, text) is 'An amount in hundredths of a currency''s unit as AUD cents at the latest rate; null for a currency with no rate.';

revoke execute on function public.foreign_to_aud_cents(bigint, text) from public;

-- Runs before prevent_allowance_overdraw (triggers fire in name order), so the
-- overdraw guard reads the converted amount.
create function public.budget_line_price_foreign()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_converted bigint;
begin
  if new.foreign_currency is null then
    return new;
  end if;

  v_converted := public.foreign_to_aud_cents(new.foreign_amount_cents, new.foreign_currency);
  if tg_op = 'INSERT'
     or (new.foreign_currency, new.foreign_amount_cents)
        is distinct from (old.foreign_currency, old.foreign_amount_cents) then
    -- A currency with no rate is left to the foreign key to refuse.
    new.amount_cents := coalesce(v_converted, new.amount_cents, 0);
  elsif new.amount_cents is distinct from old.amount_cents
        and new.amount_cents is distinct from v_converted then
    new.foreign_currency := null;
    new.foreign_amount_cents := null;
  end if;
  return new;
end;
$$;
comment on function public.budget_line_price_foreign() is 'BEFORE INSERT/UPDATE on budget_line: converts a foreign price to amount_cents when it is set or changed. Writing a different AUD amount alone makes the line an AUD one.';

revoke execute on function public.budget_line_price_foreign() from public;

create trigger budget_line_price_foreign
  before insert or update on public.budget_line
  for each row execute function public.budget_line_price_foreign();

-- The guard fires on the columns a statement sets, so it names the foreign
-- price, which moves amount_cents without the statement setting it.
drop trigger prevent_allowance_overdraw on public.budget_line;
create trigger prevent_allowance_overdraw
  before insert or update of
    amount_cents, frequency, interval_count, allowance_member_id, foreign_currency, foreign_amount_cents
  on public.budget_line
  for each row
  when (new.allowance_member_id is not null)
  execute function public.prevent_allowance_overdraw_by_line();

-- ── Refreshing the rates ─────────────────────────────────────────────────────

create function public.apply_exchange_rates(p_rates jsonb, p_rate_on date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line record;
  v_repriced integer := 0;
begin
  insert into public.exchange_rate as e (currency, units_per_aud, rate_on)
  select r.key, r.value::numeric, p_rate_on
  from jsonb_each_text(p_rates) r
  on conflict (currency) do update set
    units_per_aud = excluded.units_per_aud,
    rate_on = excluded.rate_on
  where e.rate_on <= excluded.rate_on;

  for v_line in
    select b.id, public.foreign_to_aud_cents(b.foreign_amount_cents, b.foreign_currency) as converted
    from public.budget_line b
    where b.foreign_currency is not null
      and (b.retired_on is null or b.retired_on > public.household_today(b.household_id))
  loop
    begin
      update public.budget_line b set amount_cents = v_line.converted
        where b.id = v_line.id and b.amount_cents <> v_line.converted;
      if found then
        v_repriced := v_repriced + 1;
      end if;
    exception when check_violation then
      -- The allowance cannot cover the new figure: the line keeps its last one.
      raise warning 'budget line % not repriced: %', v_line.id, sqlerrm;
    end;
  end loop;
  return v_repriced;
end;
$$;
comment on function public.apply_exchange_rates(jsonb, date) is 'Stores a day''s rates (currency code to units per AUD) and reprices every budget line in another currency that has not retired, returning how many moved. A line whose allowance cannot cover its new figure keeps its last one. An older day never replaces a newer one.';

revoke execute on function public.apply_exchange_rates(jsonb, date) from public, anon, authenticated;
grant execute on function public.apply_exchange_rates(jsonb, date) to service_role;

-- ── Changing a line from a date carries the foreign price ────────────────────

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
  v_rules jsonb;
  v_rule record;
  v_new_id uuid;
  v_new_rule_id uuid;
begin
  if jsonb_typeof(v_details) <> 'object' or exists (
    select 1 from jsonb_object_keys(v_details) k
    where k not in ('goal_id', 'destination_account_id', 'allowance_member_id', 'management_url',
      'foreign_currency', 'foreign_amount_cents')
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
    foreign_currency, foreign_amount_cents
  ) values (
    v_line.household_id, p_line_group, btrim(p_name), p_amount_cents, p_frequency,
    case when p_frequency in ('every_n_weeks', 'every_n_months') then p_interval_count end,
    v_goal_id, v_destination_account_id, v_allowance_member_id, v_management_url, v_on,
    v_foreign_currency, v_foreign_amount_cents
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

comment on function public.change_budget_line_from(uuid, date, public.budget_group, text, bigint, public.frequency, integer, jsonb) is 'Changes a manual budget line from local day p_change_on (default today) on: retires it that day and starts a replacement with the given group, name, amount and cadence. p_details sets the replacement''s goal_id, destination_account_id, allowance_member_id and management_url by key (JSON null clears one); an absent key keeps the old line''s value where the group and allowance allow it. foreign_currency and foreign_amount_cents, given together, price the replacement in another currency (both null: in AUD); with neither given the old line''s foreign price carries over only when p_amount_cents is unchanged. Each live rule is copied onto the replacement from that day, in the same place in the order, and the replacement takes over as the default where the line was. Returns the replacement''s id. Raises what retire_budget_line does, budget_line_change_details_invalid (an unknown key), budget_line_allowance_not_own (another member''s allowance), default_budget_line_invalid (drawing the default item from an allowance), allowance_overdrawn, and the budget_line checks.';

-- ── Planning mode carries the foreign price ──────────────────────────────────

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
  -- columns the client sent. A create without a start date starts today; a
  -- delete of an item with counted spend is refused (budget_line_has_spend),
  -- failing the whole commit.

  insert into public.budget_line (
    id, household_id, line_group, name, amount_cents, frequency, goal_id,
    interval_count, destination_account_id, breakdown_id,
    gift_recipient_member_id, is_gift_line, management_url, allowance_member_id,
    starts_on, foreign_currency, foreign_amount_cents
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
    nullif(row_data ->> 'foreign_amount_cents', '')::bigint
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
      then nullif(patch ->> 'foreign_amount_cents', '')::bigint else b.foreign_amount_cents end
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

-- ── Schedule ─────────────────────────────────────────────────────────────────
--
-- POSTs to `exchange-rate-sync` every six hours, catching each working day's
-- rates within hours of publication. It authenticates with up-sync's Vault
-- secrets: the same service-role key, and the URL of the function's sibling. As
-- with up-sync, absent extensions or secrets leave it unscheduled.

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net;

    if exists (select 1 from cron.job where jobname = 'exchange-rate-sync') then
      perform cron.unschedule('exchange-rate-sync');
    end if;

    if exists (select 1 from vault.decrypted_secrets where name = 'up_sync_cron_url')
       and exists (select 1 from vault.decrypted_secrets where name = 'up_sync_cron_key') then
      perform cron.schedule(
        'exchange-rate-sync',
        '25 */6 * * *',
        $cron$
        select net.http_post(
          url := (select regexp_replace(decrypted_secret, '/up-sync/?$', '/exchange-rate-sync') from vault.decrypted_secrets where name = 'up_sync_cron_url'),
          headers := jsonb_build_object(
            'Authorization',
            'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'up_sync_cron_key'),
            'Content-Type', 'application/json'
          ),
          body := '{}'::jsonb
        )
        $cron$
      );
    end if;
  end if;
end $$;
