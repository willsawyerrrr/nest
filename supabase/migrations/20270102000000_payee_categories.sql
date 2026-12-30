-- The Up categories a payee's transactions hold, which the transaction-review
-- prompt ranks to suggest likely ones.
--
-- A payee is a transaction's description compared trimmed and ignoring case,
-- as in `payee_spend`. Counted per account, so the caller can leave out a
-- co-member's individual accounts, and without transactions a gift purchase
-- links, which are withheld from the gift's recipient.

create function public.payee_categories(p_household_id uuid, p_payees text[])
returns table (
  payee text,
  account_id uuid,
  external_category text,
  uses integer,
  last_used_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select lower(btrim(t.description)), t.account_id, t.external_category,
    count(*)::integer, max(t.posted_at)
  from public.transactions t
  where t.household_id = p_household_id
    and t.source = 'up'
    and lower(btrim(t.description)) in (select lower(btrim(p)) from unnest(p_payees) as p)
    and t.external_category is not null
    and t.category_flagged_wrong_at is null
    and not exists (select 1 from public.gift_purchase g where g.transaction_id = t.id)
  group by 1, 2, 3;
$$;

comment on function public.payee_categories(uuid, text[]) is 'How many Up transactions of each of p_payees (compared trimmed, ignoring case) hold each Up category, and when it was last used, per account. Leaves out a transaction flagged as wrongly categorised and one a gift purchase links. Ranks the categories a transaction-review prompt suggests. Invoker rights: reads under service_role''s existing select grants.';

revoke execute on function public.payee_categories(uuid, text[]) from public, anon, authenticated;
grant execute on function public.payee_categories(uuid, text[]) to service_role;
