-- Clients can call the seven RPCs below. They cannot directly read or modify
-- profiles, presence or messages, even if the API exposes additional schemas.
create schema village_private;
revoke all on schema village_private from public, anon, authenticated, service_role;

create table village_private.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  avatar text not null,
  is_open boolean not null default false,
  opened_at timestamptz,
  title text not null default '',
  description text not null default '',
  url text not null default '',
  buildings jsonb not null default '[]',
  last_spoke_at timestamptz
);

create table village_private.presence (
  player_id uuid primary key references village_private.profiles(id) on delete cascade,
  island_id uuid not null references village_private.profiles(id) on delete cascade,
  x integer not null check (x between -26 and 26),
  y integer not null check (y between -26 and 26),
  joined_at timestamptz not null,
  seen_at timestamptz not null
);
create index presence_by_island on village_private.presence (island_id, seen_at);
create index presence_by_time on village_private.presence (seen_at desc);

create table village_private.messages (
  id bigint generated always as identity primary key,
  island_id uuid not null references village_private.profiles(id) on delete cascade,
  player_id uuid not null references village_private.profiles(id) on delete cascade,
  name text not null,
  body text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index messages_by_island on village_private.messages (island_id, id desc);
create index messages_by_time on village_private.messages (created_at);
create index messages_by_player on village_private.messages (player_id);

alter table village_private.profiles enable row level security;
alter table village_private.presence enable row level security;
alter table village_private.messages enable row level security;
revoke all on all tables in schema village_private from public, anon, authenticated, service_role;
revoke all on all sequences in schema village_private from public, anon, authenticated, service_role;

create function village_private.caller() returns uuid
language plpgsql stable set search_path = '' as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  return actor;
end;
$$;

-- Only these fields can leave the database, including after future migrations.
create function village_private.profile_json(p village_private.profiles) returns jsonb
language sql immutable strict set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'avatar', p.avatar, 'is_open', p.is_open,
    'title', p.title, 'description', p.description, 'url', p.url, 'buildings', p.buildings
  );
$$;

-- Keep text single-line and reject invisible overrides of the reading direction.
create function village_private.valid_line(value text, min_length int, max_length int)
returns boolean language sql immutable set search_path = '' as $$
  select value is not null and length(value) between min_length and max_length
    and value !~ U&'[[:cntrl:]<>\061C\200B\200E\200F\2028-\202E\2066-\2069\FEFF]';
$$;

-- Closing a village sends visitors home without taking their own islands offline.
create function village_private.close_room(owner_id uuid) returns void
language plpgsql set search_path = '' as $$
begin
  update village_private.presence
  set island_id = player_id, joined_at = clock_timestamp(), x = 0, y = 6
  where island_id = owner_id and player_id <> owner_id;
  delete from village_private.messages where island_id = owner_id;
end;
$$;

create function village_private.check_buildings(p_buildings jsonb) returns void
language plpgsql immutable set search_path = '' as $$
declare
  building jsonb;
begin
  if jsonb_typeof(p_buildings) is distinct from 'array' then
    raise exception 'Invalid buildings' using errcode = '22023';
  end if;
  if jsonb_array_length(p_buildings) > 16 or octet_length(p_buildings::text) > 2048 then
    raise exception 'Too many buildings' using errcode = '22023';
  end if;
  for building in select jsonb_array_elements(p_buildings) loop
    if jsonb_typeof(building) <> 'object' then
      raise exception 'Invalid building' using errcode = '22023';
    end if;
    if building - 'guild' - 'progress' <> '{}'::jsonb
       or coalesce(building->>'guild','') not in (
         'barracks','lodge','apothecary','workshop','magetower','forge','outpost','stage','library'
       )
       or jsonb_typeof(building->'progress') is distinct from 'number'
       or (building->>'progress') !~ '^(100|[1-9]?[0-9])$' then
      raise exception 'Invalid building' using errcode = '22023';
    end if;
  end loop;
end;
$$;

-- A fresh opt-in allows time for the first heartbeat. Subsequent requests
-- cannot silently republish an island after a disconnect.
create function village_private.expired(p village_private.profiles) returns boolean
language sql stable set search_path = '' as $$
  select p.is_open and p.opened_at <= statement_timestamp() - interval '30 seconds'
    and not exists (select 1 from village_private.presence
      where player_id = p.id and seen_at > statement_timestamp() - interval '30 seconds');
$$;

revoke all on all functions in schema village_private from public, anon, authenticated, service_role;

