-- Split gift purchases: one card payment across several gifts.
--
-- A shopping trip for several people, or one person's birthday and Christmas
-- presents bought together, is one card payment covering several gifts. Each
-- portion of it is its own `gift_purchase` row, counting against its own gift
-- budget, the ad hoc buffer, or nothing yet (unassigned), so every budget counts
-- only its own portion and every portion carries exactly the per-row privacy a
-- purchase already has: the policies on `gift_purchase` are unchanged.
--
-- The portions of a linked payment are the purchases sharing its
-- `transaction_id`, and they add up to the payment: the sum of a transaction's
-- purchases is the transaction's magnitude, checked at commit. A hand-entered
-- purchase splits into independent purchases summing to its amount
-- (`split_gift_purchase`). A linked transaction is claimed in full, so it leaves
-- the "From your card" inbox once linked: whatever is not yet anyone's gift is an
-- unassigned portion, which the Unassigned purchases card and its notification
-- already surface.

-- ── gift_purchase: several purchases may share a transaction ─────────────────

drop index public.gift_purchase_transaction_id_key;

-- Serves lookups by transaction and the composite foreign key's own checks.
create index gift_purchase_transaction_id_idx
  on public.gift_purchase (transaction_id)
  where transaction_id is not null;

comment on column public.gift_purchase.transaction_id is 'The synced transaction this purchase was linked from; null for a hand-entered purchase. Several purchases sharing a transaction are the portions of one split payment, and together they add up to its magnitude (gift_purchase_transaction_total).';

