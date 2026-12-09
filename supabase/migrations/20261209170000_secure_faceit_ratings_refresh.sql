create or replace function public.schedule_faceit_player_ratings_refresh()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_project_url text;
    v_service_role_key text;
    v_refresh_secret text;
    v_job_id bigint;
begin
    select decrypted_secret
    into v_project_url
    from vault.decrypted_secrets
    where name = 'faceit_ratings_project_url';

    select decrypted_secret
    into v_service_role_key
    from vault.decrypted_secrets
    where name = 'faceit_ratings_service_role_key';

    select decrypted_secret
    into v_refresh_secret
    from vault.decrypted_secrets
    where name = 'faceit_ratings_refresh_secret';

    if v_project_url is null
      or v_service_role_key is null
      or v_refresh_secret is null then
        raise exception 'Store the project URL, service role key, and refresh secret in Supabase Vault first';
    end if;

    for v_job_id in
        select jobid
        from cron.job
        where jobname = 'faceit-player-ratings-refresh'
    loop
        perform cron.unschedule(v_job_id);
    end loop;

    return cron.schedule(
        'faceit-player-ratings-refresh',
        '*/10 * * * *',
        $job$
            select net.http_post(
                url := (
                    select decrypted_secret
                    from vault.decrypted_secrets
                    where name = 'faceit_ratings_project_url'
                ) || '/functions/v1/faceit-player-ratings-refresh',
                headers := jsonb_build_object(
                    'Content-Type', 'application/json',
                    'apikey', (
                        select decrypted_secret
                        from vault.decrypted_secrets
                        where name = 'faceit_ratings_service_role_key'
                    ),
                    'x-faceit-ratings-refresh-secret', (
                        select decrypted_secret
                        from vault.decrypted_secrets
                        where name = 'faceit_ratings_refresh_secret'
                    )
                ),
                body := '{}'::jsonb
            );
        $job$
    );
end;
$$;

revoke all on function public.schedule_faceit_player_ratings_refresh() from public, anon, authenticated;
grant execute on function public.schedule_faceit_player_ratings_refresh() to service_role;
