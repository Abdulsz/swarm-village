-- Shared towns: builders who are chatting with each other (in the same room,
-- or as one-to-one partners) can see each other's guild buildings and how busy
-- they are. A town holds exactly what check_buildings allows: up to 16 guild
-- types with integer progress. Nothing else of the profile is exposed, and a
-- town never appears in discovery. Guests may share a town.
-- Everything here is additive or a create-or-replace with an unchanged signature.

-- town is null when not sharing. A town is fresh for two minutes after the
-- last share, so a client that stops refreshing stops being visible.
alter table village_private.profiles
  add column town jsonb,
  add column town_at timestamptz,
  add column last_town_share_at timestamptz,
  add column last_town_read_at timestamptz;

-- Two players are estranged while an island ban or a block stands in either direction.
create function village_private.estranged(p_a uuid, p_b uuid, p_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from village_private.bans
    where until > p_at and ((island_id = p_a and player_id = p_b) or (island_id = p_b and player_id = p_a)))
  or exists (select 1 from village_private.blocks
    where until > p_at and ((blocker = p_a and blocked = p_b) or (blocker = p_b and blocked = p_a)));
$$;

-- {working, total} when the town is fresh, otherwise null.
create function village_private.town_summary(p_town jsonb, p_town_at timestamptz, p_at timestamptz)
returns jsonb language sql immutable set search_path = '' as $$
  select case when p_town is not null and p_town_at > p_at - interval '2 minutes' then
    jsonb_build_object(
      'working', (select count(*) from jsonb_array_elements(p_town) b where (b->>'progress')::int < 100),
      'total', jsonb_array_length(p_town))
  end;
$$;

-- What p_viewer may see of p_player's town: the summary, unless a ban stands
-- between them. Callers only pass players who already share a room or pair.
create function village_private.town_busy(
  p_viewer uuid, p_player uuid, p_town jsonb, p_town_at timestamptz, p_at timestamptz
) returns jsonb language sql stable set search_path = '' as $$
  select case when p_town is null then null
    when p_viewer = p_player or not village_private.estranged(p_viewer, p_player, p_at)
      then village_private.town_summary(p_town, p_town_at, p_at)
  end;
$$;

-- Volatile so it sees a pair inserted earlier in the same transaction.
create or replace function village_private.match_json(p_actor uuid, p_room bigint) returns jsonb
language sql volatile set search_path = '' as $$
  select case when p_room is null then jsonb_build_object('status', 'waiting') else (
    select jsonb_build_object('status', 'matched', 'room', r.id,
      'partner', jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar,
        'busy', village_private.town_busy(p_actor, p.id, p.town, p.town_at, clock_timestamp())))
    from village_private.pairs r
    join village_private.profiles p on p.id = case when r.a = p_actor then r.b else r.a end
    where r.id = p_room
  ) end;
$$;

revoke all on all functions in schema village_private from public, anon, authenticated, service_role;

-- Share (or, with null, stop sharing) the caller's town. One share per three
-- seconds per account. Stopping is allowed sooner while a town is shared, so
-- withdrawing consent is never throttled.
create function public.village_town_share(p_buildings jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
  stop boolean := p_buildings is null or jsonb_typeof(p_buildings) = 'null';
begin
  if not stop then
    perform village_private.check_buildings(p_buildings);
  end if;
  update village_private.profiles
  set town = case when stop then null else p_buildings end,
    town_at = case when stop then null else stamp end,
    last_town_share_at = stamp
  where id = actor and (last_town_share_at is null or last_town_share_at <= stamp - interval '3 seconds'
    or (stop and town is not null));
  if not found then
    if exists (select 1 from village_private.profiles where id = actor) then
      raise exception 'Please wait before sharing again' using errcode = 'PT429';
    end if;
    raise exception 'Create a profile first' using errcode = 'P0002';
  end if;
end;
$$;

-- Read another builder's town: {id, name, avatar, buildings, working, total}.
-- Only while their town is fresh and both players stand in the same room with
-- fresh presence, or they are the caller's current pair partner, and no ban
-- stands between them. Every refusal is the same PT404. One read per second.
create function public.village_town(p_player uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
  stamp timestamptz := clock_timestamp();
  cutoff timestamptz := stamp - interval '30 seconds';
  target village_private.profiles;
  summary jsonb;
begin
  update village_private.profiles set last_town_read_at = stamp
  where id = actor and (last_town_read_at is null or last_town_read_at <= stamp - interval '1 second');
  if not found then
    if exists (select 1 from village_private.profiles where id = actor) then
      raise exception 'Please wait before looking again' using errcode = 'PT429';
    end if;
    raise exception 'Create a profile first' using errcode = 'P0002';
  end if;

  select * into target from village_private.profiles where id = p_player;
  summary := village_private.town_summary(target.town, target.town_at, stamp);
  if summary is null or (p_player <> actor and (
    village_private.estranged(actor, p_player, stamp)
    or not (
      exists (select 1 from village_private.presence me
        join village_private.presence them on them.player_id = p_player
        where me.player_id = actor and me.seen_at > cutoff and them.seen_at > cutoff
          and me.island_id is not distinct from them.island_id)
      or exists (select 1 from village_private.profiles s
        join village_private.pairs r on r.id = s.pair_id
        where s.id = actor and r.ended_at is null and p_player in (r.a, r.b))
    ))) then
    raise exception 'That builder is not sharing a town with you' using errcode = 'PT404';
  end if;
  return jsonb_build_object('id', target.id, 'name', target.name, 'avatar', target.avatar,
    'buildings', target.town) || summary;
end;
$$;

-- Identical to the previous migration's version except that each player and
-- the pair partner carry "busy": {working, total} while their town is fresh
-- (and no ban or block stands between them and the caller), else null.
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
    select p.id, p.name, p.avatar, v.x, v.y,
      village_private.town_busy(actor, p.id, p.town, p.town_at, stamp) as busy
    from village_private.presence v join village_private.profiles p on p.id = v.player_id
    where v.island_id is not distinct from room and v.seen_at > cutoff
    order by (v.player_id = actor) desc, (v.player_id is not distinct from room) desc, v.seen_at desc
    limit 100
  ) person;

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
      'partner', jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar,
        'busy', village_private.town_busy(actor, p.id, p.town, p.town_at, stamp)),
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

-- Leaving also stops sharing the town.
create or replace function public.village_leave() returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := village_private.caller();
begin
  update village_private.profiles set is_open = false, opened_at = null, town = null, town_at = null
  where id = actor;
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
  public.village_match(), public.village_skip(), public.village_unmatch(),
  public.village_town_share(jsonb), public.village_town(uuid)
from public, anon, authenticated, service_role;
grant execute on function
  public.village_me(), public.village_list(), public.village_sync(uuid, integer, integer),
  public.village_save(text, text, boolean, text, text, text, jsonb),
  public.village_build(jsonb), public.village_say(uuid, text), public.village_leave(),
  public.village_kick(uuid), public.village_commons(),
  public.village_match(), public.village_skip(), public.village_unmatch(),
  public.village_town_share(jsonb), public.village_town(uuid)
to authenticated;
