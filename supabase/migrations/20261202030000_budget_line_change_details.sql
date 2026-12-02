-- Changing a budget line from a date sets the replacement's goal, funding
-- account, allowance and management link as well as its group, name, amount and
-- cadence.
--
-- `p_details` names the ones to set, keyed by column (`goal_id`,
-- `destination_account_id`, `allowance_member_id`, `management_url`): a key set
-- to a value sets it, a key set to JSON null clears it, and an absent key keeps
-- the old line's value where the replacement's group and allowance allow it (a
-- goal only on Savings/Investments, an allowance only on Discretionary, a
-- funding account only outside Savings/Investments and on a line not drawn from
-- an allowance). Any other key is refused, so a misspelt one never silently
-- copies the old value. A given value the group cannot carry is refused by the
-- table's own checks; the composite foreign keys keep each within the
-- household. The function is SECURITY DEFINER, so the allowance-privacy policy
-- is held here: a line may be drawn only from the caller's own allowance, and
-- the default item never from one.
--
-- A call without `p_details` keeps every detail the group allows.

drop function public.change_budget_line_from(uuid, date, public.budget_group, text, bigint, public.frequency, integer);

create function public.change_budget_line_from(
  p_budget_line_id uuid,
  p_change_on date,
  p_line_group public.budget_group,
  p_name text,
  p_amount_cents bigint,
  p_frequency public.frequency,
  p_interval_count integer default null,
  p_details jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_household_id uuid;
  v_on date;
  v_at timestamptz;
  v_line public.budget_line;
  v_is_default boolean;
  v_details jsonb := coalesce(p_details, '{}'::jsonb);
  v_goal_id uuid;
  v_destination_account_id uuid;
  v_allowance_member_id uuid;
  v_management_url text;
  v_rules jsonb;
  v_rule record;
  v_new_id uuid;
  v_new_rule_id uuid;
begin
  if jsonb_typeof(v_details) <> 'object' or exists (
    select 1 from jsonb_object_keys(v_details) k
    where k not in ('goal_id', 'destination_account_id', 'allowance_member_id', 'management_url')
  ) then
    raise exception 'budget_line_change_details_invalid' using errcode = 'check_violation';
  end if;

  select b.household_id into v_household_id from public.budget_line b where b.id = p_budget_line_id;
  v_on := coalesce(p_change_on, public.household_today(v_household_id));
  v_line := public.retirable_budget_line(p_budget_line_id, v_on);
  v_at := public.household_day_start(v_line.household_id, v_on);
  v_is_default := public.is_default_budget_line_from(v_line, v_on);

  v_goal_id := case
    when v_details ? 'goal_id' then (v_details ->> 'goal_id')::uuid
    when p_line_group in ('savings', 'investments') then v_line.goal_id
  end;
  v_allowance_member_id := case
    when v_details ? 'allowance_member_id' then (v_details ->> 'allowance_member_id')::uuid
    when p_line_group = 'discretionary' then v_line.allowance_member_id
  end;
  v_destination_account_id := case
    when v_details ? 'destination_account_id' then (v_details ->> 'destination_account_id')::uuid
    when p_line_group not in ('savings', 'investments') and v_allowance_member_id is null
      then v_line.destination_account_id
  end;
  v_management_url := case
    when v_details ? 'management_url' then v_details ->> 'management_url'
    else v_line.management_url
  end;

  if v_allowance_member_id is not null
     and v_allowance_member_id not in (select public.current_member_ids()) then
    raise exception 'budget_line_allowance_not_own' using errcode = 'insufficient_privilege';
  end if;
  -- The default item is never drawn from an allowance.
  if v_is_default and v_allowance_member_id is not null then
    raise exception 'default_budget_line_invalid' using errcode = 'check_violation';
  end if;

  -- Each live rule's current conditions, in force on the replacement from the
  -- change (or from a later start of its own).
  select coalesce(jsonb_agg(jsonb_build_object(
      'valid_from', greatest(v.valid_from, v_at), 'sort_order', v.sort_order,
      'description_pattern', v.description_pattern, 'description_match', v.description_match,
      'up_category_ids', v.up_category_ids, 'account_ids', v.account_ids,
      'amount_cents', v.amount_cents, 'amount_min_cents', v.amount_min_cents,
      'amount_max_cents', v.amount_max_cents, 'text_pattern', v.text_pattern
    ) order by v.sort_order, r.created_at, r.id), '[]')
    into v_rules
    from public.spend_rule r
    join public.spend_rule_version v on v.rule_id = r.id and v.valid_until is null
    where r.budget_line_id = v_line.id;

  -- Retired first, so the replacement is the only live line drawing on an
  -- allowance.
  perform public.write_budget_line_retirement(v_line, v_on);

  insert into public.budget_line (
    household_id, line_group, name, amount_cents, frequency, interval_count, goal_id,
    destination_account_id, allowance_member_id, management_url, starts_on
  ) values (
    v_line.household_id, p_line_group, btrim(p_name), p_amount_cents, p_frequency,
    case when p_frequency in ('every_n_weeks', 'every_n_months') then p_interval_count end,
    v_goal_id, v_destination_account_id, v_allowance_member_id, v_management_url, v_on
  )
  returning id into v_new_id;

  if v_is_default then
    update public.household_default_budget_line d
      set budget_line_id = v_new_id
      where d.household_id = v_line.household_id and d.valid_from >= v_on and d.budget_line_id = v_line.id;
    if public.household_default_budget_line_on(v_line.household_id, v_on) is not distinct from v_line.id then
      insert into public.household_default_budget_line (household_id, valid_from, budget_line_id)
        values (v_line.household_id, v_on, v_new_id);
    end if;
  end if;

  for v_rule in
    select * from jsonb_to_recordset(v_rules) as x(
      valid_from timestamptz, sort_order integer, description_pattern text,
      description_match public.spend_rule_text_match, up_category_ids text[], account_ids uuid[],
      amount_cents bigint, amount_min_cents bigint, amount_max_cents bigint, text_pattern text)
  loop
    insert into public.spend_rule (household_id, target_kind, budget_line_id)
      values (v_line.household_id, 'budget_line', v_new_id)
      returning id into v_new_rule_id;
    perform public.write_spend_rule_version(
      v_new_rule_id, v_rule.valid_from, v_rule.sort_order, v_rule.description_pattern,
      v_rule.description_match, v_rule.up_category_ids, v_rule.account_ids, v_rule.amount_cents,
      v_rule.amount_min_cents, v_rule.amount_max_cents, v_rule.text_pattern
    );
  end loop;

  return v_new_id;
end;
$$;

comment on function public.change_budget_line_from(uuid, date, public.budget_group, text, bigint, public.frequency, integer, jsonb) is 'Changes a manual budget line from local day p_change_on (default today) on: retires it that day and starts a replacement with the given group, name, amount and cadence. p_details sets the replacement''s goal_id, destination_account_id, allowance_member_id and management_url by key (JSON null clears one); an absent key keeps the old line''s value where the group and allowance allow it. Each live rule is copied onto the replacement from that day, in the same place in the order, and the replacement takes over as the default where the line was. Returns the replacement''s id. Raises what retire_budget_line does, budget_line_change_details_invalid (an unknown key), budget_line_allowance_not_own (another member''s allowance), default_budget_line_invalid (drawing the default item from an allowance), allowance_overdrawn, and the budget_line checks.';

revoke execute on function public.change_budget_line_from(uuid, date, public.budget_group, text, bigint, public.frequency, integer, jsonb) from public;
grant execute on function public.change_budget_line_from(uuid, date, public.budget_group, text, bigint, public.frequency, integer, jsonb) to authenticated;
