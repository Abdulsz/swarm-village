-- Prepare multiplayer for strangers: a hostless Harbor Commons lobby, guest
-- accounts, one-to-one matching with skip, island bans, and per-account rate
-- limits that bound the compute a single account can spend.
-- The previous migration is already deployed, so everything here is additive
-- or a create-or-replace with an unchanged signature.
--
-- Destination sentinels (Supabase Auth never assigns either as a user ID):
--   00000000-0000-0000-0000-000000000000  Harbor Commons
--   ffffffff-ffff-ffff-ffff-ffffffffffff  your current one-to-one pair (village_say only)

-- A presence or message with a null island belongs to the Harbor Commons unless
-- the message has a pair. Foreign keys still cascade for every real island.
alter table village_private.presence alter column island_id drop not null;
alter table village_private.messages alter column island_id drop not null;

-- One-to-one chat rooms. A pair ends when a member skips, unmatches or lapses.
create table village_private.pairs (
  id bigint generated always as identity primary key,
  a uuid not null references village_private.profiles(id) on delete cascade,
  b uuid not null references village_private.profiles(id) on delete cascade,
  created_at timestamptz not null,
  ended_at timestamptz,
  ended_by uuid,
  check (a <> b)
);
create index pairs_by_a on village_private.pairs (a);
create index pairs_by_b on village_private.pairs (b);
create index pairs_ended on village_private.pairs (ended_at) where ended_at is not null;
create index pairs_open on village_private.pairs (created_at) where ended_at is null;

alter table village_private.messages
  add column pair_id bigint references village_private.pairs(id) on delete cascade;
create index messages_by_pair on village_private.messages (pair_id, id desc) where pair_id is not null;
-- Commons messages have neither an island nor a pair. Without this index the
-- commons read would scan every pair message too.
create index messages_in_commons on village_private.messages (id desc)
  where island_id is null and pair_id is null;

-- A host's ban keeps a removed visitor off that island, and out of each
-- other's matches, until it expires.
create table village_private.bans (
  island_id uuid not null references village_private.profiles(id) on delete cascade,
  player_id uuid not null references village_private.profiles(id) on delete cascade,
  until timestamptz not null,
  primary key (island_id, player_id)
);
create index bans_by_player on village_private.bans (player_id);
create index bans_by_time on village_private.bans (until);

-- A player's own block lasts 24 hours: the two are never matched again in that
-- time. Three distinct blockers within an hour mute the blocked player for an
-- hour in the commons and in pairs, and keep them out of matching.
create table village_private.blocks (
  blocker uuid not null references village_private.profiles(id) on delete cascade,
  blocked uuid not null references village_private.profiles(id) on delete cascade,
  at timestamptz not null,
  until timestamptz not null,
  primary key (blocker, blocked)
);
create index blocks_by_blocked on village_private.blocks (blocked, at);
create index blocks_by_time on village_private.blocks (until);

-- Rate-limit state and matchmaking live on the profile row. None of these
-- columns leave the database because profile_json lists public fields explicitly.
alter table village_private.profiles
  add column last_sync_at timestamptz,
  add column sync_due boolean not null default false,
  add column hop_recent timestamptz[] not null default '{}',
  add column last_list_at timestamptz,
  add column last_commons_at timestamptz,
  add column chat_recent timestamptz[] not null default '{}',
  add column save_recent timestamptz[] not null default '{}',
  add column match_recent timestamptz[] not null default '{}',
  add column waiting_since timestamptz,
  add column pair_id bigint references village_private.pairs(id) on delete set null,
  add column recent_partners jsonb not null default '[]',
  add column muted_until timestamptz;
create index profiles_waiting on village_private.profiles (waiting_since, id) where waiting_since is not null;
create index profiles_by_pair on village_private.profiles (pair_id) where pair_id is not null;

alter table village_private.pairs enable row level security;
alter table village_private.bans enable row level security;
alter table village_private.blocks enable row level security;
revoke all on all tables in schema village_private from public, anon, authenticated, service_role;
revoke all on all sequences in schema village_private from public, anon, authenticated, service_role;

