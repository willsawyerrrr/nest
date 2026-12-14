-- The lines spending has counted toward, resolving each household's spend once.
--
-- `household_spend_resolution` yields a line only for a posting day within its
-- lifespan (an allocation aside, which counts whenever it is), so one pass over
-- the whole history finds the same lines as `budget_line_has_counted_spend`
-- asked of each in turn.

create or replace function public.budget_lines_with_counted_spend()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with household as materialized (
    select hid from public.household_ids_for_current_user() as hid
  ),
  counted as materialized (
    select a.budget_line_id
    from household h
    join public.transaction_allocation a on a.household_id = h.hid
    union
    select r.budget_line_id
    from household h
    cross join lateral public.household_spend_resolution(h.hid, false) as r
  )
  select b.id
  from public.budget_line b
  join counted c on c.budget_line_id = b.id
  where b.household_id in (select hid from household)
    and (b.allowance_member_id is null or b.allowance_member_id in (select public.current_member_ids()));
$$;
