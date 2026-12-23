-- The server-side figures (`intent-summary`, `pay-split`, `notify-eval`) state
-- amounts in the household's pay cycle, which they read on the service role.
grant select on public.household_pay_cycle to service_role;
