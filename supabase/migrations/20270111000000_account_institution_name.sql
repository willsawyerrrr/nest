-- The bank an openfeed account comes from, which the clients show as its source.

alter table public.accounts add column institution_name text;
comment on column public.accounts.institution_name is 'The bank an openfeed account comes from; null for any other source, and until a sync has read it.';

-- Only a member sharing one bank is certain here; the hourly sync fills the rest.
update public.accounts a set institution_name = c.institution_names[1]
  from public.openfeed_connection c
  where a.source = 'openfeed'
    and a.owner_member_id = c.member_id
    and a.deleted_from_source_at is null
    and cardinality(c.institution_names) = 1;

-- Columns are named so the view never carries the sync's own state.
create or replace view public.accounts_with_balance
with (security_invoker = on) as
  select
    a.id,
    a.household_id,
    a.owner_member_id,
    a.name,
    a.type,
    a.source,
    a.external_id,
    a.currency,
    a.created_at,
    a.updated_at,
    a.exclude_from_net_worth,
    a.deleted_from_source_at,
    b.balance_cents,
    a.source_name,
    a.institution_name
  from public.accounts a
  join public.account_balance b
    on b.account_id = a.id and b.household_id = a.household_id;

create or replace function public.save_openfeed_accounts(
  p_member_id uuid,
  p_lease_id uuid,
  p_accounts jsonb,
  p_institution_names text[]
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  r jsonb;
  v_household_id uuid;
  v_account_id uuid;
begin
  perform 1 from public.openfeed_connection c
    where c.member_id = p_member_id and c.lease_id = p_lease_id
    for update;
  if not found then
    return false;
  end if;
  select m.household_id into v_household_id from public.members m where m.id = p_member_id;

  for r in select * from jsonb_array_elements(p_accounts)
  loop
    insert into public.accounts as a
      (household_id, owner_member_id, name, source_name, institution_name, type, source, external_id, currency)
    values (
      v_household_id,
      p_member_id,
      r ->> 'name',
      r ->> 'name',
      r ->> 'institution_name',
      (r ->> 'type')::public.account_type,
      'openfeed',
      r ->> 'external_id',
      r ->> 'currency'
    )
    on conflict (household_id, source, external_id) do update set
      name = case
        when a.name is distinct from a.source_name then a.name
        else excluded.name
      end,
      source_name = excluded.source_name,
      institution_name = coalesce(excluded.institution_name, a.institution_name),
      type = excluded.type,
      currency = excluded.currency
      where a.owner_member_id = p_member_id
    returning a.id into v_account_id;

    if v_account_id is not null and r ->> 'balance_cents' is not null then
      insert into public.account_balance (account_id, household_id, balance_cents)
        values (v_account_id, v_household_id, (r ->> 'balance_cents')::bigint)
      on conflict (account_id) do update set balance_cents = excluded.balance_cents;
    end if;
  end loop;

  if jsonb_array_length(p_accounts) > 0 then
    perform public.reconcile_source_accounts(
      v_household_id, p_member_id, 'openfeed',
      (select array_agg(e ->> 'external_id') from jsonb_array_elements(p_accounts) e)
    );
  end if;

  update public.openfeed_connection c set
    status = 'active',
    institution_names = p_institution_names,
    balances_unavailable = (
      select count(*) from jsonb_array_elements(p_accounts) e where e ->> 'balance_cents' is null
    ),
    last_synced_at = now(),
    lease_id = null,
    lease_expires_at = null
    where c.member_id = p_member_id;
  return true;
end;
$$;
comment on function public.save_openfeed_accounts(uuid, uuid, jsonb, text[])
  is 'Lands a complete read of the accounts a member shares and ends the sync, in one transaction. An account the member renamed keeps their name, its bank name going to `source_name`. An account with a null `balance_cents` keeps the balance it has, or has none; an account a co-member owns is left alone. Accounts absent from the read are reconciled away, except when it is empty. False, writing nothing, when the lease is lost.';
