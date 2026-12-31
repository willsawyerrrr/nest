-- openfeed connection: a member's consent for Nest to read their bank accounts
-- and balances through openfeed (https://openfeed.au), under the Consumer Data
-- Right.
--
-- A member holds at most one connection, which can cover several banks. Every
-- account it lands belongs to that member, never joint. The refresh token is
-- held in Vault (`openfeed_token:<member_id>`) and handed out only by RPCs
-- granted to `service_role`; members read the connection's status alone.
--
-- openfeed may rotate the refresh token on every use, so a sync first claims
-- the connection under a lease. Each later write names that lease, and one that
-- lost it (it expired, or the member reconnected or disconnected) writes
-- nothing.

create table public.openfeed_connection (
  member_id uuid primary key references public.members on delete cascade,
  status text not null default 'active'
    check (status in ('active', 'paused', 'needs_reconnect')),
  institution_names text[] not null default '{}',
  balances_unavailable integer not null default 0 check (balances_unavailable >= 0),
  last_synced_at timestamptz,
  grant_id text,
  lease_id uuid,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.openfeed_connection is 'A member''s openfeed connection, covering every bank they share. Its refresh token is in Vault, never here.';
comment on column public.openfeed_connection.status is '`active`; `paused` while openfeed withholds data for a reason only Nest''s operator can fix; `needs_reconnect` once the member''s consent or token is gone.';
comment on column public.openfeed_connection.balances_unavailable is 'How many of the shared accounts the last sync read no balance for.';
comment on column public.openfeed_connection.grant_id is 'The openfeed disclosure grant; null once revoked. Withheld from members.';
comment on column public.openfeed_connection.lease_id is 'The sync holding the connection, if any. Withheld from members.';

create trigger set_updated_at before update on public.openfeed_connection
  for each row execute function public.set_updated_at();

alter table public.openfeed_connection enable row level security;

create policy "household members read openfeed connections" on public.openfeed_connection
  for select to authenticated
  using (member_id in (
    select m.id from public.members m
    where m.household_id in (select public.household_ids_for_current_user())
  ));

grant select (member_id, status, institution_names, balances_unavailable, last_synced_at, created_at, updated_at)
  on public.openfeed_connection to authenticated;
grant select on public.openfeed_connection to service_role;

-- A connection attempt between leaving for openfeed and coming back. Row-level
-- security with no policy: only the RPCs below touch it.
create table public.openfeed_pending_connection (
  member_id uuid primary key references public.members on delete cascade,
  stage text not null check (stage in ('authorize', 'consent')),
  state text,
  code_verifier text,
  redirect_uri text,
  replaces_grant_id text,
  expires_at timestamptz not null,
  check (stage <> 'authorize'
    or (state is not null and code_verifier is not null and redirect_uri is not null))
);
comment on table public.openfeed_pending_connection is 'A member''s connection attempt in progress: `authorize` until openfeed returns a code, then `consent` while they pick accounts for the first time, their token held in Vault (`openfeed_pending_token:<member_id>`). Single use and short-lived.';
alter table public.openfeed_pending_connection enable row level security;

-- ── Vault helper, called only by the functions below ─────────────────────────

create function public.set_openfeed_secret(p_name text, p_secret text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select id into v_id from vault.secrets where name = p_name;
  if v_id is null then
    perform vault.create_secret(p_secret, p_name, 'openfeed refresh token');
  else
    perform vault.update_secret(v_id, p_secret, p_name, null);
  end if;
end;
$$;
revoke execute on function public.set_openfeed_secret(text, text) from public;

-- ── The connection attempt ───────────────────────────────────────────────────

create function public.begin_openfeed_connection(
  p_member_id uuid,
  p_state text,
  p_code_verifier text,
  p_redirect_uri text,
  p_replaces_grant_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from vault.secrets where name = 'openfeed_pending_token:' || p_member_id::text;
  insert into public.openfeed_pending_connection
    (member_id, stage, state, code_verifier, redirect_uri, replaces_grant_id, expires_at)
  values
    (p_member_id, 'authorize', p_state, p_code_verifier, p_redirect_uri, p_replaces_grant_id,
     now() + interval '30 minutes')
  on conflict (member_id) do update set
    stage = excluded.stage,
    state = excluded.state,
    code_verifier = excluded.code_verifier,
    redirect_uri = excluded.redirect_uri,
    replaces_grant_id = excluded.replaces_grant_id,
    expires_at = excluded.expires_at;
end;
$$;
comment on function public.begin_openfeed_connection(uuid, text, text, text, text)
  is 'Records a member''s connection attempt for 30 minutes, replacing any earlier one.';

create function public.take_openfeed_authorization(p_member_id uuid, p_state text)
returns table (code_verifier text, redirect_uri text, replaces_grant_id text)
language sql
security definer
set search_path = ''
as $$
  delete from public.openfeed_pending_connection p
    where p.member_id = p_member_id
      and p.stage = 'authorize'
      and p.state = p_state
      and p.expires_at > now()
    returning p.code_verifier, p.redirect_uri, p.replaces_grant_id;
$$;
comment on function public.take_openfeed_authorization(uuid, text)
  is 'Consumes the member''s own attempt when `p_state` matches and it is unexpired; no row otherwise.';

create function public.hold_openfeed_consent(p_member_id uuid, p_refresh_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.set_openfeed_secret('openfeed_pending_token:' || p_member_id::text, p_refresh_token);
  insert into public.openfeed_pending_connection (member_id, stage, expires_at)
    values (p_member_id, 'consent', now() + interval '30 minutes')
  on conflict (member_id) do update set
    stage = excluded.stage,
    state = null,
    code_verifier = null,
    redirect_uri = null,
    replaces_grant_id = null,
    expires_at = excluded.expires_at;
end;
$$;
comment on function public.hold_openfeed_consent(uuid, text)
  is 'Holds a member''s refresh token for 30 minutes while they pick the accounts to share.';

create function public.take_openfeed_consent(p_member_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := 'openfeed_pending_token:' || p_member_id::text;
  v_expires_at timestamptz;
  v_token text;
begin
  delete from public.openfeed_pending_connection p
    where p.member_id = p_member_id and p.stage = 'consent'
    returning p.expires_at into v_expires_at;
  if not found then
    return null;
  end if;
  select decrypted_secret into v_token from vault.decrypted_secrets where name = v_name;
  delete from vault.secrets where name = v_name;
  return case when v_expires_at > now() then v_token end;
end;
$$;
comment on function public.take_openfeed_consent(uuid)
  is 'Consumes the refresh token held for the member while they picked accounts; null when there is none or it expired.';

create function public.clear_expired_openfeed_attempts()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  with expired as (
    delete from public.openfeed_pending_connection
      where expires_at <= now()
      returning member_id
  )
  delete from vault.secrets s
    using expired e
    where s.name = 'openfeed_pending_token:' || e.member_id::text;
end;
$$;
comment on function public.clear_expired_openfeed_attempts()
  is 'Deletes every expired connection attempt with any refresh token held for it.';

-- ── The connection ───────────────────────────────────────────────────────────

create function public.store_openfeed_connection(
  p_member_id uuid,
  p_refresh_token text,
  p_grant_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.openfeed_connection (member_id, status, grant_id)
    values (p_member_id, 'active', p_grant_id)
  on conflict (member_id) do update set
    status = 'active',
    grant_id = excluded.grant_id,
    lease_id = null,
    lease_expires_at = null;
  perform public.set_openfeed_secret('openfeed_token:' || p_member_id::text, p_refresh_token);
end;
$$;
comment on function public.store_openfeed_connection(uuid, text, text)
  is 'Records a member''s completed connection as active and stores its refresh token, taking the connection from any sync that held it.';

create function public.claim_openfeed_connection(p_member_id uuid)
returns table (lease_id uuid, refresh_token text, grant_id text, member_name text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lease uuid := gen_random_uuid();
begin
  update public.openfeed_connection c
    set lease_id = v_lease, lease_expires_at = now() + interval '5 minutes'
    where c.member_id = p_member_id
      and c.status <> 'needs_reconnect'
      and (c.lease_id is null or c.lease_expires_at <= now());
  if not found then
    return;
  end if;
  return query
    select v_lease, s.decrypted_secret, c.grant_id, m.name
    from public.openfeed_connection c
    join public.members m on m.id = c.member_id
    left join vault.decrypted_secrets s on s.name = 'openfeed_token:' || c.member_id::text
    where c.member_id = p_member_id;
end;
$$;
comment on function public.claim_openfeed_connection(uuid)
  is 'Leases a member''s connection to one sync for five minutes, longer than an edge function can run, and returns its refresh token. No row when another sync holds it or it needs reconnecting.';

create function public.rotate_openfeed_token(p_member_id uuid, p_lease_id uuid, p_refresh_token text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.openfeed_connection c
    where c.member_id = p_member_id and c.lease_id = p_lease_id
    for update;
  if not found then
    return false;
  end if;
  perform public.set_openfeed_secret('openfeed_token:' || p_member_id::text, p_refresh_token);
  return true;
end;
$$;
comment on function public.rotate_openfeed_token(uuid, uuid, text)
  is 'Stores the refresh token openfeed replaced the last one with; false, storing nothing, when the lease is lost.';

create function public.save_openfeed_accounts(
  p_member_id uuid,
  p_lease_id uuid,
  p_accounts jsonb,
  p_institution_names text[]
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  r jsonb;
  v_household_id uuid;
  v_account_id uuid;
begin
  perform 1 from public.openfeed_connection c
    where c.member_id = p_member_id and c.lease_id = p_lease_id
    for update;
  if not found then
    return false;
  end if;
  select m.household_id into v_household_id from public.members m where m.id = p_member_id;

  for r in select * from jsonb_array_elements(p_accounts)
  loop
    insert into public.accounts as a
      (household_id, owner_member_id, name, type, source, external_id, currency)
    values (
      v_household_id,
      p_member_id,
      r ->> 'name',
      (r ->> 'type')::public.account_type,
      'openfeed',
      r ->> 'external_id',
      r ->> 'currency'
    )
    on conflict (household_id, source, external_id) do update set
      name = excluded.name,
      type = excluded.type,
      currency = excluded.currency
      where a.owner_member_id = p_member_id
    returning a.id into v_account_id;

    if v_account_id is not null and r ->> 'balance_cents' is not null then
      insert into public.account_balance (account_id, household_id, balance_cents)
        values (v_account_id, v_household_id, (r ->> 'balance_cents')::bigint)
      on conflict (account_id) do update set balance_cents = excluded.balance_cents;
    end if;
  end loop;

  if jsonb_array_length(p_accounts) > 0 then
    perform public.reconcile_source_accounts(
      v_household_id, p_member_id, 'openfeed',
      (select array_agg(e ->> 'external_id') from jsonb_array_elements(p_accounts) e)
    );
  end if;

  update public.openfeed_connection c set
    status = 'active',
    institution_names = p_institution_names,
    balances_unavailable = (
      select count(*) from jsonb_array_elements(p_accounts) e where e ->> 'balance_cents' is null
    ),
    last_synced_at = now(),
    lease_id = null,
    lease_expires_at = null
    where c.member_id = p_member_id;
  return true;
end;
$$;
comment on function public.save_openfeed_accounts(uuid, uuid, jsonb, text[])
  is 'Lands a complete read of the accounts a member shares and ends the sync, in one transaction. An account with a null `balance_cents` keeps the balance it has, or has none; an account a co-member owns is left alone. Accounts absent from the read are reconciled away, except when it is empty. False, writing nothing, when the lease is lost.';

create function public.delete_openfeed_data(p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.account_balance b
    using public.accounts a
    where a.id = b.account_id
      and a.owner_member_id = p_member_id
      and a.source = 'openfeed';
  perform public.reconcile_source_accounts(m.household_id, m.id, 'openfeed', '{}')
    from public.members m where m.id = p_member_id;
end;
$$;
comment on function public.delete_openfeed_data(uuid)
  is 'Deletes what openfeed supplied about a member''s accounts: every balance, and every account the plan does not use. An account the plan uses stays by name, stamped `deleted_from_source_at`, so the member can choose a replacement.';
revoke execute on function public.delete_openfeed_data(uuid) from public;

create function public.end_openfeed_sync(p_member_id uuid, p_lease_id uuid, p_outcome text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_outcome not in ('failed', 'paused', 'token_refused', 'revoked') then
    raise exception 'unknown openfeed sync outcome' using errcode = 'check_violation';
  end if;
  update public.openfeed_connection c set
    status = case p_outcome
      when 'failed' then c.status
      when 'paused' then 'paused'
      else 'needs_reconnect'
    end,
    grant_id = case when p_outcome = 'revoked' then null else c.grant_id end,
    lease_id = null,
    lease_expires_at = null
    where c.member_id = p_member_id and c.lease_id = p_lease_id;
  if not found then
    return false;
  end if;
  if p_outcome in ('token_refused', 'revoked') then
    delete from vault.secrets where name = 'openfeed_token:' || p_member_id::text;
  end if;
  if p_outcome = 'revoked' then
    perform public.delete_openfeed_data(p_member_id);
  end if;
  return true;
end;
$$;
comment on function public.end_openfeed_sync(uuid, uuid, text)
  is 'Ends a sync that landed nothing. `failed` only releases the connection; `paused` marks it paused; `token_refused` and `revoked` mark it as needing reconnection and delete its token, `revoked` with the member''s openfeed data. False when the lease is lost.';

create function public.clear_openfeed_connection(p_member_id uuid)
returns table (refresh_token text, grant_id text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grant_id text;
  v_token text;
begin
  delete from public.openfeed_connection c
    where c.member_id = p_member_id
    returning c.grant_id into v_grant_id;
  select decrypted_secret into v_token
    from vault.decrypted_secrets where name = 'openfeed_token:' || p_member_id::text;
  delete from public.openfeed_pending_connection p where p.member_id = p_member_id;
  delete from vault.secrets where name in (
    'openfeed_token:' || p_member_id::text,
    'openfeed_pending_token:' || p_member_id::text
  );
  perform public.delete_openfeed_data(p_member_id);
  return query select v_token, v_grant_id;
end;
$$;
comment on function public.clear_openfeed_connection(uuid)
  is 'Disconnects a member: deletes their connection, any attempt in progress, their tokens and their openfeed data, returning the token and grant so the caller can revoke them at openfeed.';

do $$
declare
  f regprocedure;
begin
  foreach f in array array[
    'public.begin_openfeed_connection(uuid, text, text, text, text)',
    'public.take_openfeed_authorization(uuid, text)',
    'public.hold_openfeed_consent(uuid, text)',
    'public.take_openfeed_consent(uuid)',
    'public.clear_expired_openfeed_attempts()',
    'public.store_openfeed_connection(uuid, text, text)',
    'public.claim_openfeed_connection(uuid)',
    'public.rotate_openfeed_token(uuid, uuid, text)',
    'public.save_openfeed_accounts(uuid, uuid, jsonb, text[])',
    'public.end_openfeed_sync(uuid, uuid, text)',
    'public.clear_openfeed_connection(uuid)'
  ]::regprocedure[]
  loop
    execute format('revoke execute on function %s from public', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ── A member's openfeed tokens go with the member ────────────────────────────

create or replace function public.clear_member_vault_secrets()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from vault.secrets
    where name in (
      'up_token:' || old.id::text,
      'up_webhook_secret:' || old.id::text,
      'openfeed_token:' || old.id::text,
      'openfeed_pending_token:' || old.id::text
    );
  return old;
end;
$$;
