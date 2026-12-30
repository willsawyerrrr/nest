-- How far back a member's Up history is synced.
--
-- `up-connect` resolves the member's choice to a fixed instant and stores it
-- with their token. `up-sync` reads each account from it, and `up-webhook` adds
-- no payment made before it.

alter table public.members
  add column up_history_start timestamptz;
comment on column public.members.up_history_start is 'The instant this member''s Up history is synced from, fixed when they connect (1970-01-01 for all time); null means the start of the prior financial year. A joint account uses the earliest among the household''s connected members. Written only by store_up_token.';

comment on column public.accounts.ledger_resync_pending is 'Whether up-sync''s next ledger pass for this account re-reads from its history start (members.up_history_start) rather than its mark, re-landing every row from there; cleared once the first window of that pass lands, the mark carrying the rest.';
comment on column public.accounts.ledger_read_through is 'How far up-sync''s ledger pass has read this account: the newest Up createdAt it has read, landed or not, or the end of the last history window while older history is still being read; null until it has read anything.';

-- `p_history_start` null leaves the stored start as it is.
drop function public.store_up_token(uuid, text);

create function public.store_up_token(
  p_member_id uuid,
  p_token text,
  p_history_start timestamptz default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := 'up_token:' || p_member_id::text;
  v_secret_id uuid;
begin
  select id into v_secret_id from vault.secrets where name = v_name;

  if v_secret_id is null then
    perform vault.create_secret(p_token, v_name, 'Up personal access token');
  else
    perform vault.update_secret(v_secret_id, p_token, v_name, null);
  end if;

  -- An account already read is read again from the new start, unless a start at
  -- least as early already covers it: the member's own, or for a joint account
  -- any connected co-member's.
  if p_history_start is not null then
    update public.accounts a
      set ledger_resync_pending = true
      from public.members me
      where me.id = p_member_id
        and a.household_id = me.household_id
        and a.source = 'up'
        and a.ledger_read_through is not null
        and (a.owner_member_id = me.id or a.owner_member_id is null)
        and not exists (
          select 1 from public.members m
          where m.household_id = me.household_id
            and m.up_history_start <= p_history_start
            and (m.id = me.id or (a.owner_member_id is null and m.up_connected_at is not null))
        );
  end if;

  update public.members
    set up_connected_at = now(),
        up_sync_failed_at = null,
        up_history_start = coalesce(p_history_start, up_history_start)
    where id = p_member_id;
end;
$$;

revoke execute on function public.store_up_token(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.store_up_token(uuid, text, timestamptz) to service_role;
