-- Up Maybuys: a savings goal and a Temporary budget line for each.
--
-- A Maybuy is an Up saver that puts money aside for one purchase in scheduled
-- instalments. `up-sync` hands each one to `sync_up_goals`, which keeps an
-- Up-managed goal for it carrying `maybuy_status`, `instalment_cents` and
-- `instalment_frequency`, with the day of its last instalment as `target_date`.
--
-- The budget line is derived from that goal by a trigger, so whatever happens to
-- the goal (a sync, a disconnect, a member leaving, a deletion) happens to the
-- line. While the instalments run there is one live line, `managed_by` `up` and
-- linked to the goal; when they stop the line ends and stays as history. Members
-- write neither, and no spending counts toward the line: an instalment is a
-- transfer into the saver, not a purchase.

create type public.maybuy_status as enum ('active', 'paused', 'saved');
create type public.maybuy_instalment_frequency as enum ('daily', 'weekly', 'fortnightly', 'monthly');

alter table public.savings_goal
  add column maybuy_status public.maybuy_status,
  add column instalment_cents bigint,
  add column instalment_frequency public.maybuy_instalment_frequency,
  add constraint savings_goal_maybuy check (
    case when maybuy_status is null
      then instalment_cents is null and instalment_frequency is null
      else managed_by is not null and instalment_cents is not null and instalment_cents > 0
        and instalment_frequency is not null
    end
  );

comment on column public.savings_goal.target_date is 'The day the goal aims to be reached by; null when unset. On an active Maybuy, the household day of its last instalment.';
comment on column public.savings_goal.maybuy_status is 'Where an Up Maybuy''s savings plan is up to: active (instalments running), paused, or saved (fully saved, not yet bought). Null on any goal that is not an Up-managed Maybuy.';
comment on column public.savings_goal.instalment_cents is 'What a Maybuy saves each instalment_frequency; null on any other goal.';
comment on column public.savings_goal.instalment_frequency is 'How often a Maybuy''s instalment is taken; null on any other goal.';

alter table public.budget_line
  add column managed_by public.ledger_source,
  add constraint budget_line_managed_by_up check (
    managed_by is null
    or (managed_by = 'up' and line_group = 'temporary'
      and destination_account_id is null and allowance_member_id is null)
  ),
  drop constraint budget_line_goal_group,
  add constraint budget_line_goal_group check (
    goal_id is null or line_group in ('savings', 'investments', 'temporary')
  );

comment on column public.budget_line.managed_by is 'The source that keeps the line (`up`, for a Maybuy''s instalments); null for a line the household manages. Members cannot change a managed line, and no spending counts toward it.';

-- ── Clearing and guarding the goal's fields ──────────────────────────────────

create or replace function public.guard_managed_savings_goal()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Only Up runs a Maybuy: a goal it hands back is an ordinary one.
  if tg_op <> 'DELETE' and new.managed_by is null then
    new.maybuy_status := null;
    new.instalment_cents := null;
    new.instalment_frequency := null;
  end if;

  -- Security definer functions and referential actions run as the owner.
  if current_user = 'authenticated' and (
    (tg_op = 'INSERT' and (new.managed_by is not null or new.owner_member_id is not null))
    or (tg_op = 'DELETE' and old.managed_by is not null)
    or (tg_op = 'UPDATE' and (
      (new.managed_by, new.owner_member_id) is distinct from (old.managed_by, old.owner_member_id)
      or (old.managed_by is not null and (
        new.household_id, new.name, new.target_amount_cents, new.target_date,
        new.current_balance_cents, new.linked_account_id,
        new.maybuy_status, new.instalment_cents, new.instalment_frequency
      ) is distinct from (
        old.household_id, old.name, old.target_amount_cents, old.target_date,
        old.current_balance_cents, old.linked_account_id,
        old.maybuy_status, old.instalment_cents, old.instalment_frequency
      ))
    ))
  ) then
    raise exception 'savings_goal_managed' using errcode = 'check_violation';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- ── Which requests read Maybuy goals ─────────────────────────────────────────

create function public.request_reads_maybuy_goals()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-client-info', ''
  ) like '%maybuy-goals%';
