-- Savings goals Up manages: one per Up saver with a target.
--
-- `up-sync` reads each saver's target and hands it to `sync_up_goals`, which
-- keeps a goal linked to the saver's account in step with Up. While
-- `managed_by` is `up`, members change only what Up has no place for: the
-- interest rate, the queue order, and the planned contribution. A guard trigger
-- holds every client write path to that, `commit_planning_changes` (security
-- invoker) included.
--
-- A goal on a member's individual saver carries that member as
-- `owner_member_id`, and only they see it, as only they see the saver.

alter table public.savings_goal
  add column managed_by public.ledger_source,
  add column owner_member_id uuid,
  add constraint savings_goal_managed_by_up
    check (managed_by is null or (managed_by = 'up' and linked_account_id is not null)),
  add constraint savings_goal_owner_member_id_household_id_fkey
    foreign key (owner_member_id, household_id)
    references public.members (id, household_id) on delete cascade
    deferrable initially immediate;

create unique index savings_goal_managed_account_key
  on public.savings_goal (linked_account_id) where managed_by is not null;
create index on public.savings_goal (owner_member_id, household_id);

comment on column public.savings_goal.managed_by is 'The source that owns the goal''s name, target, date, balance and saver link (`up`); null for a goal the household manages. Set only by sync_up_goals.';
comment on column public.savings_goal.owner_member_id is 'The member whose individual saver the goal was made for; only they see it. Null for a goal the whole household sees.';

-- ── Visibility ───────────────────────────────────────────────────────────────

drop policy "household members manage savings goals" on public.savings_goal;
create policy "household members manage visible savings goals" on public.savings_goal
  for all to authenticated
  using (
    household_id in (select public.household_ids_for_current_user())
    and (owner_member_id is null or owner_member_id in (select public.current_member_ids()))
  )
  with check (
    household_id in (select public.household_ids_for_current_user())
    and (owner_member_id is null or owner_member_id in (select public.current_member_ids()))
  );

-- ── What a member may change ─────────────────────────────────────────────────

create function public.guard_managed_savings_goal()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Security definer functions and referential actions run as the owner.
  if current_user = 'authenticated' and (
    (tg_op = 'INSERT' and (new.managed_by is not null or new.owner_member_id is not null))
    or (tg_op = 'DELETE' and old.managed_by is not null)
    or (tg_op = 'UPDATE' and (
      (new.managed_by, new.owner_member_id) is distinct from (old.managed_by, old.owner_member_id)
      or (old.managed_by is not null and (
        new.household_id, new.name, new.target_amount_cents, new.target_date,
        new.current_balance_cents, new.linked_account_id
      ) is distinct from (
        old.household_id, old.name, old.target_amount_cents, old.target_date,
        old.current_balance_cents, old.linked_account_id
      ))
    ))
  ) then
    raise exception 'savings_goal_managed' using errcode = 'check_violation';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

comment on function public.guard_managed_savings_goal() is 'Refuses (`savings_goal_managed`) a member changing the details of, or deleting, a goal its source manages, and setting managed_by or owner_member_id on any goal.';

create trigger guard_managed before insert or update or delete on public.savings_goal
  for each row execute function public.guard_managed_savings_goal();

-- ── The sync ─────────────────────────────────────────────────────────────────

