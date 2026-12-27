-- Heartbeats also report how many players are online anywhere in the harbor.
-- Apply after 20261214000000_village_towns.sql.

-- Identical to the previous migration's version except that the snapshot carries
-- "online": every player with fresh presence, in any room, including the caller.
-- The existing presence_by_time index serves the count.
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
    'players', players, 'messages', messages, 'refused', refused, 'match', pairing,
    'online', (select count(*) from village_private.presence where seen_at > cutoff));
end;
$$;
