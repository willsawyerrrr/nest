-- Spending covered from a saver counts, in spend rules, as coming from that saver.
--
-- Up covers a purchase on a spending account (a 2Up joint account, say) from one
-- of the member's savers with a `Transfer` on the spending account described
-- `Cover from <saver>`, naming the saver as its `transferAccount`, and a mirror
-- `Cover to <spending>` on the saver; `Undo Cover from <saver>` reverses it. A
-- cover is not a transaction in Nest (`isAutomaticTransfer` in
-- `up-sync/map.ts`), and Up gives no link from a cover to the purchase it
-- covers.
--
-- up-sync and up-webhook record each spending-side cover and undo in `up_cover`
-- (`record_up_covers`), and `resolve_up_covers` pairs them with purchases,
-- setting `transactions.covered_from_account_id`. Resolution replays an
-- account's covers in order, so it is idempotent and order-independent: a cover
-- read again, or read before its purchase lands, resolves the same once both
-- are present. Spend rule account conditions test
-- `coalesce(covered_from_account_id, account_id)`; defaults and visibility keep
-- the real account.
--
-- The covers already read were never stored, so every Up spending account's
-- next ledger pass re-reads from the backfill start.

-- ── The covered purchase ──────────────────────────────────────────────────────

alter table public.transactions
  add column covered_from_account_id uuid,
  add constraint transactions_covered_from_account_fkey
    foreign key (covered_from_account_id, household_id)
    references public.accounts (id, household_id) on delete set null (covered_from_account_id);

comment on column public.transactions.covered_from_account_id is 'The saver Up covered this purchase from, resolved from `up_cover`; null when uncovered or the cover was undone. A spend rule''s account condition matches the purchase as though it came from this account. Written only by `resolve_up_covers`.';

create index transactions_covered_from_account_id_idx
  on public.transactions (covered_from_account_id)
  where covered_from_account_id is not null;

-- ── Up's covers ───────────────────────────────────────────────────────────────

create table public.up_cover (
  external_id text primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  account_id uuid not null,
  from_external_account_id text not null,
  amount_cents bigint not null,
  posted_at timestamptz not null,
  transaction_id uuid,
  constraint up_cover_account_fkey
    foreign key (account_id, household_id)
    references public.accounts (id, household_id) on delete cascade,
  constraint up_cover_transaction_fkey
    foreign key (transaction_id, household_id)
    references public.transactions (id, household_id) on delete set null (transaction_id),
  constraint up_cover_amount_nonzero check (amount_cents <> 0)
);

comment on table public.up_cover is 'Up''s covers and undone covers on a spending account, never landed as transactions, read by `resolve_up_covers`. Service-role only.';
comment on column public.up_cover.external_id is 'The Up id of the cover (`Cover from <saver>`) or undo (`Undo Cover from <saver>`) on the spending account.';
comment on column public.up_cover.account_id is 'The spending account the cover moved money into (or, undone, out of).';
comment on column public.up_cover.from_external_account_id is 'The Up id of the saver, Up''s `transferAccount`; resolved to a local account when the saver is synced.';
comment on column public.up_cover.amount_cents is 'As Up signs it on the spending account: positive for a cover, negative for an undo.';
comment on column public.up_cover.posted_at is 'Up''s `createdAt`.';
comment on column public.up_cover.transaction_id is 'The purchase `resolve_up_covers` paired this with: the one covered, or the one an undo uncovered; null when none matched.';

create index up_cover_account_id_idx on public.up_cover (account_id, posted_at);
create index up_cover_transaction_id_idx on public.up_cover (transaction_id) where transaction_id is not null;

alter table public.up_cover enable row level security;
revoke all on public.up_cover from anon, authenticated, service_role;

-- ── Pairing covers with purchases ─────────────────────────────────────────────

create function public.resolve_up_covers(p_account_id uuid)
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
      where external_id = c.external_id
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

comment on function public.resolve_up_covers(uuid) is 'Pairs a spending account''s Up covers with its purchases and sets each purchase''s `covered_from_account_id`. Replays the covers oldest first: a cover takes the newest expense of the equal and opposite amount created at or before it that no earlier cover holds; an undo releases the newest cover of its amount from its saver. Idempotent.';

revoke execute on function public.resolve_up_covers(uuid) from public;

create function public.record_up_covers(p_household_id uuid, p_account_id uuid, p_rows jsonb)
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

  insert into public.up_cover as c
    (external_id, household_id, account_id, from_external_account_id, amount_cents, posted_at)
  select
    r ->> 'external_id',
    p_household_id,
    p_account_id,
    r ->> 'from_external_account_id',
    (r ->> 'amount_cents')::bigint,
    (r ->> 'posted_at')::timestamptz
  from jsonb_array_elements(p_rows) as r
  on conflict (external_id) do update set
    account_id = excluded.account_id,
    from_external_account_id = excluded.from_external_account_id,
    amount_cents = excluded.amount_cents,
    posted_at = excluded.posted_at
  where c.household_id = excluded.household_id;

  perform public.resolve_up_covers(p_account_id);
end;
$$;

comment on function public.record_up_covers(uuid, uuid, jsonb) is 'Records Up covers and undos read on one of the household''s spending accounts (each row''s `external_id`, `from_external_account_id`, `amount_cents` and `posted_at`), then re-pairs the account''s covers with its purchases. With no rows, re-pairs only, so a purchase landing after its cover is resolved. An account outside the household is ignored.';

revoke execute on function public.record_up_covers(uuid, uuid, jsonb) from public;
grant execute on function public.record_up_covers(uuid, uuid, jsonb) to service_role;

-- ── Deleting an Up row also forgets a cover of that id ────────────────────────

create or replace function public.delete_up_transactions(p_household_id uuid, p_external_ids text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account_ids uuid[];
begin
  with gone_transactions as (
    delete from public.transactions t
    where t.household_id = p_household_id
      and t.source = 'up'
      and t.external_id = any(p_external_ids)
      and not exists (
        select 1 from public.gift_purchase gp where gp.transaction_id = t.id
      )
    returning t.account_id
  ),
  gone_covers as (
    delete from public.up_cover c
    where c.household_id = p_household_id
      and c.external_id = any(p_external_ids)
    returning c.account_id
  )
  select array_agg(distinct account_id) into v_account_ids
  from (
    select account_id from gone_transactions
    union all
    select account_id from gone_covers
  ) as gone;

  perform public.resolve_up_covers(a) from unnest(coalesce(v_account_ids, '{}')) as a;
end;
$$;

comment on function public.delete_up_transactions(uuid, text[]) is 'Deletes the household''s Up rows and covers with the given Up ids, keeping any transaction a gift purchase links, and re-pairs the affected accounts'' covers.';

-- ── Spend rules match a covered purchase on its saver ─────────────────────────

comment on column public.spend_rule_version.account_ids is 'Matches a transaction on one of these accounts, or covered from one of them (`transactions.covered_from_account_id`).';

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
      select al.target_kind, al.budget_line_id, al.allowance_member_id,
        'suggestion'::public.spend_resolution_reason, null, null, 2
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
        'default'::public.spend_resolution_reason, null, null, 3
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

-- ── Re-read Up's spending accounts for their covers ───────────────────────────

update public.accounts set ledger_resync_pending = true where source = 'up' and type = 'transaction';
