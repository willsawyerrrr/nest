-- Assertions that service_role reads the household pay cycle and cannot write it:
-- a change goes through `set_household_pay_cycle`, as a member.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_privilege text;
begin
  assert has_table_privilege('service_role', 'public.household_pay_cycle', 'select'),
    'service_role reads the pay cycle';
  foreach v_privilege in array array['insert', 'update', 'delete', 'truncate'] loop
    assert not has_table_privilege('service_role', 'public.household_pay_cycle', v_privilege),
      format('service_role must not %s public.household_pay_cycle', v_privilege);
  end loop;
end $$;

rollback;
