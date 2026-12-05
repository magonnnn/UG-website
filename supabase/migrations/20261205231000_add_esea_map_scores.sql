alter table public.matches
    add column if not exists team_1_map_score integer,
    add column if not exists team_2_map_score integer;
