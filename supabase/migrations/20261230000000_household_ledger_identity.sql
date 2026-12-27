-- Each household holds its own copy of a synced account.
--
-- A joint Up account's holders can belong to separate households. Each
-- household keeps its own row for the account, its transactions and its covers,
-- synced through its own members' tokens, so a source's id identifies a row
-- within a household. Within one household a joint account seen through several
-- members' tokens is one row.

alter table public.accounts
  drop constraint accounts_source_external_id_key,
  add constraint accounts_household_source_external_id_key
    unique (household_id, source, external_id);

alter table public.transactions
  drop constraint transactions_source_external_id_key,
  add constraint transactions_household_source_external_id_key
    unique (household_id, source, external_id);

alter table public.up_cover
  drop constraint up_cover_pkey,
  add constraint up_cover_pkey primary key (household_id, external_id);

create or replace function public.upsert_accounts(rows jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r jsonb;
  v_account_id uuid;
begin
  for r in select * from jsonb_array_elements(rows)
  loop
    insert into public.accounts
      (household_id, owner_member_id, name, type, source, external_id, currency)
    values (
      (r ->> 'household_id')::uuid,
      nullif(r ->> 'owner_member_id', '')::uuid,
      r ->> 'name',
      (r ->> 'type')::public.account_type,
      (r ->> 'source')::public.ledger_source,
      r ->> 'external_id',
      coalesce(r ->> 'currency', 'AUD')
    )
    on conflict (household_id, source, external_id) do update set
      owner_member_id = excluded.owner_member_id,
      name = excluded.name,
      type = excluded.type,
      currency = excluded.currency
    returning id into v_account_id;

    insert into public.account_balance (account_id, household_id, balance_cents)
    values (v_account_id, (r ->> 'household_id')::uuid, (r ->> 'balance_cents')::bigint)
    on conflict (account_id) do update set
      balance_cents = excluded.balance_cents;
  end loop;
end;
$$;

comment on function public.upsert_accounts(jsonb)
  is 'Upserts a batch of ledger accounts and their balances in one transaction: identity on (household_id, source, external_id), balance on account_id. Each input row carries its own source (''up'' or ''redbark'') as data rather than the function hardcoding one, so up-sync and redbark-sync share this single RPC. Another household''s copy of the same account is left as it is.';

create or replace function public.sync_up_transactions(p_household_id uuid, p_rows jsonb)
returns table (id uuid, inserted boolean)
language sql
security definer
set search_path = ''
as $$
  with upserted as (
    insert into public.transactions as t
      (household_id, account_id, member_id, posted_at, amount_cents, description,
       kind, status, source, external_id, external_category, external_parent_category,
       is_categorizable, transaction_type, deep_link_url, up_message, up_note,
       performing_customer_name, reviewed_at)
    select
      p_household_id,
      (r ->> 'account_id')::uuid,
      nullif(r ->> 'member_id', '')::uuid,
      (r ->> 'posted_at')::timestamptz,
      (r ->> 'amount_cents')::bigint,
      coalesce(r ->> 'description', ''),
      (r ->> 'kind')::public.transaction_kind,
      (r ->> 'status')::public.transaction_status,
      'up',
      r ->> 'external_id',
      r ->> 'external_category',
      r ->> 'external_parent_category',
      (r ->> 'is_categorizable')::boolean,
      r ->> 'transaction_type',
      r ->> 'deep_link_url',
      r ->> 'up_message',
      r ->> 'up_note',
      r ->> 'performing_customer_name',
      case when r ->> 'transaction_type' in ('Salary', 'Interest', 'Transfer') then now() end
    from jsonb_array_elements(p_rows) as r
    on conflict (household_id, source, external_id) do update set
      account_id = excluded.account_id,
      member_id = excluded.member_id,
      posted_at = excluded.posted_at,
      amount_cents = excluded.amount_cents,
      description = excluded.description,
      kind = excluded.kind,
      status = excluded.status,
      external_category = excluded.external_category,
      external_category_since = case
        when t.external_category is distinct from excluded.external_category then now()
        else t.external_category_since
      end,
      external_parent_category = excluded.external_parent_category,
      is_categorizable = excluded.is_categorizable,
      transaction_type = excluded.transaction_type,
      deep_link_url = excluded.deep_link_url,
      up_message = excluded.up_message,
      up_note = excluded.up_note,
      performing_customer_name = excluded.performing_customer_name
    returning t.id, t.amount_cents, t.xmax = 0 as inserted
  ),
  portions as (
    select
      gp.id,
      gp.transaction_id,
      abs(u.amount_cents) as total,
      case
        when sum(gp.amount_cents) over split = 0 then
          case when row_number() over largest = 1 then abs(u.amount_cents) else 0 end
        else gp.amount_cents * abs(u.amount_cents) / (sum(gp.amount_cents) over split)::bigint
      end as scaled,
      row_number() over largest as rank
    from public.gift_purchase gp
    join upserted u on u.id = gp.transaction_id
    window
      split as (partition by gp.transaction_id),
      largest as (partition by gp.transaction_id order by gp.amount_cents desc, gp.id)
  ),
  repriced as (
    update public.gift_purchase gp
      set amount_cents = s.amount_cents
      from (
        select p.id,
          p.scaled + case
            when p.rank = 1 then p.total - (sum(p.scaled) over (partition by p.transaction_id))::bigint
            else 0
          end as amount_cents
        from portions p
      ) s
      where gp.id = s.id
        and gp.amount_cents <> s.amount_cents
  )
  select u.id, u.inserted from upserted u;
$$;

create or replace function public.resolve_up_covers(p_account_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c record;
  v_transaction_id uuid;
  v_index integer;
  v_covered uuid[] := '{}';
  v_from text[] := '{}';
begin
  for c in
    select * from public.up_cover
    where account_id = p_account_id
    order by posted_at, external_id
  loop
    v_transaction_id := null;
    v_index := null;
    if c.amount_cents > 0 then
      select t.id into v_transaction_id
        from public.transactions t
        where t.account_id = p_account_id
          and t.kind = 'expense'
          and t.amount_cents = -c.amount_cents
          and t.posted_at <= c.posted_at
          and t.id <> all(v_covered)
        order by t.posted_at desc, t.id desc
        limit 1;
      if v_transaction_id is not null then
        v_covered := v_covered || v_transaction_id;
        v_from := v_from || c.from_external_account_id;
      end if;
    else
      select i into v_index
        from generate_subscripts(v_covered, 1) as i
        join public.transactions t on t.id = v_covered[i]
        where v_from[i] = c.from_external_account_id
          and t.amount_cents = c.amount_cents
        order by i desc
        limit 1;
      if v_index is not null then
        v_transaction_id := v_covered[v_index];
        v_covered := v_covered[:v_index - 1] || v_covered[v_index + 1:];
        v_from := v_from[:v_index - 1] || v_from[v_index + 1:];
      end if;
    end if;
    update public.up_cover
      set transaction_id = v_transaction_id
      where household_id = c.household_id
        and external_id = c.external_id
        and transaction_id is distinct from v_transaction_id;
  end loop;

  update public.transactions t
    set covered_from_account_id = null
    where t.account_id = p_account_id
      and t.covered_from_account_id is not null
      and t.id <> all(v_covered);

  update public.transactions t
    set covered_from_account_id = s.id
    from unnest(v_covered, v_from) as cover(transaction_id, from_external_account_id)
    join public.accounts s
      on s.source = 'up' and s.external_id = cover.from_external_account_id
    where t.id = cover.transaction_id
      and s.household_id = t.household_id
      and t.covered_from_account_id is distinct from s.id;
end;
$$;

create or replace function public.record_up_covers(p_household_id uuid, p_account_id uuid, p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.accounts a where a.id = p_account_id and a.household_id = p_household_id
  ) then
    return;
  end if;

  insert into public.up_cover
    (external_id, household_id, account_id, from_external_account_id, amount_cents, posted_at)
  select
    r ->> 'external_id',
    p_household_id,
    p_account_id,
    r ->> 'from_external_account_id',
    (r ->> 'amount_cents')::bigint,
    (r ->> 'posted_at')::timestamptz
  from jsonb_array_elements(p_rows) as r
  on conflict (household_id, external_id) do update set
    account_id = excluded.account_id,
    from_external_account_id = excluded.from_external_account_id,
    amount_cents = excluded.amount_cents,
    posted_at = excluded.posted_at;

  perform public.resolve_up_covers(p_account_id);
end;
$$;
