create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

alter table public.faceit_player_rating_cache enable row level security;

create policy "Public can read cached FACEIT player ratings"
    on public.faceit_player_rating_cache
    for select
    to anon, authenticated
    using (true);

grant select (steamid64, faceit_elo, faceit_level, rating)
    on public.faceit_player_rating_cache
    to anon, authenticated;

create table public.faceit_player_ratings_refresh_state (
    singleton boolean primary key default true check (singleton),
    locked_until timestamptz not null default '-infinity',
    rate_limited_until timestamptz
);

insert into public.faceit_player_ratings_refresh_state (singleton)
values (true);

alter table public.faceit_player_ratings_refresh_state enable row level security;
revoke all on table public.faceit_player_ratings_refresh_state from anon, authenticated;
grant all on table public.faceit_player_ratings_refresh_state to service_role;

create or replace function public.claim_faceit_player_ratings_refresh()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_claimed boolean;
begin
    update public.faceit_player_ratings_refresh_state
    set locked_until = now() + interval '9 minutes'
    where singleton
      and locked_until <= now()
    returning true into v_claimed;

    return coalesce(v_claimed, false);
end;
$$;

revoke all on function public.claim_faceit_player_ratings_refresh() from public, anon, authenticated;
grant execute on function public.claim_faceit_player_ratings_refresh() to service_role;

create or replace function public.release_faceit_player_ratings_refresh()
returns void
language sql
security definer
set search_path = ''
as $$
    update public.faceit_player_ratings_refresh_state
    set locked_until = '-infinity'
    where singleton;
$$;

revoke all on function public.release_faceit_player_ratings_refresh() from public, anon, authenticated;
grant execute on function public.release_faceit_player_ratings_refresh() to service_role;

create or replace function public.schedule_faceit_player_ratings_refresh()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_project_url text;
    v_service_role_key text;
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

    if v_project_url is null or v_service_role_key is null then
        raise exception 'Store faceit_ratings_project_url and faceit_ratings_service_role_key in Supabase Vault first';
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