create function public.village_me() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
begin
  return (
    select village_private.profile_json(p) ||
      case when village_private.expired(p) then '{"is_open":false}'::jsonb else '{}'::jsonb end
    from village_private.profiles p where p.id = actor
  );
end;
$$;

create function public.village_save(
  p_name text, p_avatar text, p_open boolean, p_title text,
  p_description text, p_url text, p_buildings jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  profile village_private.profiles;
begin
  p_name := btrim(p_name);
  p_title := btrim(coalesce(p_title, ''));
  p_description := btrim(coalesce(p_description, ''));
  p_url := btrim(coalesce(p_url, ''));
  if p_open is null or not village_private.valid_line(p_name, 2, 24)
     or not village_private.valid_line(p_title, 0, 64)
     or not village_private.valid_line(p_description, 0, 300) then
    raise exception 'Invalid village profile' using errcode = '22023';
  end if;
  if p_avatar is null or p_avatar not in (
    'paladin','ranger','alchemist','engineer','wizard','smith','scout','bard','monk',
    'druid','valkyrie','captain','viking','sorceress','rogue','cleric','cartographer','astronomer'
  ) then
    raise exception 'Unknown avatar' using errcode = '22023';
  end if;
  -- Restrict the authority to a hostname and optional numeric port. Credentials,
  -- backslashes, control characters and other URI schemes cannot be stored.
  if not village_private.valid_line(p_url, 0, 512) or (p_url <> '' and (
    p_url !~* '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?([/?#].*)?$'
    or p_url ~ '[[:space:]]' or strpos(p_url, chr(92)) > 0
  )) then
    raise exception 'Invalid project URL' using errcode = '22023';
  end if;

  perform village_private.check_buildings(p_buildings);
  insert into village_private.profiles (id, name, avatar, is_open, title, description, url, buildings, opened_at)
  values (actor, p_name, p_avatar, p_open, p_title, p_description, p_url, p_buildings,
          case when p_open then clock_timestamp() end)
  on conflict (id) do update set
    name = excluded.name, avatar = excluded.avatar, is_open = excluded.is_open,
    title = excluded.title, description = excluded.description, url = excluded.url,
    buildings = excluded.buildings, opened_at = excluded.opened_at
  returning * into profile;
  if not p_open then perform village_private.close_room(actor); end if;
  return village_private.profile_json(profile);
end;
$$;

-- Streaming progress must never change visibility or overwrite profile edits.
create function public.village_build(p_buildings jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  profile village_private.profiles;
begin
  perform village_private.check_buildings(p_buildings);
  select * into profile from village_private.profiles where id = actor for no key update;
  if not found then
    raise exception 'Create a profile first' using errcode = 'P0002';
  end if;
  if not profile.is_open or village_private.expired(profile) then
    raise exception 'Open your village first' using errcode = 'PT409';
  end if;
  update village_private.profiles set buildings = p_buildings where id = actor
  returning * into profile;
  return village_private.profile_json(profile);
end;
$$;

create function public.village_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  cutoff timestamptz := statement_timestamp() - interval '30 seconds';
begin
  return (
    select coalesce(jsonb_agg(online.profile order by online.seen_at desc), '[]'::jsonb)
    from (
      select h.seen_at, village_private.profile_json(p) || jsonb_build_object('visitors', (
        select count(*) from village_private.presence v
        where v.island_id = p.id and v.player_id <> p.id and v.seen_at > cutoff
      )) as profile
      from village_private.profiles p
      join village_private.presence h on h.player_id = p.id
      where p.is_open and p.id <> actor and h.seen_at > cutoff
      order by h.seen_at desc
      limit 100
    ) online
  );
end;
$$;

create function public.village_sync(p_island uuid, p_x integer, p_y integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  host village_private.profiles;
  self village_private.profiles;
  stamp timestamptz := clock_timestamp();
  cutoff timestamptz := stamp - interval '30 seconds';
  arrived timestamptz;
  players jsonb;
  messages jsonb;
begin
  if p_x is null or p_y is null or p_x not between -26 and 26 or p_y not between -26 and 26 then
    raise exception 'Invalid position' using errcode = '22023';
  end if;
  -- Acquire these locks in deterministic order before reading presence. A host
  -- may have closed a room or signed out while this request was waiting.
  perform 1 from village_private.profiles where id in (actor, p_island) order by id for no key update;
  select * into self from village_private.profiles where id = actor;
  if not found then
    raise exception 'Create a profile first' using errcode = 'P0002';
  end if;
  if village_private.expired(self) then
    update village_private.profiles set is_open = false, opened_at = null where id = actor returning * into self;
    perform village_private.close_room(actor);
  end if;

  -- The owner can travel and still host. Only its heartbeat and explicit opt-in
  -- make a village joinable. The row locks serialize a visit with closing.
  if p_island is not null and p_island <> actor then
    select p.* into host from village_private.profiles p
    join village_private.presence h on h.player_id = p.id
    where p.id = p_island and p.is_open and h.seen_at > cutoff;
  end if;
  if host.id is null then
    host := self;
    if p_island is not null and p_island <> actor then p_x := 0; p_y := 6; end if;
  end if;

  insert into village_private.presence as v (player_id, island_id, x, y, joined_at, seen_at)
  values (actor, host.id, p_x, p_y, stamp, stamp)
  on conflict (player_id) do update set
    island_id = excluded.island_id, x = excluded.x, y = excluded.y, seen_at = stamp,
    joined_at = case when v.island_id <> host.id or v.seen_at <= cutoff then stamp else v.joined_at end
  returning joined_at into arrived;

  select coalesce(jsonb_agg(person), '[]'::jsonb) into players from (
    select p.id, p.name, p.avatar, v.x, v.y
    from village_private.presence v join village_private.profiles p on p.id = v.player_id
    where v.island_id = host.id and v.seen_at > cutoff
    order by (v.player_id = actor) desc, (v.player_id = host.id) desc, v.seen_at desc
    limit 100
  ) person;

  select coalesce(jsonb_agg(msg order by msg.id), '[]'::jsonb) into messages from (
    select m.id, m.player_id, m.name, m.body, m.created_at
    from village_private.messages m
    where host.is_open and m.island_id = host.id
      and m.created_at >= greatest(arrived, stamp - interval '10 minutes')
    order by m.id desc
    limit 50
  ) msg;
  return jsonb_build_object('island', village_private.profile_json(host), 'hosting', self.is_open,
    'players', players, 'messages', messages);
end;
$$;

create function public.village_say(p_island uuid, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  room uuid;
  author text;
  cutoff timestamptz := clock_timestamp() - interval '30 seconds';
begin
  p_body := btrim(p_body);
  if not village_private.valid_line(p_body, 1, 240) then
    raise exception 'Invalid message' using errcode = '22023';
  end if;
  -- Serialize a send against moves in another tab, closing the island, and
  -- simultaneous sends. A stale chat composer must never post to a new room.
  perform 1 from village_private.profiles where id in (actor, p_island) order by id for no key update;
  select v.island_id into room from village_private.presence v
  join village_private.profiles p on p.id = v.island_id
  join village_private.presence h on h.player_id = p.id
  where v.player_id = actor and v.island_id = p_island and v.seen_at > cutoff
    and p.is_open and h.seen_at > cutoff;
  if room is null then
    raise exception 'Join an open village first' using errcode = 'PT409';
  end if;
  -- Persist the cooldown on the account so leaving and rejoining cannot reset it.
  update village_private.profiles set last_spoke_at = clock_timestamp()
  where id = actor and (last_spoke_at is null or last_spoke_at <= clock_timestamp() - interval '1 second')
  returning name into author;
  if not found then
    raise exception 'Please wait before speaking again' using errcode = 'PT429';
  end if;
  delete from village_private.messages where created_at < clock_timestamp() - interval '10 minutes';
  insert into village_private.messages (island_id, player_id, name, body)
  values (room, actor, author, p_body);
end;
$$;

create function public.village_leave() returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
begin
  update village_private.profiles set is_open = false, opened_at = null where id = actor;
  perform 1 from village_private.presence where player_id = actor or island_id = actor
    order by player_id for update;
  delete from village_private.presence where player_id = actor;
  perform village_private.close_room(actor);
end;
$$;

-- Postgres grants new functions to PUBLIC by default. Narrow both default
-- privileges and any project-specific grants before exposing the RPCs.
revoke all on function
  public.village_me(), public.village_list(), public.village_sync(uuid, integer, integer),
  public.village_save(text, text, boolean, text, text, text, jsonb),
  public.village_build(jsonb), public.village_say(uuid, text), public.village_leave()
from public, anon, authenticated, service_role;
grant execute on function
  public.village_me(), public.village_list(), public.village_sync(uuid, integer, integer),
  public.village_save(text, text, boolean, text, text, text, jsonb),
  public.village_build(jsonb), public.village_say(uuid, text), public.village_leave()
to authenticated;
