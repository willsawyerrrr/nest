-- Trigger functions run as their owner and are nobody's to call. Postgres grants
-- EXECUTE on a new function to PUBLIC, so each SECURITY DEFINER one has it
-- revoked. A trigger fires whether or not the writer holds EXECUTE.

revoke execute on function
  public.add_member_allowance(),
  public.add_member_gift_recipient(),
  public.budget_line_normalize_derived(),
  public.check_gift_purchase_transaction_total(),
  public.prevent_allowance_overdraw_by_allowance(),
  public.prevent_allowance_overdraw_by_line(),
  public.prevent_member_allowance_delete(),
  public.reconcile_on_account(),
  public.reconcile_on_breakdown(),
  public.reconcile_on_breakdown_item(),
  public.reconcile_on_gift_budget(),
  public.reconcile_on_gift_discretionary_budget(),
  public.reconcile_on_gift_recipient(),
  public.reconcile_on_member()
from public, anon, authenticated;

-- Supabase creates this event trigger function on the hosted project; no
-- migration does, so a local or CI database has none.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;