-- Supabase anonymous sign-ins are guests: they may chat in the commons and in
-- pairs and visit islands, but only email accounts may open an island.
create function village_private.guest() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(auth.jwt()->>'is_anonymous', 'false') = 'true';
$$;

create function village_private.commons_id() returns uuid
language sql immutable set search_path = '' as $$
  select '00000000-0000-0000-0000-000000000000'::uuid;
$$;

create function village_private.pair_room_id() returns uuid
language sql immutable set search_path = '' as $$
  select 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid;
$$;

-- The commons has the same shape as an island so clients can render it alike.
create function village_private.commons_json() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'id', village_private.commons_id(), 'name', 'Harbor Commons', 'avatar', null,
    'is_open', true, 'commons', true, 'title', '', 'description', '', 'url', '',
    'buildings', '[]'::jsonb
  );
$$;

create function village_private.banned(p_island uuid, p_player uuid, p_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from village_private.bans
    where island_id = p_island and player_id = p_player and until > p_at);
$$;

-- Keep only the timestamps inside the window, oldest first.
create function village_private.recent(p_times timestamptz[], p_since timestamptz)
returns timestamptz[] language sql immutable set search_path = '' as $$
  select coalesce(array_agg(t order by t), '{}') from unnest(p_times) t where t > p_since;
$$;

-- Remember the last three partners for ten minutes so skip finds someone new.
create function village_private.remember(p_recent jsonb, p_partner uuid, p_at timestamptz)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce((
    select jsonb_agg(kept.e order by (kept.e->>'at')::timestamptz)
    from (
      select e from jsonb_array_elements(p_recent) e
      where e->>'id' <> p_partner::text and (e->>'at')::timestamptz > p_at - interval '10 minutes'
      order by (e->>'at')::timestamptz desc
      limit 2
    ) kept
  ), '[]'::jsonb) || jsonb_build_array(jsonb_build_object('id', p_partner, 'at', p_at));
$$;

-- Two players avoid each other after a recent pair, or while an island ban or
-- a block stands either way.
create function village_private.avoids(p_a uuid, p_b uuid, p_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from village_private.profiles p, jsonb_array_elements(p.recent_partners) e
    where p.id in (p_a, p_b)
      and e->>'id' = (case when p.id = p_a then p_b else p_a end)::text
      and (e->>'at')::timestamptz > p_at - interval '10 minutes'
  ) or exists (
    select 1 from village_private.bans
    where until > p_at and ((island_id = p_a and player_id = p_b) or (island_id = p_b and player_id = p_a))
  ) or exists (
    select 1 from village_private.blocks
    where until > p_at and ((blocker = p_a and blocked = p_b) or (blocker = p_b and blocked = p_a))
  );
$$;

create function village_private.muted(p_player uuid, p_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from village_private.profiles where id = p_player and muted_until > p_at);
$$;

-- Whether a heartbeat may run now. sync_due (set after a budgeted chat, match,
-- skip or block) waives the 1.5-second floor, but never below half a second.
create function village_private.sync_allowed(p village_private.profiles, p_hop boolean, p_at timestamptz)
returns boolean language sql immutable set search_path = '' as $$
  select p.last_sync_at is null or p.last_sync_at <= p_at - interval '1.5 seconds'
    or (p.sync_due and p.last_sync_at <= p_at - interval '0.5 seconds')
    or (p_hop and cardinality(village_private.recent(p.hop_recent, p_at - interval '1 minute')) < 20);
$$;

