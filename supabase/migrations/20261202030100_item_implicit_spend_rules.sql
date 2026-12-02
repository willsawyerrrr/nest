-- Budget items catch their own spending.
--
-- Every active manual item in Needs, Wants or Discretionary (not derived from a
-- breakdown or the gift tables) carries an implicit rule from its own details:
-- the payee (description) contains the item's name, ignoring case; the
-- absolute amount is within 10% of the item's per-occurrence `amount_cents`,
-- inclusive; and, when the item has a funding account
-- (`destination_account_id`), the spend is on that account or covered from it
-- (`covered_from_account_id`), as an explicit rule's account condition tests.
-- Nothing is stored or versioned: `item_spend_rules` derives the rules from the
-- items as they are, and a rule applies only within its item's lifespan.
--
-- Resolution, first that applies: a member's choice or confirmed suggestion;
-- the household's explicit rules; an item's implicit rule (reason
-- `item_details`); an unconfirmed suggestion; the default. Where several items'
-- implicit rules match, the longest name wins, then the amount closest to the
-- spend, then the lowest item id.
--
-- An implicit rule for an item drawn from an allowance is private exactly as an
-- explicit rule targeting it is: `spend_resolution` reads it to a co-member as
-- that member's allowance, unnamed, and the view's `budget_line` policy hides
-- it from them.

-- ── item_spend_rules: each item's implicit rule ────────────────────────────────

create view public.item_spend_rules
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
    and b.line_group in ('needs', 'wants', 'discretionary')
    and btrim(b.name) <> ''
    and b.amount_cents > 0;

comment on view public.item_spend_rules is 'Each manual Needs, Wants or Discretionary budget item''s implicit spend rule, derived from its current details and applying within its lifespan [starts_on, retired_on): the payee contains description_pattern (ignoring case), the absolute amount is within amount_min_cents..amount_max_cents (10% either side of amount_cents), and, when account_id is set, the spend is on that account. Implicit rules sit after the household''s explicit rules; among several matches the longest name wins, then the closest amount, then the lowest item id. Under the budget_line policy.';

grant select on public.item_spend_rules to authenticated;

-- ── household_spend_resolution, with the implicit tier ─────────────────────────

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
      a.owner_member_id, (t.posted_at at time zone h.timezone)::date as posted_on
    from public.transactions t
    join public.households h on h.id = t.household_id
    join public.accounts a on a.id = t.account_id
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
          when s.owner_member_id is not null then 'allowance'
          when d.budget_line_id is not null then 'budget_line'
          else 'not_budgeted'
        end::public.spend_target_kind,
        case when s.owner_member_id is null then d.budget_line_id end,
        s.owner_member_id,
        'default'::public.spend_resolution_reason, null, null, 4
      from (
        select b.id as budget_line_id
        from (select public.household_default_budget_line_on(s.household_id, s.posted_on) as id) as dl
        left join public.budget_line b on b.id = dl.id
          and b.starts_on <= s.posted_on and (b.retired_on is null or s.posted_on < b.retired_on)
      ) as d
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

comment on function public.spend_resolution(date, date, uuid[]) is 'Where each spend transaction the caller can see counts, one row per allocation, and why: a member choice or confirmed suggestion, the rule and version that matched at its posting time, a budget item''s own details (item_details: payee contains its name, amount within 10%, on its funding account if set), an unconfirmed suggestion, or the default in force on its local posting day. A rule, item''s details, suggestion or default counts toward a budget line only within its lifespan. Optionally narrowed to local posting dates p_start..p_end and to p_transaction_ids. A target private to a co-member reads as their allowance, unnamed.';

comment on function public.budget_lines_with_counted_spend() is 'The caller''s visible budget lines that any spend in the household has ever counted toward (by member choice, rule, the item''s own details, suggestion or default): these can be retired but not deleted.';
