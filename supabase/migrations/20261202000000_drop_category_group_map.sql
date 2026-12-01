-- Drop the Up category → budget group map and the per-group actual spend it fed.
--
-- Spend reaches a budget item, a member's allowance, or Not budgeted through
-- `spend_allocation` and the household's spend rules (`actual_spend_by_target`),
-- where an Up category is one rule condition among several.

drop function public.budget_actual_spend(date, date, boolean);
drop table public.up_category_group;
drop table public.up_category_default_group;