-- Whether p_actor may speak in p_island now (an island, the commons or the pair).
create function village_private.can_say(p_actor uuid, p_island uuid, p_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(case
    when p_island = village_private.pair_room_id() then exists (
      select 1 from village_private.pairs r join village_private.profiles p on p.pair_id = r.id
      where p.id = p_actor and r.ended_at is null)
    when p_island = village_private.commons_id() then exists (
      select 1 from village_private.presence
      where player_id = p_actor and island_id is null and seen_at > p_at - interval '30 seconds')
    else exists (
      select 1 from village_private.presence v
      join village_private.profiles p on p.id = v.island_id
      join village_private.presence h on h.player_id = p.id
      where v.player_id = p_actor and v.island_id = p_island and v.seen_at > p_at - interval '30 seconds'
        and p.is_open and h.seen_at > p_at - interval '30 seconds')
      and not village_private.banned(p_island, p_actor, p_at)
  end, false);
$$;

-- The caller's row must already be locked. Pair with the longest-waiting live
-- player. SKIP LOCKED never waits, so concurrent matchers cannot deadlock, and
-- a candidate claimed by another transaction can never be paired twice.
create function village_private.try_pair(p_actor uuid, p_at timestamptz) returns bigint
language plpgsql set search_path = '' as $$
declare
  partner uuid;
  room bigint;
begin
  -- Muted players wait without being paired until the mute ends.
  if village_private.muted(p_actor, p_at) then
    return null;
  end if;
  select p.id into partner from village_private.profiles p
  join village_private.presence h on h.player_id = p.id
  where p.waiting_since is not null and p.pair_id is null and p.id <> p_actor
    and h.seen_at > p_at - interval '30 seconds'
    and (p.muted_until is null or p.muted_until <= p_at)
    and not village_private.avoids(p_actor, p.id, p_at)
  order by p.waiting_since, p.id
  limit 1
  for no key update of p skip locked;
  if partner is null then
    return null;
  end if;
  insert into village_private.pairs (a, b, created_at) values (p_actor, partner, p_at)
  returning id into room;
  update village_private.profiles set waiting_since = null, pair_id = room
  where id in (p_actor, partner);
  return room;
end;
$$;

-- The caller's row must already be locked. Only the pair row and the caller's
-- own row change, so ending a pair never waits for the partner's row.
create function village_private.leave_pair(p_actor uuid, p_at timestamptz) returns void
language plpgsql set search_path = '' as $$
declare
  pair village_private.pairs;
begin
  select r.* into pair from village_private.pairs r
  join village_private.profiles p on p.pair_id = r.id where p.id = p_actor;
  if found then
    update village_private.pairs set ended_at = p_at, ended_by = p_actor
    where id = pair.id and ended_at is null;
    update village_private.profiles
    set recent_partners = village_private.remember(recent_partners,
      case when pair.a = p_actor then pair.b else pair.a end, p_at)
    where id = p_actor;
  end if;
  update village_private.profiles set pair_id = null, waiting_since = null where id = p_actor;
end;
$$;

-- Volatile so it sees a pair inserted earlier in the same transaction.
create function village_private.match_json(p_actor uuid, p_room bigint) returns jsonb
language sql volatile set search_path = '' as $$
  select case when p_room is null then jsonb_build_object('status', 'waiting') else (
    select jsonb_build_object('status', 'matched', 'room', r.id,
      'partner', jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar))
    from village_private.pairs r
    join village_private.profiles p on p.id = case when r.a = p_actor then r.b else r.a end
    where r.id = p_room
  ) end;
$$;

-- Lock the caller, count this call against the shared match and skip budget
-- of 20 per minute, and return the locked row.
create function village_private.match_budget(p_actor uuid, p_at timestamptz)
returns village_private.profiles language plpgsql set search_path = '' as $$
declare
  self village_private.profiles;
begin
  select * into self from village_private.profiles where id = p_actor for no key update;
  if not found then
    raise exception 'Create a profile first' using errcode = 'P0002';
  end if;
  if cardinality(village_private.recent(self.match_recent, p_at - interval '1 minute')) >= 20 then
    raise exception 'Please wait before matching again' using errcode = 'PT429';
  end if;
  update village_private.profiles
  set match_recent = village_private.recent(match_recent, p_at - interval '1 minute') || p_at, sync_due = true
  where id = p_actor returning * into self;
  return self;
end;
$$;

-- Opportunistic, index-backed cleanup with probability p_chance: about one send
-- in ten and one heartbeat in fifty. Each pass touches a bounded number of rows
-- and skips rows other transactions hold, so it never waits or deadlocks.
-- Visibility never depends on it because every read filters by time.
create function village_private.sweep(p_at timestamptz, p_chance double precision) returns void
language plpgsql set search_path = '' as $$
declare
  stale timestamptz := p_at - interval '30 seconds';
