-- A member leaves their household and takes their own data into a new solo
-- household they own.
--
-- The member keeps their id, so their Up token, webhook, and Redbark connection
-- (all keyed by member) keep working. Everything they own moves with them: their
-- income, payslips, tax, super, HELP debt, deductions, equity, trades, their own
-- accounts with their transactions, their allowance with its items and rules,
-- their devices and notification settings. Shared plan data stays with the
-- household they leave, which keeps every remaining member unchanged.

-- ── Every composite reference is deferrable ──────────────────────────────────
--
-- A row and its children reference each other through `(id, household_id)`, so
-- moving them to another household one table at a time breaks the reference
-- between statements. Deferrable references let `leave_household` move the
-- whole set and check them once, before it returns. Every other write checks
-- them immediately, as before; referential actions are never deferred.

do $$
declare
  r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname
    from pg_constraint c
    where c.contype = 'f'
      and c.connamespace = 'public'::regnamespace
      and cardinality(c.conkey) > 1
      and not c.condeferrable
  loop
    execute format('alter table %s alter constraint %I deferrable initially immediate', r.tbl, r.conname);
  end loop;
end $$;

-- ── An allowance follows its member into the member's household ──────────────

create or replace function public.prevent_member_allowance_reassign()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.member_id = old.member_id
     and exists (
       select 1 from public.members m
       where m.id = new.member_id and m.household_id = new.household_id
     ) then
    return new;
  end if;
  raise exception 'a spending allowance cannot be moved to another member or household'
    using errcode = 'check_violation';
end;
$$;

-- ── A synced account never changes household ─────────────────────────────────
--
-- A joint Up account stays with the household that holds it. A member who has
-- left still sees it through their own token, and their sync leaves it alone.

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
    v_account_id := null;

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
    on conflict (source, external_id) do update set
      owner_member_id = excluded.owner_member_id,
      name = excluded.name,
      type = excluded.type,
      currency = excluded.currency
    where public.accounts.household_id = excluded.household_id
    returning id into v_account_id;

    continue when v_account_id is null;

    insert into public.account_balance (account_id, household_id, balance_cents)
    values (v_account_id, (r ->> 'household_id')::uuid, (r ->> 'balance_cents')::bigint)
    on conflict (account_id) do update set
      balance_cents = excluded.balance_cents;
  end loop;
end;
$$;

comment on function public.upsert_accounts(jsonb)
  is 'Upserts a batch of ledger accounts and their balances in one transaction: identity on (source, external_id), balance on account_id. Each input row carries its own source (''up'' or ''redbark'') as data rather than the function hardcoding one, so up-sync and redbark-sync share this single RPC. An account already held by another household is left as it is.';

-- ── leave_household ──────────────────────────────────────────────────────────

create function public.leave_household()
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
        case when destination_account_id = any(v_accounts) then destination_account_id end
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

  -- ── The new household's own gift recipient, and both households' derived lines ──
  insert into public.gift_recipient (household_id, member_id, name)
  values (v_new, v_me.id, v_me.name);
  perform public.reconcile_derived_lines(v_old);
  perform public.reconcile_derived_lines(v_new);

  set constraints all immediate;

  return jsonb_build_object('household_id', v_new, 'files', v_files);
end;
$$;

comment on function public.leave_household() is 'Moves the calling member and everything they own into a new household of their own, leaving the shared plan with the household they left. Refuses the household''s only member (household_sole_member). Returns the new household id and the stored files whose keys moved to its prefix, for the caller to relocate in Storage.';

revoke execute on function public.leave_household() from public, anon;
grant execute on function public.leave_household() to authenticated;