-- ── The portions of a transaction add up to it ───────────────────────────────
--
-- Deferred to commit so a split can be written row by row (a multi-row insert, or
-- `split_gift_purchase`'s update-insert-delete) and checked once, whole. SECURITY
-- DEFINER because the check must see every portion, including one the writer's
-- RLS hides. A transaction with no purchases left, or deleted, has nothing to
-- check. The message is a fixed code that names no amount, so a refusal discloses
-- nothing about a portion hidden from the writer.

create function public.check_gift_purchase_transaction_total()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transaction_id uuid;
  v_total bigint;
  v_sum bigint;
  v_count int;
begin
  foreach v_transaction_id in array array[
    case when tg_op <> 'DELETE' then new.transaction_id end,
    case when tg_op <> 'INSERT' then old.transaction_id end
  ]
  loop
    continue when v_transaction_id is null;
    select abs(t.amount_cents) into v_total
      from public.transactions t where t.id = v_transaction_id;
    continue when not found;
    select coalesce(sum(gp.amount_cents), 0), count(*) into v_sum, v_count
      from public.gift_purchase gp where gp.transaction_id = v_transaction_id;
    if v_count > 0 and v_sum <> v_total then
      raise exception 'gift_split_mismatch' using errcode = 'check_violation';
    end if;
  end loop;
  return null;
end;
$$;

create constraint trigger gift_purchase_transaction_total
  after insert or update of amount_cents, transaction_id or delete on public.gift_purchase
  deferrable initially deferred
  for each row execute function public.check_gift_purchase_transaction_total();

-- ── split_gift_purchase: replace a purchase's split in one call ──────────────
--
-- A purchase's split is every purchase sharing its transaction (a linked one) or
-- the purchase alone (a hand-entered one). The portions given replace it: each
-- `{id?, gift_budget_id?, gift_discretionary_budget_id?, recipient_id?,
-- amount_cents, description?}` updates the split's purchase it names by `id`, or
-- adds a purchase on the same transaction and date; a purchase of the split no
-- portion names is deleted. The portions must add up to the split's total
-- (`gift_split_mismatch` otherwise), so a linked payment still adds up to its
-- transaction. SECURITY INVOKER: every write is the caller's, under the
-- `gift_purchase` policies, so a portion for the caller's own gift is refused
-- exactly as logging one is. Returns the split's purchases.

create function public.split_gift_purchase(p_purchase_id uuid, p_portions jsonb)
returns setof public.gift_purchase
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_purchase public.gift_purchase;
  v_split uuid[];
  v_total bigint;
  v_kept uuid[] := array[]::uuid[];
  v_portion jsonb;
  v_id uuid;
begin
  select * into v_purchase from public.gift_purchase where id = p_purchase_id;
  if not found then
    raise exception 'gift_purchase_not_found' using errcode = 'no_data_found';
  end if;

  select array_agg(gp.id), sum(gp.amount_cents) into v_split, v_total
    from public.gift_purchase gp
    where gp.id = v_purchase.id
      or (v_purchase.transaction_id is not null and gp.transaction_id = v_purchase.transaction_id);

  if jsonb_typeof(p_portions) is distinct from 'array'
    or jsonb_array_length(p_portions) = 0
    or (select coalesce(sum((p ->> 'amount_cents')::bigint), -1)
          from jsonb_array_elements(p_portions) p) <> v_total
  then
    raise exception 'gift_split_mismatch' using errcode = 'check_violation';
  end if;

  for v_portion in select * from jsonb_array_elements(p_portions)
  loop
    v_id := nullif(v_portion ->> 'id', '')::uuid;
    if v_id is not null and v_id = any(v_split) and v_id <> all(v_kept) then
      update public.gift_purchase set
        gift_budget_id = nullif(v_portion ->> 'gift_budget_id', '')::uuid,
        gift_discretionary_budget_id = nullif(v_portion ->> 'gift_discretionary_budget_id', '')::uuid,
        recipient_id = nullif(v_portion ->> 'recipient_id', '')::uuid,
        amount_cents = (v_portion ->> 'amount_cents')::bigint,
        description = coalesce(v_portion ->> 'description', description)
      where id = v_id;
      v_kept := v_kept || v_id;
    else
      insert into public.gift_purchase
        (household_id, gift_budget_id, gift_discretionary_budget_id, recipient_id,
         amount_cents, description, purchased_on, transaction_id)
      values (
        v_purchase.household_id,
        nullif(v_portion ->> 'gift_budget_id', '')::uuid,
        nullif(v_portion ->> 'gift_discretionary_budget_id', '')::uuid,
        nullif(v_portion ->> 'recipient_id', '')::uuid,
        (v_portion ->> 'amount_cents')::bigint,
        coalesce(v_portion ->> 'description', v_purchase.description),
        v_purchase.purchased_on,
        v_purchase.transaction_id
      )
      returning id into v_id;
      v_kept := v_kept || v_id;
    end if;
  end loop;

  delete from public.gift_purchase where id = any(v_split) and id <> all(v_kept);

  return query select * from public.gift_purchase where id = any(v_kept) order by amount_cents desc, id;
end;
$$;

revoke execute on function public.split_gift_purchase(uuid, jsonb) from public;
grant execute on function public.split_gift_purchase(uuid, jsonb) to authenticated;

-- ── A held payment that settles at a new amount re-prices its portions ───────
--
-- A single purchase takes the new amount, as before. Several portions keep their
-- proportions: each is scaled to the new total and rounded down, and the cents
-- left over go to the largest portion, so the portions still add up to the
-- transaction. Portions that summed to zero put the whole amount on one.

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
    on conflict (source, external_id) do update set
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
    where t.household_id = excluded.household_id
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

-- ── A transaction behind any portion of the caller's own gift is withheld ────
--
-- A payment split across gifts is withheld from each member one of its portions
-- is for, whether that portion counts against a gift budget for them or is an ad
-- hoc purchase tagged to them. The member still reads the payment's other
-- portions, as any purchase not for them, but never the payment's amount or
-- merchant, nor their own portion.

create or replace function public.hidden_gift_transaction_ids_for_current_member()
returns setof uuid
language sql
security definer
set search_path = ''
stable
as $$
  select gp.transaction_id
  from public.gift_purchase gp
  where gp.transaction_id is not null
    and (
      gp.gift_budget_id in (select public.hidden_gift_budget_ids_for_current_member())
      or gp.recipient_id in (select public.hidden_gift_recipient_ids_for_current_member())
    );
$$;