$$;
comment on function public.request_reads_maybuy_goals() is 'Whether this PostgREST request reads Maybuy goals: its X-Client-Info header names maybuy-goals.';

revoke execute on function public.request_reads_maybuy_goals() from public;
grant execute on function public.request_reads_maybuy_goals() to authenticated, service_role;

-- A client that does not know a Maybuy pays for itself would queue one with no
-- live line and project it from money its instalments already take.
create policy "maybuy goals need a client that reads them" on public.savings_goal
  as restrictive
  for select to authenticated
  using (maybuy_status is null or (select public.request_reads_maybuy_goals()));

-- ── What a member may change on a managed line ───────────────────────────────

create function public.guard_managed_budget_line()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'DELETE' then
    if old.managed_by is not null then
      raise exception 'budget_line_managed' using errcode = 'check_violation';
    end if;
    return old;
  end if;

  if new.managed_by is not null or (tg_op = 'UPDATE' and old.managed_by is not null) then
    raise exception 'budget_line_managed' using errcode = 'check_violation';
  end if;

  -- Up links a Temporary line to its goal, and one it has handed back keeps the link.
  if new.line_group = 'temporary' then
    new.goal_id := case
      when tg_op = 'UPDATE' and old.line_group = 'temporary' then old.goal_id
    end;
  end if;
  return new;
end;
$$;
comment on function public.guard_managed_budget_line() is 'Refuses (`budget_line_managed`) a member writing or deleting a line its source manages, or marking one managed. Members link no Temporary line to a goal, and change no link one has.';

create trigger guard_managed before insert or update or delete on public.budget_line
  for each row execute function public.guard_managed_budget_line();

create function public.refuse_line_funding_maybuy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.savings_goal g where g.id = new.goal_id and g.maybuy_status is not null
  ) then
    raise exception 'savings_goal_funded_by_up' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
comment on function public.refuse_line_funding_maybuy() is 'Refuses (`savings_goal_funded_by_up`) linking a household''s own line to a Maybuy goal, whose instalments are its only funding.';

create trigger refuse_line_funding_maybuy
  before insert or update of goal_id, managed_by on public.budget_line
  for each row when (new.goal_id is not null and new.managed_by is null)
  execute function public.refuse_line_funding_maybuy();

revoke execute on function public.guard_managed_budget_line() from public;
revoke execute on function public.refuse_line_funding_maybuy() from public;

-- ── The line of a Maybuy ─────────────────────────────────────────────────────

