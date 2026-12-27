-- Scheduled edge function calls: wait for the run to finish.
--
-- pg_net gives a request 5 seconds unless told otherwise, and records a timeout
-- in place of the response of anything slower, such as an `up-sync` of every
-- member. Each job waits 150 seconds, the longest an edge function may take to
-- respond, so `net._http_response` holds what the run answered.
--
-- This is the full definition of every job that calls an edge function. A job is
-- scheduled only where pg_cron, pg_net and its Vault secrets exist, so on plain
-- Postgres this is a no-op. It is safe to replay: `cron.schedule` updates a job
-- already registered under the name.

do $$
declare
  job record;
begin
  if (select count(*) from pg_extension where extname in ('pg_cron', 'pg_net')) < 2 then
    return;
  end if;

  for job in
    select * from (values
      ('up-sync-hourly', '0 * * * *', 'up_sync_cron', 'up-sync'),
      ('redbark-sync-hourly', '0 * * * *', 'redbark_sync_cron', 'redbark-sync'),
      ('notify-eval-daily', '0 21 * * *', 'notify_cron', 'notify-eval'),
      -- Shares up-sync's secrets: the same key, and the URL of its sibling.
      ('exchange-rate-sync', '25 */6 * * *', 'up_sync_cron', 'exchange-rate-sync')
    ) as jobs (name, schedule, secret, function)
  loop
    if (select count(*) from vault.decrypted_secrets
        where name in (job.secret || '_url', job.secret || '_key')) = 2 then
      perform cron.schedule(
        job.name,
        job.schedule,
        format(
          $cron$
          select net.http_post(
            url := (select regexp_replace(decrypted_secret, '/[^/]+/?$', %L) from vault.decrypted_secrets where name = %L),
            headers := jsonb_build_object(
              'Authorization',
              'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = %L),
              'Content-Type', 'application/json'
            ),
            body := '{}'::jsonb,
            timeout_milliseconds := 150000
          )
          $cron$,
          '/' || job.function, job.secret || '_url', job.secret || '_key'
        )
      );
    end if;
  end loop;
end $$;
