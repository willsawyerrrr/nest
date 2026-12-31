-- Schedule the hourly openfeed bank sync, ten minutes after the Up and Redbark
-- syncs.
--
-- It shares up-sync's Vault secrets: the same key, and the URL of its sibling.
-- Until a member connects, a run reads one empty table and calls nothing.
-- Without pg_cron, pg_net or those secrets this is a no-op.

do $$
begin
  if (select count(*) from pg_extension where extname in ('pg_cron', 'pg_net')) < 2 then
    return;
  end if;
  if (select count(*) from vault.decrypted_secrets
      where name in ('up_sync_cron_url', 'up_sync_cron_key')) < 2 then
    return;
  end if;

  perform cron.schedule(
    'openfeed-sync-hourly',
    '10 * * * *',
    $cron$
    select net.http_post(
      url := (select regexp_replace(decrypted_secret, '/[^/]+/?$', '/openfeed-sync') from vault.decrypted_secrets where name = 'up_sync_cron_url'),
      headers := jsonb_build_object(
        'Authorization',
        'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'up_sync_cron_key'),
        'Content-Type', 'application/json'
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 150000
    )
    $cron$
  );
end $$;