begin
  if random() >= p_chance then
    return;
  end if;
  delete from village_private.messages where id in (
    select id from village_private.messages where created_at < p_at - interval '10 minutes'
    order by created_at limit 500 for update skip locked);
  -- Pairs whose members both stopped sending heartbeats.
  update village_private.pairs set ended_at = p_at where id in (
    select r.id from village_private.pairs r
    where r.ended_at is null and r.created_at <= stale
      and not exists (select 1 from village_private.presence where player_id = r.a and seen_at > stale)
      and not exists (select 1 from village_private.presence where player_id = r.b and seen_at > stale)
    order by r.created_at limit 100 for no key update skip locked);
  delete from village_private.pairs where id in (
    select id from village_private.pairs where ended_at < p_at - interval '10 minutes'
    order by ended_at limit 100 for update skip locked);
  -- Players who left the queue by disappearing.
  update village_private.profiles set waiting_since = null where id in (
    select p.id from village_private.profiles p
    where p.waiting_since is not null and p.waiting_since <= stale
      and not exists (select 1 from village_private.presence where player_id = p.id and seen_at > stale)
    order by p.waiting_since limit 100 for no key update skip locked);
  delete from village_private.bans where (island_id, player_id) in (
    select island_id, player_id from village_private.bans where until <= p_at
    order by until limit 100 for update skip locked);
  delete from village_private.blocks where (blocker, blocked) in (
    select blocker, blocked from village_private.blocks where until <= p_at
    order by until limit 100 for update skip locked);
end;
$$;

-- Supabase keeps anonymous users until deleted. Remove guests idle for a week,
-- a bounded batch per run; their profiles, presence, pairs and messages
-- cascade. Runs as the migration owner (pg_cron, below), never from clients.
create function village_private.purge_guests() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
begin
  delete from auth.users where id in (
    select id from auth.users
    where is_anonymous and coalesce(last_sign_in_at, created_at) < now() - interval '7 days'
    limit 1000);
  get diagnostics removed = row_count;
  return removed;
end;
$$;

revoke all on all functions in schema village_private from public, anon, authenticated, service_role;

