-- Payee reads behind setting up where spending counts.
--
-- A payee is a transaction's description as Up shows it, compared trimmed and
-- ignoring case: the same test a rule's "payee is" condition makes
-- (`spend_rule_version.description_match = 'equals'`), so a rule written from a
-- payee catches exactly that payee's transactions.
--
-- `payee_spend` groups the spend the caller can see by payee and by where it
-- counts, for the setup screen that sends each payee to a target.
-- `payee_spend_choices` counts the member choices made for given payees, for
-- prompting on a payee never placed before and suggesting a rule once members
-- keep sending a payee to one target. Both are SECURITY INVOKER: they read
-- through `spend_resolution` (which masks a co-member's private targets) and the
-- `transactions` and `transaction_allocation` policies (which hide a co-member's
-- private accounts, hidden gift purchases, and allowance choices), so a payee
-- placed by a co-member's allowance rule or choice reads as their allowance,
-- unnamed, or not at all.

create function public.payee_spend(p_start date, p_end date default null)
returns table (
  payee text,
  description text,
  target_kind public.spend_target_kind,
  budget_line_id uuid,
  allowance_member_id uuid,
  reason public.spend_resolution_reason,
  spent_cents bigint,
  transaction_count integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    lower(btrim(t.description)),
    (array_agg(btrim(t.description) order by t.posted_at desc))[1],
    r.target_kind,
    r.budget_line_id,
    r.allowance_member_id,
    r.reason,
    sum(r.amount_cents)::bigint,
    count(distinct r.transaction_id)::integer
  from public.spend_resolution(p_start, p_end) as r
  join public.transactions t on t.id = r.transaction_id
  where btrim(t.description) <> ''
  group by lower(btrim(t.description)), r.target_kind, r.budget_line_id, r.allowance_member_id, r.reason;
$$;

comment on function public.payee_spend(date, date) is 'The spend the caller can see posted on local days p_start..p_end (open-ended when null), per payee (the trimmed, lower-cased description) and per target and reason it counts toward: its net spend, its transaction count, and the payee as most recently shown. A target private to a co-member reads as their allowance, unnamed.';

revoke execute on function public.payee_spend(date, date) from public;
grant execute on function public.payee_spend(date, date) to authenticated;

create function public.payee_spend_choices(p_payees text[])
returns table (
  payee text,
  target_kind public.spend_target_kind,
  budget_line_id uuid,
  allowance_member_id uuid,
  choice_count integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    lower(btrim(t.description)),
    a.target_kind,
    a.budget_line_id,
    a.allowance_member_id,
    count(distinct t.id)::integer
  from public.transaction_allocation a
  join public.transactions t on t.id = a.transaction_id
  where a.origin in ('member_choice', 'confirmed_suggestion')
    and lower(btrim(t.description)) in (select lower(btrim(p)) from unnest(p_payees) as p)
  group by lower(btrim(t.description)), a.target_kind, a.budget_line_id, a.allowance_member_id;
$$;

comment on function public.payee_spend_choices(text[]) is 'How many visible transactions of each of p_payees (compared trimmed, ignoring case) a member sent to each target by hand or by confirming a suggestion. A co-member''s allowance choices are not counted.';

revoke execute on function public.payee_spend_choices(text[]) from public;
grant execute on function public.payee_spend_choices(text[]) to authenticated;
