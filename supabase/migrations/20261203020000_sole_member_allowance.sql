-- A household with one member budgets with plain items, not an allowance.
--
-- An allowance is a private spending envelope for each partner. A household's
-- only member has no one to keep it private from, so their allowance becomes
-- ordinary Discretionary items (`convert_sole_member_allowance`):
--
-- - every line drawn from it becomes an ordinary item, a live one funded from
--   the allowance's account so it routes where the allowance did;
-- - the undrawn remainder becomes a manual Discretionary item named after the
--   allowance ("<name>’s allowance"), on its cadence and funding account, from
--   the household's first day of spend so past fortnights keep their plan
--   (skipped when nothing is left undrawn);
-- - rules and member choices aimed at the allowance move to that item, or to
--   Not budgeted when there is none;
-- - the allowance drops to zero and remembers the item
--   (`member_allowance.remainder_budget_line_id`).
--
-- Uncaught spend on a member's own account counted toward their allowance by
-- default. It counts toward the allowance's remainder item instead, within the
-- item's lifespan, while no one else had joined the household when it was
-- posted; otherwise, in a household with one member, toward the default item or
-- Not budgeted, as any other account's spend does. A household's spend history
-- therefore reads the same before and after the conversion, with the item in
-- the allowance's place.
--
-- The conversion runs for every household with one member now, and from
-- `leave_household` for the household left behind and the leaver's new one.
-- While a household has one member, its database refuses an allowance with the
-- fixed `allowance_sole_member` check violation: drawing a line from it, a rule
-- or choice aimed at it, and setting its amount above zero. When a second
-- member joins nothing converts back: both members have zero allowances, and
-- the converted items stay ordinary shared items.

-- ── The item an allowance's remainder became ─────────────────────────────────

alter table public.member_allowance
  add column remainder_budget_line_id uuid,
  add constraint member_allowance_remainder_budget_line_fkey
    foreign key (remainder_budget_line_id, household_id)
    references public.budget_line (id, household_id)
    on delete set null (remainder_budget_line_id)
    deferrable initially immediate;
create index on public.member_allowance (remainder_budget_line_id, household_id);

comment on column public.member_allowance.remainder_budget_line_id is 'The ordinary Discretionary item the allowance''s undrawn remainder became when its household had one member. Uncaught spend on the member''s own accounts counts toward it, within its lifespan, while no one else had joined the household when the spend was posted.';

-- ── Whether a household has one member ───────────────────────────────────────