-- Ten saves per minute bound profile spam and name flipping. Guests may save a
-- name and avatar but cannot open an island.
create or replace function public.village_save(
  p_name text, p_avatar text, p_open boolean, p_title text,
  p_description text, p_url text, p_buildings jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
  profile village_private.profiles;
  saves timestamptz[];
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
  if not village_private.valid_line(p_url, 0, 512) or (p_url <> '' and (
    p_url !~* '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?([/?#].*)?$'
    or p_url ~ '[[:space:]]' or strpos(p_url, chr(92)) > 0
  )) then
    raise exception 'Invalid project URL' using errcode = '22023';
  end if;
  perform village_private.check_buildings(p_buildings);
  if p_open and village_private.guest() then
    raise exception 'Guests cannot open an island' using errcode = 'PT403';
  end if;

  select save_recent into saves from village_private.profiles where id = actor for no key update;
  saves := village_private.recent(coalesce(saves, '{}'), stamp - interval '1 minute');
  if cardinality(saves) >= 10 then
    raise exception 'Please wait before saving again' using errcode = 'PT429';
  end if;

  insert into village_private.profiles (id, name, avatar, is_open, title, description, url, buildings, opened_at, save_recent)
  values (actor, p_name, p_avatar, p_open, p_title, p_description, p_url, p_buildings,
          case when p_open then stamp end, saves || stamp)
  on conflict (id) do update set
    name = excluded.name, avatar = excluded.avatar, is_open = excluded.is_open,
    title = excluded.title, description = excluded.description, url = excluded.url,
    buildings = excluded.buildings, opened_at = excluded.opened_at, save_recent = excluded.save_recent
  returning * into profile;
  if not p_open then perform village_private.close_room(actor); end if;
  return village_private.profile_json(profile);
end;
$$;

create or replace function public.village_build(p_buildings jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  profile village_private.profiles;
begin
  perform village_private.check_buildings(p_buildings);
  if village_private.guest() then
    raise exception 'Guests cannot open an island' using errcode = 'PT403';
  end if;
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

-- One discovery refresh per five seconds per account. Requires a profile so
-- the limit has a row to live on.
create or replace function public.village_list() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
  cutoff timestamptz := statement_timestamp() - interval '30 seconds';
begin
  update village_private.profiles set last_list_at = stamp
  where id = actor and (last_list_at is null or last_list_at <= stamp - interval '5 seconds');
  if not found then
    if exists (select 1 from village_private.profiles where id = actor) then
      raise exception 'Please wait before refreshing' using errcode = 'PT429';
    end if;
    raise exception 'Create a profile first' using errcode = 'P0002';
  end if;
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

-- p_island: null or your own ID for home, the nil UUID for the Harbor Commons,
-- or another player's open island. A refused destination falls back to home and
-- reports why in "refused": unavailable, banned or full.
-- Heartbeats closer than 1.5 seconds fail fast with PT429 unless the caller
-- changes room (at most 20 times a minute) or just spoke, matched or kicked.
-- The "match" field reports the one-to-one chat, which is independent of the
-- room the player stands in. While waiting, every sync retries matching.
create or replace function public.village_sync(p_island uuid, p_x integer, p_y integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  host village_private.profiles;
  self village_private.profiles;
  pair village_private.pairs;
  partner uuid;
  in_commons boolean := false;
  hop boolean;
  room uuid;
  island jsonb;
  refused text;
  pairing jsonb;
  stamp timestamptz := clock_timestamp();
  cutoff timestamptz := stamp - interval '30 seconds';
  arrived timestamptz;
  players jsonb;
  messages jsonb;
begin
  if p_x is null or p_y is null or p_x not between -26 and 26 or p_y not between -26 and 26 then
    raise exception 'Invalid position' using errcode = '22023';
  end if;
  -- Check the caller's own budget before touching anyone else's row, so a
  -- flood aimed at another island fails without locking its host.
  hop := not exists (select 1 from village_private.presence where player_id = actor
    and island_id is not distinct from case when p_island = village_private.commons_id() then null
      else coalesce(p_island, actor) end);
  select * into self from village_private.profiles where id = actor;
  if not found then
    raise exception 'Create a profile first' using errcode = 'P0002';
  end if;
  if not village_private.sync_allowed(self, hop, stamp) then
    raise exception 'Please wait before syncing again' using errcode = 'PT429';
  end if;
  -- Lock in a fixed order: a host may have closed a room or signed out while
  -- this request was waiting. Re-check the budget under the lock.
  perform 1 from village_private.profiles where id in (actor, p_island) order by id for no key update;
  update village_private.profiles p set last_sync_at = stamp, sync_due = false,
    hop_recent = case when hop then village_private.recent(hop_recent, stamp - interval '1 minute') || stamp
      else hop_recent end
  where p.id = actor and village_private.sync_allowed(p, hop, stamp)
  returning * into self;
  if not found then
    raise exception 'Please wait before syncing again' using errcode = 'PT429';
  end if;
  if village_private.expired(self) then
    update village_private.profiles set is_open = false, opened_at = null where id = actor returning * into self;
    perform village_private.close_room(actor);
  end if;

  -- A full room never turns away someone who is already in it.
  if p_island = village_private.commons_id() then
    if not exists (select 1 from village_private.presence
          where player_id = actor and island_id is null and seen_at > cutoff)
       and (select count(*) from village_private.presence
        where island_id is null and player_id <> actor and seen_at > cutoff) >= 100 then
      refused := 'full';
    else
      in_commons := true;
    end if;
  elsif p_island is not null and p_island <> actor then
    select p.* into host from village_private.profiles p
    join village_private.presence h on h.player_id = p.id
    where p.id = p_island and p.is_open and h.seen_at > cutoff;
    if host.id is null then
      refused := 'unavailable';
    elsif village_private.banned(host.id, actor, stamp) then
      host := null;
      refused := 'banned';
    elsif not exists (select 1 from village_private.presence
          where player_id = actor and island_id = host.id and seen_at > cutoff)
       and (select count(*) from village_private.presence
           where island_id = host.id and player_id <> actor and seen_at > cutoff) >= 100 then
      host := null;
      refused := 'full';
    end if;
  end if;

  if in_commons then
    island := village_private.commons_json();
  else
    if host.id is null then
      host := self;
      if p_island is not null and p_island <> actor then p_x := 0; p_y := 6; end if;
    end if;
    room := host.id;
    island := village_private.profile_json(host);
  end if;

  insert into village_private.presence as v (player_id, island_id, x, y, joined_at, seen_at)
  values (actor, room, p_x, p_y, stamp, stamp)
  on conflict (player_id) do update set
    island_id = excluded.island_id, x = excluded.x, y = excluded.y, seen_at = stamp,
    joined_at = case when v.island_id is distinct from excluded.island_id or v.seen_at <= cutoff
      then stamp else v.joined_at end
  returning joined_at into arrived;

  select coalesce(jsonb_agg(person), '[]'::jsonb) into players from (
    select p.id, p.name, p.avatar, v.x, v.y
    from village_private.presence v join village_private.profiles p on p.id = v.player_id
    where v.island_id is not distinct from room and v.seen_at > cutoff
    order by (v.player_id = actor) desc, (v.player_id is not distinct from room) desc, v.seen_at desc
    limit 100
  ) person;

  -- Two branches so each uses its own index: messages_in_commons for the
  -- commons, messages_by_island for an island.
  if in_commons then
    select coalesce(jsonb_agg(msg order by msg.id), '[]'::jsonb) into messages from (
      select m.id, m.player_id, m.name, m.body, m.created_at
      from village_private.messages m
      where m.island_id is null and m.pair_id is null
        and m.created_at >= greatest(arrived, stamp - interval '10 minutes')
      order by m.id desc
      limit 50
    ) msg;
  else
    select coalesce(jsonb_agg(msg order by msg.id), '[]'::jsonb) into messages from (
      select m.id, m.player_id, m.name, m.body, m.created_at
      from village_private.messages m
      where host.is_open and m.island_id = room and m.pair_id is null
        and m.created_at >= greatest(arrived, stamp - interval '10 minutes')
      order by m.id desc
      limit 50
    ) msg;
  end if;

  if self.pair_id is null and self.waiting_since is not null then
    perform village_private.try_pair(actor, stamp);
    select * into self from village_private.profiles where id = actor;
  end if;
  if self.pair_id is not null then
    select * into pair from village_private.pairs where id = self.pair_id;
    partner := case when pair.a = actor then pair.b else pair.a end;
    -- A pair expires when the partner's presence lapses. New pairs get a grace
    -- period for the partner's first heartbeat.
    if pair.ended_at is null and pair.created_at <= cutoff and not exists (
      select 1 from village_private.presence where player_id = partner and seen_at > cutoff
    ) then
      update village_private.pairs set ended_at = stamp, ended_by = partner
      where id = pair.id and ended_at is null;
      pair.ended_at := stamp;
    end if;
    if pair.ended_at is not null and not exists (
      select 1 from jsonb_array_elements(self.recent_partners) e where e->>'id' = partner::text
    ) then
      update village_private.profiles
      set recent_partners = village_private.remember(recent_partners, partner, stamp) where id = actor;
    end if;
    select jsonb_build_object(
      'state', case when pair.ended_at is null then 'matched' else 'partner_left' end,
      'partner_left', pair.ended_at is not null,
      'room', pair.id,
      'partner', jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar),
      'messages', (
        select coalesce(jsonb_agg(msg order by msg.id), '[]'::jsonb) from (
          select m.id, m.player_id, m.name, m.body, m.created_at
          from village_private.messages m
          where m.pair_id = pair.id and m.created_at >= greatest(pair.created_at, stamp - interval '10 minutes')
          order by m.id desc
          limit 50
        ) msg
      )
    ) into pairing
    from village_private.profiles p where p.id = partner;
  elsif self.waiting_since is not null then
    pairing := jsonb_build_object('state', 'waiting', 'partner_left', false);
  end if;
  perform village_private.sweep(stamp, 0.02);

  return jsonb_build_object('island', island, 'hosting', self.is_open,
    'players', players, 'messages', messages, 'refused', refused, 'match', pairing);
end;
$$;

-- At most one message per second and ten per 30 seconds per account, across
-- every room and pair. The windows live on the profile, so switching rooms
-- cannot reset them. p_island is a host's ID, the commons ID or the pair ID.
create or replace function public.village_say(p_island uuid, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
  cutoff timestamptz := stamp - interval '30 seconds';
  in_commons boolean := coalesce(p_island = village_private.commons_id(), false);
  in_pair boolean := coalesce(p_island = village_private.pair_room_id(), false);
  pair_room bigint;
  profile village_private.profiles;
  sent timestamptz[];
begin
  p_body := btrim(p_body);
  if not village_private.valid_line(p_body, 1, 240) then
    raise exception 'Invalid message' using errcode = '22023';
  end if;
  -- Authorize and rate-limit the caller before locking the host's row, then
  -- check again under the lock: closing an island or a stale chat composer
  -- must never post to a room the caller has left.
  for pass in 1..2 loop
    if not village_private.can_say(actor, p_island, stamp) then
      raise exception 'Join an open village first' using errcode = 'PT409';
    end if;
    select * into profile from village_private.profiles where id = actor;
    if (in_commons or in_pair) and profile.muted_until > stamp then
      raise exception 'You are muted for now' using errcode = 'PT403';
    end if;
    sent := village_private.recent(profile.chat_recent, cutoff);
    if profile.last_spoke_at > stamp - interval '1 second' or cardinality(sent) >= 10 then
      raise exception 'Please wait before speaking again' using errcode = 'PT429';
    end if;
    if pass = 1 then
      perform 1 from village_private.profiles where id in (actor, p_island) order by id for no key update;
    end if;
  end loop;
  if in_pair then
    select r.id into pair_room from village_private.pairs r
    join village_private.profiles p on p.pair_id = r.id
    where p.id = actor and r.ended_at is null;
  end if;
  update village_private.profiles set last_spoke_at = stamp, chat_recent = sent || stamp, sync_due = true
  where id = actor;
  perform village_private.sweep(stamp, 0.1);
  insert into village_private.messages (island_id, pair_id, player_id, name, body)
  values (case when in_commons or in_pair then null else p_island end, pair_room, actor, profile.name, p_body);
end;
$$;

-- A host removes a visitor: send them home, delete their messages in this room
-- and keep them off this island and out of the host's matches for 30 minutes.
-- The commons and pairs have no host. In a pair, use skip instead.
create function public.village_kick(p_player uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
begin
  if p_player is null or p_player = actor then
    raise exception 'Invalid player' using errcode = '22023';
  end if;
  -- Authorize before locking the visitor's row.
  if not exists (select 1 from village_private.presence where player_id = p_player and island_id = actor) then
    raise exception 'That player is not on your island' using errcode = 'PT404';
  end if;
  perform 1 from village_private.profiles where id in (actor, p_player) order by id for no key update;
  update village_private.presence set island_id = player_id, joined_at = stamp, x = 0, y = 6
  where player_id = p_player and island_id = actor;
  if not found then
    raise exception 'That player is not on your island' using errcode = 'PT404';
  end if;
  insert into village_private.bans (island_id, player_id, until)
  values (actor, p_player, stamp + interval '30 minutes')
  on conflict (island_id, player_id) do update set until = excluded.until;
  delete from village_private.messages where island_id = actor and player_id = p_player;
end;
$$;

-- Block a player for 24 hours: the two are never matched in that time, and a
-- current pair with them ends (the caller then skips to find someone new).
-- Shares the match budget of 20 calls per minute. Three distinct blockers
-- within an hour mute the blocked player for an hour: no messages in the
-- commons or in pairs, and no matching. Blocking an unknown ID does nothing.
create function public.village_block(p_player uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
  self village_private.profiles;
begin
  if p_player is null or p_player = actor then
    raise exception 'Invalid player' using errcode = '22023';
  end if;
  self := village_private.match_budget(actor, stamp);
  if not exists (select 1 from village_private.profiles where id = p_player) then
    return;
  end if;
  insert into village_private.blocks (blocker, blocked, at, until)
  values (actor, p_player, stamp, stamp + interval '24 hours')
  on conflict (blocker, blocked) do update set at = excluded.at, until = excluded.until;
  if exists (select 1 from village_private.pairs r
      where r.id = self.pair_id and r.ended_at is null and p_player in (r.a, r.b)) then
    perform village_private.leave_pair(actor, stamp);
  end if;
  if (select count(*) from village_private.blocks
      where blocked = p_player and at > stamp - interval '1 hour') >= 3 then
    update village_private.profiles set muted_until = greatest(muted_until, stamp + interval '1 hour')
    where id = p_player;
  end if;
end;
$$;

-- Headcount for the commons, at most once per five seconds per account.
create function public.village_commons() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
begin
  update village_private.profiles set last_commons_at = stamp
  where id = actor and (last_commons_at is null or last_commons_at <= stamp - interval '5 seconds');
  if not found then
    if exists (select 1 from village_private.profiles where id = actor) then
      raise exception 'Please wait before refreshing' using errcode = 'PT429';
    end if;
    raise exception 'Create a profile first' using errcode = 'P0002';
  end if;
  return village_private.commons_json() || jsonb_build_object('players', (
    select count(*) from village_private.presence
    where island_id is null and seen_at > stamp - interval '30 seconds'
  ));
end;
$$;

-- Join the one-to-one queue and pair immediately when someone is waiting.
-- Returns {status: waiting} or {status: matched, room, partner: {id, name, avatar}}.
create function public.village_match() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
  self village_private.profiles := village_private.match_budget(actor, stamp);
  room bigint;
begin
  if self.pair_id is not null then
    if exists (select 1 from village_private.pairs where id = self.pair_id and ended_at is null) then
      return village_private.match_json(actor, self.pair_id);
    end if;
    perform village_private.leave_pair(actor, stamp);
  end if;
  update village_private.profiles set waiting_since = coalesce(waiting_since, stamp) where id = actor;
  room := village_private.try_pair(actor, stamp);
  return village_private.match_json(actor, room);
end;
$$;

-- Leave the current pair (the partner sees partner_left on their next sync)
-- and look for someone new who is not one of the last three partners.
create function public.village_skip() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
  self village_private.profiles := village_private.match_budget(actor, stamp);
  room bigint;
begin
  perform village_private.leave_pair(actor, stamp);
  update village_private.profiles set waiting_since = stamp where id = actor;
  room := village_private.try_pair(actor, stamp);
  return village_private.match_json(actor, room);
end;
$$;

-- Leave the queue and any pair. Unbudgeted, so it never waives the heartbeat
-- floor (sync_due).
create function public.village_unmatch() returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
begin
  perform 1 from village_private.profiles where id = actor for no key update;
  perform village_private.leave_pair(actor, stamp);
end;
$$;

create or replace function public.village_leave() returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
begin
  update village_private.profiles set is_open = false, opened_at = null where id = actor;
  perform village_private.leave_pair(actor, clock_timestamp());
  perform 1 from village_private.presence where player_id = actor or island_id = actor
    order by player_id for update;
  delete from village_private.presence where player_id = actor;
  perform village_private.close_room(actor);
end;
$$;

revoke all on function
  public.village_me(), public.village_list(), public.village_sync(uuid, integer, integer),
  public.village_save(text, text, boolean, text, text, text, jsonb),
  public.village_build(jsonb), public.village_say(uuid, text), public.village_leave(),
  public.village_kick(uuid), public.village_commons(),
  public.village_match(), public.village_skip(), public.village_unmatch(), public.village_block(uuid)
from public, anon, authenticated, service_role;
grant execute on function
  public.village_me(), public.village_list(), public.village_sync(uuid, integer, integer),
  public.village_save(text, text, boolean, text, text, text, jsonb),
  public.village_build(jsonb), public.village_say(uuid, text), public.village_leave(),
  public.village_kick(uuid), public.village_commons(),
  public.village_match(), public.village_skip(), public.village_unmatch(), public.village_block(uuid)
to authenticated;
revoke all on all functions in schema village_private from public, anon, authenticated, service_role;

-- Purge idle guests daily, but only where pg_cron is installed (enable it under
-- Database -> Extensions first; without it this block does nothing).
do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $job$select cron.schedule('village-purge-guests', '17 4 * * *',
      'select village_private.purge_guests()')$job$;
  end if;
end
$cron$;
