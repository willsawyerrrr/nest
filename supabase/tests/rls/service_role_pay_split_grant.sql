-- Assertions that service_role reads confirmed pay splits and cannot write them:
-- a member confirms a split.
--
-- Any failed assertion aborts the script (psql ON_ERROR_STOP). Wrapped in a
-- transaction and rolled back.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_privilege text;
begin
  assert has_table_privilege('service_role', 'public.pay_split', 'select'),
    'service_role reads confirmed pay splits';
  foreach v_privilege in array array['insert', 'update', 'delete', 'truncate'] loop
    assert not has_table_privilege('service_role', 'public.pay_split', v_privilege),
      format('service_role must not %s public.pay_split', v_privilege);
  end loop;
end $$;

rollback;