create function public.household_has_one_member(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select count(*) = 1 from public.members m where m.household_id = p_household_id;
$$;

comment on function public.household_has_one_member(uuid) is 'Whether the household has exactly one member, who then has no use for an allowance.';

revoke execute on function public.household_has_one_member(uuid) from public, anon, authenticated;

-- ── Guards: no allowance while a household has one member ────────────────────
--
-- Named to fire before the overdraw guards, so a draw in a household with one
-- member is refused for that rather than as an overdraw of its zero allowance.
-- A move between households (`leave_household`) changes no guarded column.

create function public.refuse_sole_member_allowance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.household_has_one_member(new.household_id) then
    raise exception 'allowance_sole_member' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

comment on function public.refuse_sole_member_allowance() is 'Refuses (allowance_sole_member) a write that uses an allowance in a household with one member.';

revoke execute on function public.refuse_sole_member_allowance() from public, anon, authenticated;

create trigger allowance_sole_member
  before insert or update of allowance_member_id on public.budget_line
  for each row
  when (new.allowance_member_id is not null)
  execute function public.refuse_sole_member_allowance();

create trigger allowance_sole_member
  before update of amount_cents on public.member_allowance
  for each row
  when (new.amount_cents > 0)
  execute function public.refuse_sole_member_allowance();

create trigger allowance_sole_member
  before insert or update of target_kind, allowance_member_id on public.spend_rule
  for each row
  when (new.target_kind = 'allowance')
  execute function public.refuse_sole_member_allowance();

create trigger allowance_sole_member
  before insert or update of target_kind, allowance_member_id on public.transaction_allocation
  for each row
  when (new.target_kind = 'allowance')
  execute function public.refuse_sole_member_allowance();

-- The spend-target check refuses the allowance first, so a preview refuses it
-- too, with the same code.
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

-- ── convert_sole_member_allowance ────────────────────────────────────────────

create function public.convert_sole_member_allowance(p_household_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.members;
  v_allowance public.member_allowance;
  v_remaining bigint;
  v_amount bigint;
  v_item uuid;
  v_target uuid;
begin
  if not public.household_has_one_member(p_household_id) then
    return null;
  end if;

  select * into v_member from public.members m where m.household_id = p_household_id;
  select * into v_allowance
    from public.member_allowance a
    where a.member_id = v_member.id and a.household_id = p_household_id
    for update;
  if not found then
    return null;
  end if;

  -- What the live drawn lines leave of the allowance, on its own cadence.
  v_remaining := greatest(
    public.reconcile_annual_cents(v_allowance.amount_cents, v_allowance.frequency, v_allowance.interval_count)
      - coalesce((
        select sum(public.reconcile_annual_cents(b.amount_cents, b.frequency, b.interval_count))
        from public.budget_line b
        where b.allowance_member_id = v_member.id
          and b.household_id = p_household_id
          and b.retired_on is null
      ), 0),
    0
  );
  v_amount := case v_allowance.frequency
    when 'every_n_weeks' then floor(v_remaining::numeric * v_allowance.interval_count / 52 + 0.5)
    when 'every_n_months' then floor(v_remaining::numeric * v_allowance.interval_count / 12 + 0.5)
    else floor(v_remaining::numeric / case v_allowance.frequency
      when 'weekly' then 52
      when 'fortnightly' then 26
      when 'monthly' then 12
      when 'quarterly' then 4
      when 'biannual' then 2
      else 1
    end + 0.5)
  end::bigint;

  if v_amount > 0 then
    insert into public.budget_line (
      household_id, line_group, name, amount_cents, frequency, interval_count,
      destination_account_id, starts_on
    ) values (
      p_household_id, 'discretionary', v_member.name || '’s allowance', v_amount,
      v_allowance.frequency,
      case when v_allowance.frequency in ('every_n_weeks', 'every_n_months') then v_allowance.interval_count end,
      v_allowance.destination_account_id,
      least(
        public.household_today(p_household_id),
        (select min((t.posted_at at time zone h.timezone)::date)
          from public.transactions t
          join public.households h on h.id = t.household_id
          where t.household_id = p_household_id),
        (select min(b.starts_on) from public.budget_line b
          where b.allowance_member_id = v_member.id and b.household_id = p_household_id)
      )
    )
    returning id into v_item;
  end if;

  -- Spend aimed at the allowance follows its remainder: the new item, else an
  -- earlier conversion's item still live, else Not budgeted.
  v_target := coalesce(v_item, (
    select b.id from public.budget_line b
    where b.id = v_allowance.remainder_budget_line_id and b.retired_on is null
  ));

  update public.spend_rule
    set target_kind = case when v_target is null then 'not_budgeted' else 'budget_line' end::public.spend_target_kind,
        budget_line_id = v_target,
        allowance_member_id = null
    where household_id = p_household_id and target_kind = 'allowance';

  update public.transaction_allocation
    set target_kind = case when v_target is null then 'not_budgeted' else 'budget_line' end::public.spend_target_kind,
        budget_line_id = v_target,
        allowance_member_id = null
    where household_id = p_household_id and target_kind = 'allowance';

  update public.budget_line
    set allowance_member_id = null,
        destination_account_id = case when retired_on is null then v_allowance.destination_account_id end
    where allowance_member_id = v_member.id and household_id = p_household_id;

  update public.member_allowance
    set amount_cents = 0,
        remainder_budget_line_id = coalesce(v_item, remainder_budget_line_id)
    where member_id = v_member.id and household_id = p_household_id;

  return v_item;
end;
$$;

comment on function public.convert_sole_member_allowance(uuid) is 'In a household with one member, turns the member''s allowance into ordinary Discretionary items: drawn lines become ordinary (live ones funded from the allowance''s account), the undrawn remainder becomes an item named after the allowance on its cadence and account from the household''s first day of spend, rules and choices aimed at the allowance move to that item (or a live one from an earlier conversion, else Not budgeted), and the allowance drops to zero. Returns the new item''s id, or null when nothing was left undrawn or the household has more than one member.';

revoke execute on function public.convert_sole_member_allowance(uuid) from public, anon, authenticated;

-- ── Uncaught spend on the member's own account ───────────────────────────────
--
-- The default for spend on a member's own account is the remainder item of
-- their allowance while it is live and no one else had joined the household at
-- posting; else, in a household with one member, the default item or Not
-- budgeted; else their allowance.

create or replace function public.household_spend_resolution(
  p_household_id uuid,
  p_visible_only boolean,
  p_start date default null,
  p_end date default null,
  p_transaction_ids uuid[] default null
)
returns table (
  transaction_id uuid,
  posted_at timestamptz,
  status public.transaction_status,
  target_kind public.spend_target_kind,
  budget_line_id uuid,
  allowance_member_id uuid,
  amount_cents bigint,
  reason public.spend_resolution_reason,
  rule_id uuid,
  rule_version integer
)
language sql
stable
security definer
set search_path = ''
as $$
  with spend as (
    select
      t.id, t.household_id, t.account_id, t.posted_at, t.status, -t.amount_cents as spend_cents,
      t.description, t.external_category, t.up_message, t.up_note, t.notes,
      coalesce(t.covered_from_account_id, t.account_id) as rule_account_id,
      a.owner_member_id, (t.posted_at at time zone h.timezone)::date as posted_on,
      case when not exists (
        select 1 from public.members m
        where m.household_id = t.household_id and m.id <> a.owner_member_id and m.created_at <= t.posted_at
      ) then ma.remainder_budget_line_id end as remainder_budget_line_id,
      public.household_has_one_member(t.household_id) as has_one_member
    from public.transactions t
    join public.households h on h.id = t.household_id
    join public.accounts a on a.id = t.account_id
    left join public.member_allowance ma
      on ma.member_id = a.owner_member_id and ma.household_id = t.household_id
    where t.household_id = p_household_id
      and (not p_visible_only or (
        t.account_id in (select public.visible_balance_account_ids())
        and t.id not in (select public.hidden_gift_transaction_ids_for_current_member())
      ))
      and t.kind <> 'transfer'
      and (t.external_category is not null or t.kind = 'expense')
      and (p_start is null or (t.posted_at at time zone h.timezone)::date >= p_start)
      and (p_end is null or (t.posted_at at time zone h.timezone)::date <= p_end)
      and (p_transaction_ids is null or t.id = any(p_transaction_ids))
  )
  select
    s.id, s.posted_at, s.status, al.target_kind, al.budget_line_id, al.allowance_member_id, al.amount_cents,
    al.origin::text::public.spend_resolution_reason, null::uuid, null::integer
  from spend s
  join public.transaction_allocation al on al.transaction_id = s.id and al.origin <> 'suggestion'
  union all
  select s.id, s.posted_at, s.status, f.target_kind, f.budget_line_id, f.allowance_member_id, s.spend_cents,
    f.reason, f.rule_id, f.rule_version
  from spend s
  cross join lateral (
    select * from (
      (
        select r.target_kind, r.budget_line_id, r.allowance_member_id,
          'rule'::public.spend_resolution_reason as reason, v.rule_id, v.version as rule_version, 1 as layer
        from public.spend_rule_version v
        join public.spend_rule r on r.id = v.rule_id
        left join public.budget_line b on b.id = r.budget_line_id
        where v.household_id = s.household_id
          and v.valid_from <= s.posted_at
          and (v.valid_until is null or s.posted_at < v.valid_until)
          and (b.id is null or (b.starts_on <= s.posted_on and (b.retired_on is null or s.posted_on < b.retired_on)))
          and (v.description_pattern is null or case v.description_match
            when 'equals' then lower(btrim(s.description)) = lower(v.description_pattern)
            else strpos(lower(s.description), lower(v.description_pattern)) > 0
          end)
          and (v.up_category_ids is null or s.external_category = any(v.up_category_ids))
          and (v.account_ids is null or s.rule_account_id = any(v.account_ids))
          and (v.amount_cents is null or abs(s.spend_cents) = v.amount_cents)
          and (v.amount_min_cents is null or abs(s.spend_cents) >= v.amount_min_cents)
          and (v.amount_max_cents is null or abs(s.spend_cents) <= v.amount_max_cents)
          and (v.text_pattern is null
            or strpos(lower(coalesce(s.up_message, '')), lower(v.text_pattern)) > 0
            or strpos(lower(coalesce(s.up_note, '')), lower(v.text_pattern)) > 0
            or strpos(lower(coalesce(s.notes, '')), lower(v.text_pattern)) > 0)
        order by v.sort_order, r.created_at, r.id
        limit 1
      )
      union all
      (
        select 'budget_line'::public.spend_target_kind, i.budget_line_id, null::uuid,
          'item_details'::public.spend_resolution_reason, null::uuid, null::integer, 2
        from public.item_spend_rules i
        where i.household_id = s.household_id
          and i.starts_on <= s.posted_on and (i.retired_on is null or s.posted_on < i.retired_on)
          and strpos(lower(s.description), lower(i.description_pattern)) > 0
          and abs(s.spend_cents) between i.amount_min_cents and i.amount_max_cents
          and (i.account_id is null or s.rule_account_id = i.account_id)
        order by char_length(i.description_pattern) desc,
          abs(abs(s.spend_cents) - i.amount_cents), i.budget_line_id
        limit 1
      )
      union all
      select al.target_kind, al.budget_line_id, al.allowance_member_id,
        'suggestion'::public.spend_resolution_reason, null, null, 3
      from public.transaction_allocation al
      left join public.budget_line b on b.id = al.budget_line_id
      where al.transaction_id = s.id and al.origin = 'suggestion'
        and (b.id is null or (b.starts_on <= s.posted_on and (b.retired_on is null or s.posted_on < b.retired_on)))
      union all
      select
        case
          when r.id is not null then 'budget_line'
          when s.owner_member_id is not null and not s.has_one_member then 'allowance'
          when d.budget_line_id is not null then 'budget_line'
          else 'not_budgeted'
        end::public.spend_target_kind,
        case
          when r.id is not null then r.id
          when s.owner_member_id is null or s.has_one_member then d.budget_line_id
        end,
        case when r.id is null and not s.has_one_member then s.owner_member_id end,
        'default'::public.spend_resolution_reason, null, null, 4
      from (
        select b.id as budget_line_id
        from (select public.household_default_budget_line_on(s.household_id, s.posted_on) as id) as dl
        left join public.budget_line b on b.id = dl.id
          and b.starts_on <= s.posted_on and (b.retired_on is null or s.posted_on < b.retired_on)
      ) as d
      left join public.budget_line r on r.id = s.remainder_budget_line_id
        and r.starts_on <= s.posted_on and (r.retired_on is null or s.posted_on < r.retired_on)
    ) as candidate
    order by candidate.layer
    limit 1
  ) as f
  where not exists (
    select 1 from public.transaction_allocation al
    where al.transaction_id = s.id and al.origin <> 'suggestion'
  );
$$;

revoke execute on function public.household_spend_resolution(uuid, boolean, date, date, uuid[]) from public;

comment on function public.spend_resolution(date, date, uuid[]) is 'Where each spend transaction the caller can see counts, one row per allocation, and why: a member choice or confirmed suggestion, the rule and version that matched at its posting time, a budget item''s own details (item_details: payee contains its name, amount within 10%, on its funding account if set), an unconfirmed suggestion, or the default in force on its local posting day (spend on a member''s own account: their allowance''s remainder item while no one else had joined, else their allowance, or in a household with one member the default item). A rule, item''s details, suggestion or default counts toward a budget line only within its lifespan. Optionally narrowed to local posting dates p_start..p_end and to p_transaction_ids. A target private to a co-member reads as their allowance, unnamed.';

-- ── leave_household converts both households' allowances ─────────────────────

create or replace function public.leave_household()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me public.members;
  v_old uuid;
  v_new uuid;
  v_other uuid;
  v_remaining integer;
  v_old_pay_account uuid;
  v_accounts uuid[];
  v_txns uuid[];
  v_lines uuid[];
  v_rules uuid[];
  v_documents uuid[];
  v_inflows uuid[];
  v_payslips uuid[];
  v_deductions uuid[];
  v_grants uuid[];
  v_recipient uuid;
  v_external uuid;
  v_files jsonb;
  v_inflow public.inflows;
  v_primary_amount bigint;
  v_leaver_amount bigint;
begin
  if (select auth.uid()) is null then
    raise exception 'must be authenticated';
  end if;

  select * into v_me
  from public.members
  where user_id = (select auth.uid())
  order by created_at, id
  limit 1;
  if not found then
    raise exception 'not_a_member' using errcode = 'check_violation';
  end if;
  v_old := v_me.household_id;

  -- Serialise leaves from one household so its last member can never leave it empty.
  select pay_account_id into v_old_pay_account
  from public.households where id = v_old for update;

  select count(*) - 1 into v_remaining from public.members where household_id = v_old;
  if v_remaining = 0 then
    raise exception 'household_sole_member' using errcode = 'check_violation';
  end if;
  if v_remaining = 1 then
    select id into v_other from public.members where household_id = v_old and id <> v_me.id;
  end if;

  set constraints all deferred;

  insert into public.households (name, timezone)
  select v_me.name || '''s household', h.timezone
  from public.households h where h.id = v_old
  returning id into v_new;

  -- ── What moves ──
  -- Own accounts, plus a super account no co-member's super profile links.
  v_accounts := array(
    select a.id from public.accounts a
    where a.household_id = v_old
      and (
        a.owner_member_id = v_me.id
        or (
          a.owner_member_id is null
          and exists (
            select 1 from public.super_profile sp
            where sp.linked_account_id = a.id and sp.member_id = v_me.id
          )
          and not exists (
            select 1 from public.super_profile sp
            where sp.linked_account_id = a.id and sp.member_id <> v_me.id
          )
        )
      )
  );
  v_txns := array(
    select t.id from public.transactions t
    where t.household_id = v_old and t.account_id = any(v_accounts)
  );
  v_lines := array(
    select b.id from public.budget_line b
    where b.household_id = v_old and b.allowance_member_id = v_me.id
  );
  v_rules := array(
    select r.id from public.spend_rule r
    where r.household_id = v_old
      and (r.allowance_member_id = v_me.id or r.budget_line_id = any(v_lines))
  );
  -- A broker document moves when only the member's trades read from it.
  v_documents := array(
    select d.id from public.trade_document d
    where d.household_id = v_old
      and exists (select 1 from public.trade t where t.document_id = d.id and t.member_id = v_me.id)
      and not exists (select 1 from public.trade t where t.document_id = d.id and t.member_id <> v_me.id)
  );

  -- ── The member's gift recipient becomes an ordinary one ──
  -- The household keeps its plans and purchases for the member, now under an
  -- external recipient of the same name; a recipient nothing names is dropped.
  select id into v_recipient
  from public.gift_recipient where household_id = v_old and member_id = v_me.id;
  if v_recipient is not null then
    if exists (select 1 from public.gift_budget where recipient_id = v_recipient)
       or exists (select 1 from public.gift_purchase where recipient_id = v_recipient) then
      insert into public.gift_recipient (household_id, name)
      values (v_old, v_me.name)
      returning id into v_external;
      update public.gift_budget set recipient_id = v_external where recipient_id = v_recipient;
      update public.gift_purchase set recipient_id = v_external where recipient_id = v_recipient;
    end if;
    delete from public.gift_recipient where id = v_recipient;
  end if;

  -- ── Joint inflows are split by the shares they are assessed in ──
  -- Joint income is split only in a two-member household. Each partner keeps
  -- their share as their own inflow: the member's moves with them, the other
  -- member's stays. A share of nothing leaves no inflow behind.
  if v_remaining = 1 then
    for v_inflow in
      select * from public.inflows where household_id = v_old and is_joint
    loop
      v_primary_amount := round(v_inflow.amount_cents * v_inflow.member_split_percent / 100.0)::bigint;
      v_leaver_amount := case
        when v_inflow.member_id = v_me.id then v_primary_amount
        else v_inflow.amount_cents - v_primary_amount
      end;

      if v_leaver_amount = v_inflow.amount_cents then
        update public.inflows
        set is_joint = false, member_split_percent = null, member_id = v_me.id
        where id = v_inflow.id;
      elsif v_leaver_amount = 0 then
        update public.inflows
        set is_joint = false, member_split_percent = null, member_id = v_other
        where id = v_inflow.id;
      else
        insert into public.inflows
        select * from jsonb_populate_record(
          null::public.inflows,
          to_jsonb(v_inflow) || jsonb_build_object(
            'id', gen_random_uuid(),
            'household_id', v_new,
            'member_id', v_me.id,
            'amount_cents', v_leaver_amount,
            'is_joint', false,
            'member_split_percent', null,
            'created_at', now(),
            'updated_at', now()
          )
        );
        update public.inflows
        set is_joint = false, member_split_percent = null, member_id = v_other,
            amount_cents = v_inflow.amount_cents - v_leaver_amount
        where id = v_inflow.id;
      end if;
    end loop;
  end if;

  -- ── The member ──
  update public.members set household_id = v_new where id = v_me.id;

  -- ── Income, tax, and super ──
  v_inflows := array(
    select id from public.inflows where household_id = v_old and member_id = v_me.id
  );
  update public.inflows set household_id = v_new where id = any(v_inflows);
  update public.tax_profile set household_id = v_new where household_id = v_old and member_id = v_me.id;
  update public.help_debt set household_id = v_new where household_id = v_old and member_id = v_me.id;

  update public.super_profile
  set household_id = v_new,
      linked_account_id = case when linked_account_id = any(v_accounts) then linked_account_id end
  where household_id = v_old and member_id = v_me.id;
  update public.super_profile set linked_account_id = null
  where household_id = v_old and linked_account_id = any(v_accounts);

  update public.super_contribution
  set household_id = v_new,
      contributor_member_id = case when contributor_member_id = v_me.id then v_me.id end
  where household_id = v_old and member_id = v_me.id;
  update public.super_contribution set contributor_member_id = null
  where household_id = v_old and contributor_member_id = v_me.id;

  -- ── Payslips ──
  v_payslips := array(
    select id from public.payslip where household_id = v_old and member_id = v_me.id
  );
  v_files := coalesce((
    select jsonb_agg(jsonb_build_object(
      'bucket', 'payslips', 'from', file_path,
      'to', v_new::text || substr(file_path, length(v_old::text) + 1)))
    from public.payslip
    where id = any(v_payslips) and file_path like v_old::text || '/%'
  ), '[]'::jsonb);
  update public.payslip
  set household_id = v_new,
      file_path = case
        when file_path like v_old::text || '/%'
          then v_new::text || substr(file_path, length(v_old::text) + 1)
        else file_path
      end
  where id = any(v_payslips);
  update public.payslip_line
  set household_id = v_new,
      source_inflow_id = case when source_inflow_id = any(v_inflows) then source_inflow_id end
  where household_id = v_old and payslip_id = any(v_payslips);
  update public.payslip_line set source_inflow_id = null
  where household_id = v_old and source_inflow_id = any(v_inflows);

  -- ── Deductions ──
  v_deductions := array(
    select id from public.deduction where household_id = v_old and member_id = v_me.id
  );
  v_files := v_files || coalesce((
    select jsonb_agg(jsonb_build_object(
      'bucket', 'receipts', 'from', storage_path,
      'to', v_new::text || substr(storage_path, length(v_old::text) + 1)))
    from public.deduction_receipt
    where deduction_id = any(v_deductions) and storage_path like v_old::text || '/%'
  ), '[]'::jsonb);
  update public.deduction_group set household_id = v_new
  where household_id = v_old and member_id = v_me.id;
  update public.deduction
  set household_id = v_new,
      transaction_id = case when transaction_id = any(v_txns) then transaction_id end
  where id = any(v_deductions);
  update public.deduction set transaction_id = null
  where household_id = v_old and transaction_id = any(v_txns);
  update public.deduction_receipt
  set household_id = v_new,
      storage_path = case
        when storage_path like v_old::text || '/%'
          then v_new::text || substr(storage_path, length(v_old::text) + 1)
        else storage_path
      end
  where deduction_id = any(v_deductions);

  -- ── Equity and investments ──
  v_grants := array(
    select id from public.equity_grant where household_id = v_old and member_id = v_me.id
  );
  update public.equity_grant set household_id = v_new where id = any(v_grants);
  update public.equity_exercise set household_id = v_new where household_id = v_old and grant_id = any(v_grants);
  update public.equity_sale set household_id = v_new where household_id = v_old and grant_id = any(v_grants);

  v_files := v_files || coalesce((
    select jsonb_agg(jsonb_build_object(
      'bucket', 'receipts', 'from', storage_path,
      'to', v_new::text || substr(storage_path, length(v_old::text) + 1)))
    from public.trade_document
    where id = any(v_documents) and storage_path like v_old::text || '/%'
  ), '[]'::jsonb);
  update public.trade_document
  set household_id = v_new,
      storage_path = case
        when storage_path like v_old::text || '/%'
          then v_new::text || substr(storage_path, length(v_old::text) + 1)
        else storage_path
      end
  where id = any(v_documents);
  update public.trade
  set household_id = v_new,
      document_id = case when document_id = any(v_documents) then document_id end
  where household_id = v_old and member_id = v_me.id;

  -- ── Accounts and their ledger ──
  update public.accounts set household_id = v_new where id = any(v_accounts);
  update public.account_balance set household_id = v_new where account_id = any(v_accounts);

  update public.transactions
  set household_id = v_new,
      category_id = null,
      member_id = case when member_id = v_me.id then v_me.id end,
      reviewed_by_member_id = case when reviewed_by_member_id = v_me.id then v_me.id end,
      category_flagged_wrong_by_member_id =
        case when category_flagged_wrong_by_member_id = v_me.id then v_me.id end,
      covered_from_account_id =
        case when covered_from_account_id = any(v_accounts) then covered_from_account_id end
  where id = any(v_txns);
  update public.transactions
  set member_id = case when member_id = v_me.id then null else member_id end,
      reviewed_by_member_id =
        case when reviewed_by_member_id = v_me.id then null else reviewed_by_member_id end,
      category_flagged_wrong_by_member_id = case
        when category_flagged_wrong_by_member_id = v_me.id then null
        else category_flagged_wrong_by_member_id
      end,
      covered_from_account_id = case
        when covered_from_account_id = any(v_accounts) then null
        else covered_from_account_id
      end
  where household_id = v_old
    and (
      member_id = v_me.id
      or reviewed_by_member_id = v_me.id
      or category_flagged_wrong_by_member_id = v_me.id
      or covered_from_account_id = any(v_accounts)
    );

  update public.up_cover
  set household_id = v_new,
      transaction_id = case when transaction_id = any(v_txns) then transaction_id end
  where account_id = any(v_accounts);
  update public.up_cover set transaction_id = null
  where household_id = v_old and transaction_id = any(v_txns);

  update public.gift_purchase set transaction_id = null
  where household_id = v_old and transaction_id = any(v_txns);
  delete from public.gift_transaction_dismissal
  where household_id = v_old and transaction_id = any(v_txns);

  -- The shared plan stops routing money to the member's accounts.
  delete from public.pay_split where household_id = v_old and account_id = any(v_accounts);
  update public.savings_goal set linked_account_id = null
  where household_id = v_old and linked_account_id = any(v_accounts);
  update public.budget_line set destination_account_id = null
  where household_id = v_old and destination_account_id = any(v_accounts);
  update public.member_allowance set destination_account_id = null
  where household_id = v_old and member_id <> v_me.id and destination_account_id = any(v_accounts);
  if v_old_pay_account = any(v_accounts) then
    update public.households set pay_account_id = null where id = v_old;
    update public.households set pay_account_id = v_old_pay_account where id = v_new;
  end if;

  -- ── The member's allowance, its items, and its rules ──
  update public.member_allowance
  set household_id = v_new,
      destination_account_id =
        case when destination_account_id = any(v_accounts) then destination_account_id end,
      remainder_budget_line_id = null
  where household_id = v_old and member_id = v_me.id;
  update public.budget_line set household_id = v_new where id = any(v_lines);
  update public.household_default_budget_line set budget_line_id = null
  where household_id = v_old and budget_line_id = any(v_lines);
  update public.spend_rule set household_id = v_new where id = any(v_rules);
  update public.spend_rule_version set household_id = v_new where rule_id = any(v_rules);

  -- Spend placed across the boundary is discarded with the rest of its
  -- transaction's set: a moved transaction counted toward a shared item, or a
  -- shared transaction counted toward the member's allowance or items.
  delete from public.transaction_allocation a
  where a.household_id = v_old
    and (a.transaction_id = any(v_txns)) <> (
      (a.target_kind = 'allowance' and a.allowance_member_id = v_me.id)
      or (a.target_kind = 'budget_line' and a.budget_line_id = any(v_lines))
      or (a.target_kind = 'not_budgeted' and a.transaction_id = any(v_txns))
    );
  update public.transaction_allocation
  set household_id = v_new,
      member_id = case when member_id = v_me.id then v_me.id end
  where household_id = v_old and transaction_id = any(v_txns);
  update public.transaction_allocation set member_id = null
  where household_id = v_old and member_id = v_me.id;

  -- ── Devices, notifications, and connections ──
  update public.notification_preference set household_id = v_new
  where household_id = v_old and member_id = v_me.id;
  update public.notification_log set household_id = v_new
  where household_id = v_old and member_id = v_me.id;
  update public.push_subscription set household_id = v_new
  where household_id = v_old and member_id = v_me.id;
  update public.apns_device set household_id = v_new
  where household_id = v_old and member_id = v_me.id;
  update public.redbark_connection set household_id = v_new
  where household_id = v_old and member_id = v_me.id;

  -- ── Shared rows stop naming the member ──
  update public.wishlist_item set member_id = null
  where household_id = v_old and member_id = v_me.id;
  update public.share_grant set created_by_member_id = null
  where household_id = v_old and created_by_member_id = v_me.id;

  -- ── A household left with one member budgets without an allowance ──
  if v_remaining = 1 then
    perform public.convert_sole_member_allowance(v_old);
  end if;
  perform public.convert_sole_member_allowance(v_new);

  -- ── The new household's own gift recipient, and both households' derived lines ──
  insert into public.gift_recipient (household_id, member_id, name)
  values (v_new, v_me.id, v_me.name);
  perform public.reconcile_derived_lines(v_old);
  perform public.reconcile_derived_lines(v_new);

  set constraints all immediate;

  return jsonb_build_object('household_id', v_new, 'files', v_files);
end;
$$;

comment on function public.leave_household() is 'Moves the calling member and everything they own into a new household of their own, leaving the shared plan with the household they left, and turns the allowance of each household left with one member into ordinary items (convert_sole_member_allowance). Refuses the household''s only member (household_sole_member). Returns the new household id and the stored files whose keys moved to its prefix, for the caller to relocate in Storage.';

-- ── Existing households with one member ──────────────────────────────────────

do $$
declare
  v_household_id uuid;
begin
  for v_household_id in
    select m.household_id from public.members m group by m.household_id having count(*) = 1
  loop
    perform public.convert_sole_member_allowance(v_household_id);
  end loop;
end $$;
