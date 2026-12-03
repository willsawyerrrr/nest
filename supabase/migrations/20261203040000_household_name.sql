-- A household's name is never blank and at most 100 characters.
--
-- Any member renames their household through the existing "members update their
-- household" policy; this constraint holds every write to the name, whichever path
-- makes it. Existing names are trimmed, a blank one becomes "Household", and a long
-- one is cut to 100 characters before the constraint is checked.

update public.households
set name = coalesce(nullif(left(btrim(name), 100), ''), 'Household')
where name is distinct from coalesce(nullif(left(btrim(name), 100), ''), 'Household');

alter table public.households
  add constraint households_name_valid
  check (btrim(name) <> '' and char_length(name) <= 100);