create function public.end_managed_budget_line(p_budget_line_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.budget_line b
  where b.id = p_budget_line_id
    and b.starts_on >= public.household_today(b.household_id)
    and not public.budget_line_has_counted_spend(b.id);

  update public.budget_line b
  set retired_on = greatest(public.household_today(b.household_id), b.starts_on + 1)
  where b.id = p_budget_line_id
    and b.retired_on > public.household_today(b.household_id);
end;
$$;
comment on function public.end_managed_budget_line(uuid) is 'Ends a Temporary line today, keeping the days it applied. One that began today is deleted, or ends tomorrow if spending has counted toward it.';
revoke execute on function public.end_managed_budget_line(uuid) from public;

create function public.keep_maybuy_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := public.household_today(new.household_id);
  v_name text;
  v_amount bigint;
  v_frequency public.frequency;
  v_live uuid;
begin
  if new.managed_by is null then
    update public.budget_line set managed_by = null
    where goal_id = new.id and managed_by is not null and retired_on > v_today;
    return null;
  end if;

  -- The instalments are the goal's only funding: a line it had as an ordinary
  -- goal is unlinked, and one Up once handed back gives way to the line below.
  if tg_op = 'UPDATE' and old.maybuy_status is null then
    perform public.end_managed_budget_line(b.id)
      from public.budget_line b
      where b.goal_id = new.id and b.managed_by is null and b.line_group = 'temporary';
    update public.budget_line set goal_id = null where goal_id = new.id and managed_by is null;
  end if;

  select b.id into v_live from public.budget_line b
  where b.goal_id = new.id and b.managed_by is not null and b.retired_on > v_today;

  if new.maybuy_status is distinct from 'active' or new.target_date is null or new.target_date < v_today then
    perform public.end_managed_budget_line(v_live);
    return null;
  end if;

  -- Household members see every line, so an individual Maybuy's never names it.
  v_name := case when new.owner_member_id is null then new.name else 'Maybuy instalments' end;
  -- Budget frequencies start at weekly.
  v_amount := new.instalment_cents * case new.instalment_frequency when 'daily' then 7 else 1 end;
  v_frequency := case new.instalment_frequency
    when 'daily' then 'weekly' else new.instalment_frequency::text
  end::public.frequency;

  if v_live is null then
    insert into public.budget_line (
      household_id, line_group, name, amount_cents, frequency, goal_id, managed_by, starts_on, retired_on
    ) values (
      new.household_id, 'temporary', v_name, v_amount, v_frequency, new.id, 'up', v_today, new.target_date + 1
    );
  else
    update public.budget_line b
    set name = v_name, amount_cents = v_amount, frequency = v_frequency, retired_on = new.target_date + 1
    where b.id = v_live
      and (b.name, b.amount_cents, b.frequency, b.retired_on)
        is distinct from (v_name, v_amount, v_frequency, new.target_date + 1);
  end if;
  return null;
end;
$$;
comment on function public.keep_maybuy_line() is 'Keeps the budget line of a Maybuy goal in step with it: one live managed Temporary line, from the day it is first seen to the last instalment, while the Maybuy is active; none while it is paused or once it is saved; and an ordinary Temporary line once Up hands the goal back.';
revoke execute on function public.keep_maybuy_line() from public;

create trigger keep_maybuy_line_on_insert after insert on public.savings_goal
  for each row when (new.maybuy_status is not null)
  execute function public.keep_maybuy_line();
create trigger keep_maybuy_line_on_update after update on public.savings_goal
  for each row when (old.maybuy_status is not null or new.maybuy_status is not null)
  execute function public.keep_maybuy_line();

create function public.end_unlinked_managed_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A household being deleted takes its lines with it.
  if exists (select 1 from public.households h where h.id = new.household_id) then
    perform public.end_managed_budget_line(new.id);
  end if;
  return null;
end;
$$;
comment on function public.end_unlinked_managed_line() is 'Ends a managed line whose goal is gone: deleted, or moved to another household.';
revoke execute on function public.end_unlinked_managed_line() from public;

create trigger end_unlinked_managed_line after update of goal_id on public.budget_line
  for each row when (new.managed_by is not null and old.goal_id is not null and new.goal_id is null)
  execute function public.end_unlinked_managed_line();

-- ── The sync ─────────────────────────────────────────────────────────────────

create function public.last_instalment_on(
  p_next_at timestamptz,
  p_frequency public.maybuy_instalment_frequency,
  p_remaining integer,
  p_created_at timestamptz,
  p_timezone text,
  p_today date
)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  -- An instalment due earlier than today has yet to be taken, so it is due today.
  v_next date := greatest((p_next_at at time zone p_timezone)::date, p_today);
  v_day integer := extract(day from v_next);
  v_month date;
begin
  if p_frequency <> 'monthly' then
    return v_next + (p_remaining - 1)
      * case p_frequency when 'daily' then 1 when 'weekly' then 7 else 14 end;
  end if;

  -- A plan begun on the 31st takes its instalment on the last day of a shorter
  -- month and returns to the 31st after it.
  if v_next + 1 = (date_trunc('month', v_next) + interval '1 month')::date then
    v_day := greatest(v_day, coalesce(extract(day from p_created_at at time zone p_timezone)::integer, 0));
  end if;
  v_month := (date_trunc('month', v_next) + make_interval(months => p_remaining - 1))::date;
  return least(v_month + v_day - 1, (v_month + interval '1 month')::date - 1);
end;
$$;
comment on function public.last_instalment_on(timestamptz, public.maybuy_instalment_frequency, integer, timestamptz, text, date) is 'The local day of the last of p_remaining instalments, the next of which is due at p_next_at.';
revoke execute on function public.last_instalment_on(timestamptz, public.maybuy_instalment_frequency, integer, timestamptz, text, date) from public;

drop function public.sync_up_goals(uuid, uuid, jsonb, text[]);
create function public.sync_up_goals(
  p_household_id uuid,
  p_owner_member_id uuid,
  p_targets jsonb,
  p_unread_external_ids text[],
  p_missing_external_ids text[] default '{}'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target record;
begin
  if not exists (
    select 1 from public.members m
    where m.household_id = p_household_id
      and m.up_connected_at is not null
      and (p_owner_member_id is null or m.id = p_owner_member_id)
  ) then
    return;
  end if;

  -- A goal already linked to the saver is taken over, keeping its lines, order,
  -- cap and rate. Of several, the member's own comes first, then a funded one,
  -- then the oldest; the rest stay as they are.
  update public.savings_goal g
  set managed_by = 'up'
  from (
    select distinct on (a.id) c.id
    from jsonb_to_recordset(p_targets) as t(external_id text)
    join public.accounts a
      on a.source = 'up' and a.external_id = t.external_id
      and a.household_id = p_household_id
      and a.owner_member_id is not distinct from p_owner_member_id
    join public.savings_goal c on c.linked_account_id = a.id
    where not exists (
      select 1 from public.savings_goal m
      where m.linked_account_id = a.id and m.managed_by is not null
    )
    order by
      a.id,
      c.owner_member_id is null,
      not exists (
        select 1 from public.budget_line b where b.goal_id = c.id and b.retired_on is null
      ),
      c.created_at,
      c.id
  ) adopted
  where g.id = adopted.id;

  for v_target in
    select
      a.id as account_id, a.household_id, a.owner_member_id, t.name, t.target_amount_cents,
      case
        when m.status is null then t.target_date
        when m.status = 'active' then public.last_instalment_on(
          m.next_instalment_at, m.instalment_frequency, m.instalments_remaining, m.created_at,
          h.timezone, public.household_today(a.household_id)
        )
      end as target_date,
      m.status as maybuy_status, m.instalment_cents, m.instalment_frequency
    from jsonb_to_recordset(p_targets)
      as t(external_id text, name text, target_amount_cents bigint, target_date date, maybuy jsonb)
    left join lateral jsonb_to_record(nullif(t.maybuy, 'null')) as m(
      status public.maybuy_status, instalment_cents bigint,
      instalment_frequency public.maybuy_instalment_frequency, instalments_remaining integer,
      next_instalment_at timestamptz, created_at timestamptz
    ) on true
    join public.accounts a
      on a.source = 'up' and a.external_id = t.external_id
      and a.household_id = p_household_id
      and a.owner_member_id is not distinct from p_owner_member_id
    join public.households h on h.id = a.household_id
  loop
    update public.savings_goal g
    set name = v_target.name,
        target_amount_cents = v_target.target_amount_cents,
        target_date = v_target.target_date,
        owner_member_id = v_target.owner_member_id,
        maybuy_status = v_target.maybuy_status,
        instalment_cents = v_target.instalment_cents,
        instalment_frequency = v_target.instalment_frequency
    where g.linked_account_id = v_target.account_id
      and g.managed_by = 'up'
      and (g.name, g.target_amount_cents, g.target_date, g.owner_member_id,
          g.maybuy_status, g.instalment_cents, g.instalment_frequency)
        is distinct from (v_target.name, v_target.target_amount_cents, v_target.target_date,
          v_target.owner_member_id, v_target.maybuy_status, v_target.instalment_cents,
          v_target.instalment_frequency);

    insert into public.savings_goal (
      household_id, name, target_amount_cents, target_date, linked_account_id,
      managed_by, owner_member_id, maybuy_status, instalment_cents, instalment_frequency
    ) values (
      v_target.household_id, v_target.name, v_target.target_amount_cents, v_target.target_date,
      v_target.account_id, 'up', v_target.owner_member_id, v_target.maybuy_status,
      v_target.instalment_cents, v_target.instalment_frequency
    )
    on conflict (linked_account_id) where managed_by is not null do nothing;
  end loop;

  if p_unread_external_ids is null then
    return;
  end if;

  delete from public.savings_goal g
  using public.accounts a
  where a.id = g.linked_account_id
    and g.managed_by = 'up'
    and g.household_id = p_household_id
    and a.owner_member_id is not distinct from p_owner_member_id
    and a.external_id <> all(p_unread_external_ids)
    and (g.maybuy_status is not null or a.external_id <> all(p_missing_external_ids))
    and not exists (
      select 1 from jsonb_to_recordset(p_targets) as t(external_id text)
      where t.external_id = a.external_id
    );
end;
$$;

comment on function public.sync_up_goals(uuid, uuid, jsonb, text[], text[]) is 'Keeps one goal per Up saver with a target and per Maybuy, over the savers one member owns individually or, with a null p_owner_member_id, the household''s joint ones. p_targets holds external_id (the saver''s Up account id), name, target_amount_cents and target_date for every such saver, and for a Maybuy a maybuy object: status, instalment_cents, instalment_frequency and, while active, instalments_remaining, next_instalment_at and created_at, which give its target date. A goal already linked to a saver becomes Up''s, an Up-managed goal takes Up''s details, and a saver with neither gets a goal. An Up-managed goal whose saver is not in p_targets is deleted, its own budget lines staying unlinked, unless its saver is in p_unread_external_ids (reported, but not readable) or, for any goal but a Maybuy''s, p_missing_external_ids (an account Up lists with no saver); a null p_unread_external_ids deletes nothing. Does nothing once no member in scope has Up connected.';

revoke execute on function public.sync_up_goals(uuid, uuid, jsonb, text[], text[]) from public;
grant execute on function public.sync_up_goals(uuid, uuid, jsonb, text[], text[]) to service_role;

-- ── No spending, rule, default, retirement or change on a managed line ───────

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
    and b.managed_by is null
    and b.line_group in ('needs', 'wants', 'discretionary', 'temporary')
    and btrim(b.name) <> ''
    and b.amount_cents > 0;

comment on view public.item_spend_rules is 'Each manual Needs, Wants, Discretionary or Temporary budget item''s implicit spend rule, derived from its current details and applying within its lifespan [starts_on, retired_on): the payee contains description_pattern (ignoring case), the absolute amount is within amount_min_cents..amount_max_cents (10% either side of amount_cents), and, when account_id is set, the spend is on that account. An item its source manages has none. Implicit rules sit after the household''s explicit rules; among several matches the longest name wins, then the closest amount, then the lowest item id. Under the budget_line policy.';

create or replace function public.assert_spend_target(
  p_household_id uuid,
  p_target_kind public.spend_target_kind,
  p_budget_line_id uuid,
  p_allowance_member_id uuid
)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_target_kind = 'allowance' and public.household_has_one_member(p_household_id) then
    raise exception 'allowance_sole_member' using errcode = 'check_violation';
  end if;

  if p_target_kind is null
    or (p_target_kind = 'budget_line' and (
      p_allowance_member_id is not null
      or not exists (
        select 1 from public.budget_line b
        where b.id = p_budget_line_id
          and b.household_id = p_household_id
          and b.managed_by is null
          and (b.allowance_member_id is null or b.allowance_member_id in (select public.current_member_ids()))
      )
    ))
    or (p_target_kind = 'allowance' and (
      p_budget_line_id is not null
      or p_allowance_member_id is null
      or p_allowance_member_id not in (select public.current_member_ids())
      or not exists (
        select 1 from public.member_allowance a
        where a.member_id = p_allowance_member_id and a.household_id = p_household_id
      )
    ))
    or (p_target_kind = 'not_budgeted' and (p_budget_line_id is not null or p_allowance_member_id is not null))
  then
    raise exception 'spend_target_invalid' using errcode = 'check_violation';
  end if;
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
      and b.managed_by is null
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
     and (v_line.line_group <> 'temporary' or p_on >= v_line.retired_on) then
    raise exception 'budget_line_retired' using errcode = 'check_violation';
  end if;
  if p_on <= v_line.starts_on then
    raise exception 'budget_line_retire_before_start' using errcode = 'check_violation';
  end if;

  return v_line;
end;
$$;