create function public.sync_up_goals(
  p_household_id uuid,
  p_owner_member_id uuid,
  p_targets jsonb,
  p_unread_external_ids text[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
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

  update public.savings_goal g
  set name = t.name,
      target_amount_cents = t.target_amount_cents,
      target_date = t.target_date,
      owner_member_id = a.owner_member_id
  from jsonb_to_recordset(p_targets)
    as t(external_id text, name text, target_amount_cents bigint, target_date date)
  join public.accounts a
    on a.source = 'up' and a.external_id = t.external_id
    and a.household_id = p_household_id
    and a.owner_member_id is not distinct from p_owner_member_id
  where g.linked_account_id = a.id
    and g.managed_by = 'up'
    and (g.name, g.target_amount_cents, g.target_date, g.owner_member_id)
      is distinct from (t.name, t.target_amount_cents, t.target_date, a.owner_member_id);

  insert into public.savings_goal (
    household_id, name, target_amount_cents, target_date, linked_account_id,
    managed_by, owner_member_id
  )
  select a.household_id, t.name, t.target_amount_cents, t.target_date, a.id, 'up', a.owner_member_id
  from jsonb_to_recordset(p_targets)
    as t(external_id text, name text, target_amount_cents bigint, target_date date)
  join public.accounts a
    on a.source = 'up' and a.external_id = t.external_id
    and a.household_id = p_household_id
    and a.owner_member_id is not distinct from p_owner_member_id
  on conflict (linked_account_id) where managed_by is not null do nothing;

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
    and not exists (
      select 1 from jsonb_to_recordset(p_targets) as t(external_id text)
      where t.external_id = a.external_id
    );
end;
$$;

comment on function public.sync_up_goals(uuid, uuid, jsonb, text[]) is 'Keeps one goal per Up saver with a target, over the savers one member owns individually or, with a null p_owner_member_id, the household''s joint ones. p_targets holds external_id (the saver''s Up account id), name, target_amount_cents and target_date for every such saver: a goal already linked to one becomes Up''s, an Up-managed goal takes Up''s details, and a saver with neither gets a goal. An Up-managed goal whose saver is not in p_targets is deleted, its budget lines staying unlinked, unless its saver is in p_unread_external_ids; a null p_unread_external_ids deletes nothing. Does nothing once no member in scope has Up connected.';

revoke execute on function public.sync_up_goals(uuid, uuid, jsonb, text[]) from public;
grant execute on function public.sync_up_goals(uuid, uuid, jsonb, text[]) to service_role;

-- ── When Up stops managing a goal ────────────────────────────────────────────

create function public.release_unsynced_up_goals()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.savings_goal g
  set managed_by = null
  where g.household_id = old.household_id
    and g.managed_by = 'up'
    and not exists (
      select 1 from public.members m
      where m.up_connected_at is not null
        and case when g.owner_member_id is null
          then m.household_id = g.household_id
          else m.id = g.owner_member_id
        end
    );
  return null;
end;
$$;

comment on function public.release_unsynced_up_goals() is 'Hands the goals Up manages to their members once no connected member syncs them: their own once they disconnect Up, joint ones once nobody in the household has it connected. sync_up_goals takes them back on reconnecting.';

create trigger release_unsynced_up_goals
  after update of up_connected_at, household_id or delete on public.members
  for each row execute function public.release_unsynced_up_goals();

create function public.delete_managed_goal_of_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.savings_goal where linked_account_id = old.id and managed_by is not null;
  return old;
end;
$$;

comment on function public.delete_managed_goal_of_account() is 'Deletes the managed goal of an account being deleted: it exists only for that saver.';

create trigger delete_managed_goal before delete on public.accounts
  for each row execute function public.delete_managed_goal_of_account();

revoke execute on function public.guard_managed_savings_goal() from public;
revoke execute on function public.release_unsynced_up_goals() from public;
revoke execute on function public.delete_managed_goal_of_account() from public;

-- ── Leaving a household ──────────────────────────────────────────────────────
--
-- A member's own goals move with the savers they were made for.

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
  v_goals uuid[];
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
  select coalesce(nullif(btrim(left(btrim(v_me.name), 88)), '') || '''s household', 'Household'),
    h.timezone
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
  v_goals := array(
    select id from public.savings_goal where household_id = v_old and owner_member_id = v_me.id
  );
  update public.budget_line set goal_id = null
  where household_id = v_old and goal_id = any(v_goals);
  update public.savings_goal
  set household_id = v_new,
      managed_by = case when linked_account_id = any(v_accounts) then managed_by end,
      linked_account_id = case when linked_account_id = any(v_accounts) then linked_account_id end
  where id = any(v_goals);
  update public.savings_goal set linked_account_id = null, managed_by = null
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
