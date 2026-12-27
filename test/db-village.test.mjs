// Run against isolated, disposable PostgreSQL instances. No database URL,
// Supabase credentials or existing database is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const windows = process.platform === 'win32';
const bin = process.env.SWARM_PG_BIN || (windows ? 'C:/Program Files/PostgreSQL/17/bin' : '/usr/lib/postgresql/17/bin');
const exe = name => join(bin, name + (windows ? '.exe' : ''));
const available = existsSync(exe('initdb')) && existsSync(exe('postgres')) && process.getuid?.() !== 0;
const migrations = new URL('../supabase/migrations/', import.meta.url);
// Apply every migration in order, exactly as `supabase db push` would.
const migrationFiles = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();

test('village RPCs enforce identity, sharing, room membership and expiry', {
  skip: !available && 'Set SWARM_PG_BIN to a PostgreSQL bin directory and run as a non-root user',
}, () => {
  const root = resolve(tmpdir());
  const data = mkdtempSync(join(root, 'swarm-village-db-'));
  const run = (tool, args, input) => {
    const result = spawnSync(exe(tool), args, { encoding: 'utf8', windowsHide: true, input, timeout: 60000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /(ERROR|FATAL|PANIC):/, result.stderr.slice(0, 1000));
    return result.stdout;
  };
  try {
    run('initdb', ['-D', data, '--no-sync', '--no-locale', '-E', 'UTF8', '-U', 'postgres', '-A', 'trust']);
    // Single-user postgres reads a whole statement at a time. Keep PL/pgSQL
    // bodies together, including those with multiple semicolons.
    assert.ok(migrationFiles.length >= 2, 'expected every multiplayer migration');
    const sql = [bootstrap, ...migrationFiles.map(name => readFileSync(new URL(name, migrations), 'utf8')),
      label(scenarios, 'village'), label(publicScenarios, 'public'),
      label(townScenarios, 'town'), label(moderationScenarios, 'moderation')]
      .map(block => block.replace(/--[^\r\n]*/g, '').replace(/[\r\n]+/g, ' ')).join('\n') + '\n';
    const output = run('postgres', ['--single', '-D', data, 'postgres'], sql);
    assert.match(output, /village tests passed/);
    assert.match(output, /public tests passed/);
    assert.match(output, /town tests passed/);
    assert.match(output, /moderation tests passed/);
  } finally {
    if (dirname(data) === root && basename(data).startsWith('swarm-village-db-')) {
      rmSync(data, { recursive: true, force: true });
    }
  }
});

// Matching must stay correct when transactions overlap, which single-user mode
// cannot show. Race real sessions against a short-lived server that listens on
// loopback only, on a random port, behind a random password. (Windows cannot
// delete the AF_UNIX socket files PostgreSQL leaves behind, so no sockets.)
const concurrent = available && existsSync(exe('psql')) && existsSync(exe('pg_ctl'));
test('concurrent matchmaking never pairs a player twice', {
  skip: !concurrent && 'Needs psql and pg_ctl next to postgres',
}, async () => {
  const root = resolve(tmpdir());
  const data = mkdtempSync(join(root, 'swarm-village-db-'));
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const password = randomBytes(24).toString('hex');
  const env = { ...process.env, PGPASSWORD: password };
  const users = n => `00000000-0000-0000-0000-00000000000${n}`;
  const runSync = (tool, args, input) => {
    const result = spawnSync(exe(tool), args, { encoding: 'utf8', windowsHide: true, input, env, timeout: 60000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const psqlArgs = ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', 'postgres'];
  const query = sql => new Promise((done, reject) => {
    const child = spawn(exe('psql'), psqlArgs, { windowsHide: true, env });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => code === 0 && !/ERROR:/.test(err) ? done(out.trim()) : reject(new Error(err)));
    child.stdin.end(sql);
  });
  const as = (n, sql) => `set role authenticated;
    select set_config('request.jwt.claim.sub', '${users(n)}', false);
    ${sql}`;
  let started = false;
  try {
    writeFileSync(join(data, 'pw'), password);
    runSync('initdb', ['-D', join(data, 'db'), '--no-sync', '--no-locale', '-E', 'UTF8', '-U', 'postgres',
      '-A', 'scram-sha-256', '--pwfile', join(data, 'pw')]);
    rmSync(join(data, 'pw'));
    // The server inherits pg_ctl's handles, so leave none open for it to hold.
    started = true;
    const start = spawnSync(exe('pg_ctl'), ['start', '-w', '-t', '60', '-D', join(data, 'db'), '-l', join(data, 'log.txt'), '-o',
      `-c listen_addresses=127.0.0.1 -c unix_socket_directories= -p ${port} -c fsync=off`],
    { stdio: 'ignore', windowsHide: true, timeout: 90000 });
    assert.equal(start.status, 0, 'pg_ctl start failed');
    await query([bootstrap, ...migrationFiles.map(name => readFileSync(new URL(name, migrations), 'utf8'))].join('\n'));
    // Players 1 and 2 wait; 3 and 4 are about to look for a match.
    await query(`
      insert into village_private.profiles (id, name, avatar, waiting_since)
        values ('${users(1)}', 'One', 'monk', now() - interval '9 seconds'),
               ('${users(2)}', 'Two', 'monk', now() - interval '8 seconds'),
               ('${users(3)}', 'Three', 'monk', null), ('${users(4)}', 'Four', 'monk', null),
               ('${users(5)}', 'Five', 'monk', null), ('${users(6)}', 'Six', 'monk', null);
      insert into village_private.presence (player_id, island_id, x, y, joined_at, seen_at)
        select id, null, 0, 0, now(), now() from village_private.profiles;`);
    // Each matcher holds its transaction open, keeping its claimed partner locked.
    const race = n => query(as(n, `begin; select public.village_match()::text; select pg_sleep(1.5); commit;`));
    const [three, four] = await Promise.all([race(3), new Promise(r => setTimeout(r, 300)).then(() => race(4))]);
    const partnerOf = text => JSON.parse(text.split(/\r?\n/).find(line => line.startsWith('{'))).partner?.id;
    assert.deepEqual([partnerOf(three), partnerOf(four)].sort(), [users(1), users(2)]);

    // Two players who start looking at the same moment both wait at first; the
    // next heartbeat pairs them without another match call.
    const [five, six] = await Promise.all([5, 6].map(n => query(as(n,
      `begin; select public.village_match()::text; select pg_sleep(1); commit;`))));
    assert.ok([five, six].every(text => text.includes('"status"')));
    await new Promise(r => setTimeout(r, 1600));
    const synced = await query(as(5, `select public.village_sync('${users(0)}', 0, 6)#>>'{match,partner,id}';`));
    assert.match(synced, new RegExp(users(6)));
    const pairs = await query(`select count(*) from village_private.pairs;
      select count(*) from village_private.profiles p join village_private.pairs r on r.id = p.pair_id
        where p.id in (r.a, r.b);`);
    assert.deepEqual(pairs.split(/\r?\n/), ['3', '6']);

    // Calls aimed at another player's row are authorized first, so a flood
    // fails fast instead of queueing on (and holding) the victim's row lock.
    // (A real room change still locks the host, within the 20-hops budget.)
    await query(`update village_private.profiles set hop_recent = array(select now() from generate_series(1, 20))
      where id = '${users(3)}';`);
    const holding = query(`begin; select 1 from village_private.profiles where id = '${users(1)}' for update;
      select pg_sleep(2); commit;`);
    await new Promise(r => setTimeout(r, 300));
    await query(as(3, `set lock_timeout = '500ms';
      select public.expect_error('select public.village_kick(''${users(1)}'')', 'PT404');
      select public.expect_error('select public.village_say(''${users(1)}'', ''hi'')', 'PT409');
      select public.village_sync(null, 0, 6) is not null;
      select public.expect_error('select public.village_sync(''${users(1)}'', 0, 6)', 'PT429');`));
    await holding;
  } finally {
    if (started) spawnSync(exe('pg_ctl'), ['stop', '-D', join(data, 'db'), '-m', 'immediate'], { windowsHide: true, timeout: 60000 });
    if (dirname(data) === root && basename(data).startsWith('swarm-village-db-')) {
      rmSync(data, { recursive: true, force: true });
    }
  }
});

// Name every assertion after its source line so a failure is easy to find.
const label = (block, name) => block.split('\n').map((text, i) =>
  text.replace(/\bassert ([^;]+);/g, `assert $1, '${name} scenario line ${i + 1}';`)).join('\n');

const bootstrap = `
  create role anon;
  create role authenticated;
  create role service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create schema auth;
  create table auth.users (id uuid primary key, is_anonymous boolean not null default false,
    created_at timestamptz not null default now(), last_sign_in_at timestamptz);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub',true), '')::uuid;
  $$;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
  $$;
  insert into auth.users select ('00000000-0000-0000-0000-00000000000' || n)::uuid from generate_series(1, 6) n;
  create function public.error_of(command text) returns text language plpgsql as $$
  begin
    begin
      execute command;
    exception when others then
      return sqlstate || ':' || sqlerrm;
    end;
    return null;
  end $$;
  create function public.expect_error(command text, expected text) returns void language plpgsql as $$
  begin
    begin
      execute command;
    exception when others then
      if sqlstate = expected then return; end if;
      raise;
    end;
    raise exception 'Expected % for %', expected, command;
  end $$;
  create function public.test_wait(seconds double precision) returns void
  language plpgsql security definer as $$
  declare
    d interval := make_interval(secs => seconds);
  begin
    update village_private.profiles set opened_at = opened_at - d, last_spoke_at = last_spoke_at - d,
      last_sync_at = last_sync_at - d, last_list_at = last_list_at - d,
      last_commons_at = last_commons_at - d, waiting_since = waiting_since - d,
      town_at = town_at - d, last_town_share_at = last_town_share_at - d,
      last_town_read_at = last_town_read_at - d, muted_until = muted_until - d,
      chat_recent = array(select t - d from unnest(chat_recent) t),
      hop_recent = array(select t - d from unnest(hop_recent) t),
      save_recent = array(select t - d from unnest(save_recent) t),
      match_recent = array(select t - d from unnest(match_recent) t),
      recent_partners = (select coalesce(jsonb_agg(jsonb_build_object('id', e->'id',
        'at', (e->>'at')::timestamptz - d)), '[]') from jsonb_array_elements(recent_partners) e);
    update village_private.presence set seen_at = seen_at - d, joined_at = joined_at - d;
    update village_private.messages set created_at = created_at - d;
    update village_private.pairs set created_at = created_at - d, ended_at = ended_at - d;
    update village_private.bans set until = until - d;
    update village_private.blocks set at = at - d, until = until - d;
  end $$;
`;

const scenarios = `
  do $$ begin
    assert (select count(*) = 15 from pg_proc
      where pronamespace = 'public'::regnamespace and proname like 'village_%');
    assert (select count(*) = 15 from pg_proc
      where pronamespace = 'public'::regnamespace and proname like 'village_%'
      and has_function_privilege('authenticated', oid, 'execute')
      and not has_function_privilege('service_role', oid, 'execute')
      and not has_function_privilege('anon', oid, 'execute'));
    assert not exists (select 1 from pg_proc where pronamespace = 'village_private'::regnamespace
      and (has_function_privilege('anon', oid, 'execute')
        or has_function_privilege('authenticated', oid, 'execute')));
    assert not has_schema_privilege('authenticated', 'village_private', 'usage');
    assert (select count(*) = 6 from pg_class
      where relnamespace = 'village_private'::regnamespace and relkind = 'r' and relrowsecurity
      and not has_table_privilege('authenticated', oid, 'select, insert, update, delete')
      and not has_table_privilege('anon', oid, 'select, insert, update, delete'));
  end $$;
  set role anon;
  select public.expect_error('select public.village_list()', '42501');
  set role authenticated;
  select public.expect_error('select public.village_me()', '42501');
  select public.expect_error('select * from village_private.profiles', '42501');
  select public.expect_error('delete from village_private.messages', '42501');

  do $test$
  declare
    host uuid := '00000000-0000-0000-0000-000000000001';
    guest uuid := '00000000-0000-0000-0000-000000000002';
    other uuid := '00000000-0000-0000-0000-000000000003';
    snapshot jsonb;
    halls jsonb := '[{"guild":"library","progress":72}]';
  begin
    perform set_config('request.jwt.claim.sub', host::text, false);
    assert public.village_me() is null;
    perform public.expect_error('select public.village_sync(null,0,6)', 'P0002');
    perform public.expect_error($$select public.village_build('[]')$$,'P0002');
    perform public.expect_error($$select public.village_save('Me','bad',true,'','','','[]')$$,'22023');
    perform public.expect_error($$select public.village_save('X','wizard',true,'','','','[]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,repeat('a',65),'','','[]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,'',repeat('a',301),'','[]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,'','','https://a@b.org','[]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,'','','javascript:alert(1)','[]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me'||chr(8238),'wizard',true,'','','','[]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,'','','','[{"guild":"forge","progress":1,"prompt":"private"}]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,'','','','[{"guild":"forge","progress":101}]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,'','','','[{"guild":"forge","progress":1.5}]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,'','','','[{"guild":"secret","progress":8}]')$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,'','','',(select jsonb_agg('{"guild":"stage","progress":1}'::jsonb) from generate_series(1,17)))$$,'22023');
    perform public.expect_error($$select public.village_save('Me','wizard',true,'','','','[{"guild":"forge"}]')$$,'22023');
    perform public.village_save('Host','wizard',false,'Draft','','',halls);
    perform public.expect_error($$select public.village_build('[]')$$,'PT409');
    assert public.village_me()->>'id' = host::text;
    perform public.village_sync(null,0,6);
    perform public.expect_error($$select public.village_say(null,'hello')$$,'PT409');
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','hello')$$,'PT409');
    perform set_config('request.jwt.claim.sub', guest::text, false);
    perform public.village_save('Guest','bard',false,'Draft','','','[]');
    assert public.village_list() = '[]'::jsonb;
    assert public.village_sync(host,1,6)#>>'{island,id}' = guest::text;
    perform set_config('request.jwt.claim.sub', host::text, false);
    perform public.village_save('Host','wizard',true,'Project','Public description','https://example.org/demo',halls);
    perform public.expect_error($$select public.village_build('[{"guild":"stage","progress":76,"log":"sensitive"}]')$$,'22023');
    assert public.village_build('[]')->>'title' = 'Project';
    assert public.village_me()->'buildings' = '[]'::jsonb;
    perform public.village_build(halls);
    perform public.village_say(host, 'Before the guest joined');
    perform pg_sleep(0.01);
    perform set_config('request.jwt.claim.sub', guest::text, false);
    perform public.test_wait(6);
    snapshot := public.village_list();
    assert snapshot#>'{0,buildings}' = halls;
    assert not (snapshot->0 ? 'last_spoke_at');
    assert not (snapshot->0 ? 'chat_recent');
    perform public.expect_error('select public.village_sync(null,27,0)', '22023');
    snapshot := public.village_sync(host,2,3);
    assert snapshot->>'hosting' = 'false';
    assert snapshot#>>'{island,is_open}' = 'true';
    assert jsonb_array_length(snapshot->'players') = 2;
    assert snapshot->'messages' = '[]'::jsonb;
    assert snapshot#>>'{players,0,x}' = '2';
    perform public.test_wait(6);
    assert public.village_list()#>>'{0,visitors}' = '1';
    perform public.expect_error('select public.village_list()', 'PT429');
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','<img>')$$,'22023');
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001',repeat('a',241))$$,'22023');
    perform public.village_say(host, 'Hello!');
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','Flood')$$,'PT429');
    perform set_config('request.jwt.claim.sub', other::text, false);
    perform public.village_save('Third','paladin',true,'','','','[]');
    assert jsonb_array_length(public.village_list()) = 1;
    perform public.village_sync(null,0,6);
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','Wrong room')$$,'PT409');
    perform public.expect_error('select public.village_sync(null,1,2)', 'PT429');
    perform public.test_wait(2);
    assert public.village_sync(other,1,2)->'messages' = '[]'::jsonb;
    perform set_config('request.jwt.claim.sub', host::text, false);
    snapshot := public.village_sync(null,0,6);
    assert snapshot#>>'{messages,1,player_id}' = guest::text;
    assert snapshot#>>'{messages,1,name}' = 'Guest';
    assert snapshot#>>'{messages,1,body}' = 'Hello!';
    assert public.village_sync(other,1,2)->>'hosting' = 'true';
    perform set_config('request.jwt.claim.sub', guest::text, false);
    assert public.village_sync(host,3,3)#>>'{island,id}' = host::text;
    perform set_config('request.jwt.claim.sub', host::text, false);
    perform public.village_save('Host','wizard',false,'Private','','','[]');
    perform set_config('request.jwt.claim.sub', guest::text, false);
    assert public.village_sync(host,4,3)#>>'{island,id}' = guest::text;
    perform public.village_sync(other,2,4);
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','Stale tab')$$,'PT409');
    perform public.village_save('Guest','bard',true,'','','','[]');
  end $test$;
  reset role;
  do $$ begin
    assert not exists(select 1 from village_private.messages);
    update village_private.presence set seen_at = clock_timestamp() - interval '31 seconds'
      where player_id = '00000000-0000-0000-0000-000000000003';
    update village_private.profiles set opened_at = clock_timestamp() - interval '31 seconds'
      where id = '00000000-0000-0000-0000-000000000003';
  end $$;
  set role authenticated;
  do $$ begin
    perform public.test_wait(6);
    assert public.village_list() = '[]'::jsonb;
    assert public.village_sync('00000000-0000-0000-0000-000000000003',1,2)#>>'{island,name}' = 'Guest';
    perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', false);
    assert public.village_me()->>'is_open' = 'false';
    perform public.expect_error('select public.village_build(''[]'')','PT409');
    assert public.village_sync('00000000-0000-0000-0000-000000000002',1,2)->>'hosting' = 'false';
    assert public.village_sync(null,0,6)#>>'{island,is_open}' = 'false';
    perform public.village_save('Third','paladin',true,'','','','[]');
    perform public.village_leave();
    assert public.village_me()->>'is_open' = 'false';
    perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', false);
    perform public.village_leave();
  end $$;
  reset role;
  do $$ begin
    assert not exists(select 1 from village_private.presence where player_id = '00000000-0000-0000-0000-000000000002');
  end $$;
  select 'village tests passed';
`;

// Harbor Commons, moderation, guests, matching and rate limits.
const publicScenarios = `
  do $$ begin
    assert (select count(*) = 15 from pg_proc
      where pronamespace = 'public'::regnamespace and proname like 'village_%'
      and prosecdef and 'search_path=""' = any(proconfig));
    assert not exists (select 1 from pg_proc
      where pronamespace = 'village_private'::regnamespace
      and ((prosecdef and proname <> 'purge_guests') or proacl is null or not ('search_path=""' = any(proconfig))
        or exists (select 1 from aclexplode(proacl) a where a.grantee in
          (0, 'anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole))));
    assert (select count(*) >= 15 from pg_proc where pronamespace = 'village_private'::regnamespace);
    assert not has_table_privilege('authenticated', 'village_private.pairs', 'select');
    assert not has_table_privilege('anon', 'village_private.bans', 'select');
  end $$;
  set role anon;
  select public.expect_error('select public.village_commons()', '42501');
  select public.expect_error('select public.village_match()', '42501');
  select public.expect_error('select village_private.commons_json()', '42501');
  set role authenticated;
  select public.expect_error('select village_private.try_pair(null, now())', '42501');
  select public.expect_error('select village_private.guest()', '42501');
  select public.expect_error('select * from village_private.bans', '42501');

  do $test$
  declare
    host uuid := '00000000-0000-0000-0000-000000000001';
    guest uuid := '00000000-0000-0000-0000-000000000002';
    other uuid := '00000000-0000-0000-0000-000000000003';
    commons uuid := '00000000-0000-0000-0000-000000000000';
    snapshot jsonb;
    hit boolean;
  begin
    perform set_config('request.jwt.claim.sub', host::text, false);
    perform public.test_wait(6);
    snapshot := public.village_commons();
    assert snapshot->>'name' = 'Harbor Commons' and snapshot->>'id' = commons::text;
    assert snapshot->>'players' = '0';
    perform public.expect_error('select public.village_commons()', 'PT429');
    snapshot := public.village_sync(commons, 0, 6);
    assert snapshot#>>'{island,id}' = commons::text;
    assert snapshot#>>'{island,commons}' = 'true';
    assert snapshot->'refused' = 'null'::jsonb and snapshot->'match' = 'null'::jsonb;
    assert jsonb_array_length(snapshot->'players') = 1;
    perform public.village_say(commons, 'Welcome, builders');
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000000','Again')$$, 'PT429');

    perform set_config('request.jwt.claim.sub', guest::text, false);
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000000','Not here')$$, 'PT409');
    snapshot := public.village_sync(commons, 1, 6);
    assert snapshot->'messages' = '[]'::jsonb;
    assert jsonb_array_length(snapshot->'players') = 2;
    perform public.village_say(commons, 'Hi all');
    perform public.village_save('Renamed','bard',false,'','','','[]');

    perform set_config('request.jwt.claim.sub', host::text, false);
    perform public.expect_error('select public.village_sync(''00000000-0000-0000-0000-000000000000'',0,6)', 'PT429');
    perform public.test_wait(0.6);
    snapshot := public.village_sync(commons, 0, 6);
    assert jsonb_array_length(snapshot->'messages') = 2;
    assert snapshot#>>'{messages,1,name}' = 'Guest';
    perform public.test_wait(6);
    assert public.village_commons()->>'players' = '2';
    perform set_config('request.jwt.claim.sub', other::text, false);
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000000','Lurker')$$, 'PT409');
  end $test$;

  reset role;
  do $$ begin
    insert into auth.users select gen_random_uuid() from generate_series(1, 100);
    insert into village_private.profiles (id, name, avatar)
      select id, 'Crowd', 'monk' from auth.users where id::text not like '00000000-%';
    insert into village_private.presence (player_id, island_id, x, y, joined_at, seen_at)
      select id, null, 0, 0, clock_timestamp(), clock_timestamp() from auth.users where id::text not like '00000000-%';
  end $$;
  set role authenticated;
  do $$ declare snapshot jsonb; begin
    perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', false);
    perform public.test_wait(2);
    -- A full commons turns the caller away, but the online count has no cap and includes them.
    snapshot := public.village_sync('00000000-0000-0000-0000-000000000000', 0, 6);
    assert snapshot->>'refused' = 'full';
    assert (snapshot->>'online')::int > 100;
  end $$;
  reset role;
  select set_config('request.jwt.claim.sub', (select id::text from village_private.profiles where name = 'Crowd' limit 1), false);
  set role authenticated;
  do $$ begin
    assert public.village_sync('00000000-0000-0000-0000-000000000000', 0, 6)->'refused' = 'null'::jsonb;
  end $$;
  reset role;
  do $$ begin
    delete from auth.users where id::text not like '00000000-%';
    delete from village_private.profiles where id not in (select id from auth.users);
  end $$;
  set role authenticated;

  do $test$
  declare
    host uuid := '00000000-0000-0000-0000-000000000001';
    guest uuid := '00000000-0000-0000-0000-000000000002';
    other uuid := '00000000-0000-0000-0000-000000000003';
    commons uuid := '00000000-0000-0000-0000-000000000000';
    snapshot jsonb;
    hit boolean := false;
    sent int := 0;
  begin
    perform set_config('request.jwt.claim.sub', host::text, false);
    perform public.village_save('Host','wizard',true,'','','','[]');
    perform public.test_wait(2);
    perform public.village_sync(null, 0, 6);
    perform set_config('request.jwt.claim.sub', guest::text, false);
    perform public.test_wait(2);
    assert public.village_sync(host, 2, 2)#>>'{island,id}' = host::text;
    perform public.village_say(host, 'Spam spam');
    perform set_config('request.jwt.claim.sub', host::text, false);
    perform public.expect_error('select public.village_kick(''00000000-0000-0000-0000-000000000001'')', '22023');
    perform public.expect_error('select public.village_kick(''00000000-0000-0000-0000-000000000003'')', 'PT404');
    perform public.village_kick(guest);
    snapshot := public.village_sync(null, 0, 6);
    assert jsonb_array_length(snapshot->'players') = 1;
    assert snapshot->'messages' = '[]'::jsonb;
    perform set_config('request.jwt.claim.sub', guest::text, false);
    perform public.test_wait(2);
    snapshot := public.village_sync(host, 3, 3);
    assert snapshot#>>'{island,id}' = guest::text and snapshot->>'refused' = 'banned';
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','Back')$$, 'PT409');
    perform set_config('request.jwt.claim.sub', other::text, false);
    perform public.village_save('Third','paladin',false,'','','','[]');
    assert public.village_sync(host, 1, 1)->>'refused' is null;

    perform set_config('request.jwt.claim.sub', other::text, false);
    perform public.test_wait(2);
    for i in 1..10 loop
      perform public.village_say(host, 'Line ' || i);
      perform public.test_wait(1.1);
    end loop;
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','Eleven')$$, 'PT429');
    for i in 1..2 loop
      perform public.test_wait(10);
      perform set_config('request.jwt.claim.sub', host::text, false);
      perform public.village_sync(null, 0, 6);
      perform set_config('request.jwt.claim.sub', other::text, false);
      perform public.village_sync(host, 1, 1);
    end loop;
    perform public.village_say(host, 'Window moved on');

    perform public.test_wait(2);
    perform public.village_sync(host, 1, 1);
    perform public.expect_error('select public.village_sync(''00000000-0000-0000-0000-000000000001'',1,1)', 'PT429');
    for i in 1..25 loop
      begin
        perform public.village_sync(case when i % 2 = 1 then commons end, 0, 6);
      exception when sqlstate 'PT429' then
        hit := true;
        exit;
      end;
    end loop;
    assert hit;
    perform public.test_wait(2);
    perform public.village_sync(null, 0, 6);
  end $test$;

  reset role;
  do $$ begin
    assert not exists (select 1 from village_private.messages where body = 'Spam spam');
    assert exists (select 1 from village_private.bans where player_id = '00000000-0000-0000-0000-000000000002');
  end $$;
  set role authenticated;

  do $test$
  declare
    anon uuid := '00000000-0000-0000-0000-000000000004';
    five uuid := '00000000-0000-0000-0000-000000000005';
    six uuid := '00000000-0000-0000-0000-000000000006';
    commons uuid := '00000000-0000-0000-0000-000000000000';
    pair uuid := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    result jsonb;
    snapshot jsonb;
    attempts int := 0;
  begin
    perform set_config('request.jwt.claim.sub', anon::text, false);
    perform set_config('request.jwt.claims', '{"is_anonymous":true}', false);
    perform public.expect_error($$select public.village_save('Guest-4821','bard',true,'','','','[]')$$, 'PT403');
    perform public.village_save('Guest-4821','bard',false,'','','','[]');
    perform public.expect_error($$select public.village_build('[]')$$, 'PT403');
    perform public.village_sync(commons, 0, 6);
    perform public.village_say(commons, 'Guest says hi');
    assert public.village_match() = '{"status":"waiting"}'::jsonb;
    perform set_config('request.jwt.claims', '{}', false);

    perform set_config('request.jwt.claim.sub', five::text, false);
    perform public.expect_error('select public.village_match()', 'P0002');
    perform public.village_save('Five','druid',false,'','','','[]');
    result := public.village_match();
    assert result->>'status' = 'matched' and result#>>'{partner,id}' = anon::text;
    assert result#>>'{partner,name}' = 'Guest-4821';
    assert public.village_match()->>'room' = result->>'room';

    perform set_config('request.jwt.claim.sub', anon::text, false);
    perform set_config('request.jwt.claims', '{"is_anonymous":true}', false);
    perform public.test_wait(2);
    snapshot := public.village_sync(commons, 0, 6);
    assert snapshot#>>'{match,state}' = 'matched' and snapshot#>>'{match,partner,id}' = five::text;
    assert snapshot#>>'{match,room}' = result->>'room';
    perform public.village_say(pair, 'Hi partner');
    perform set_config('request.jwt.claims', '{}', false);

    perform set_config('request.jwt.claim.sub', five::text, false);
    snapshot := public.village_sync(commons, 2, 6);
    assert snapshot#>>'{match,messages,0,body}' = 'Hi partner';
    assert not (snapshot->'messages' @> '[{"body":"Hi partner"}]');

    perform set_config('request.jwt.claim.sub', six::text, false);
    perform public.village_save('Six','rogue',false,'','','','[]');
    perform public.village_sync(commons, 3, 6);
    assert public.village_match()->>'status' = 'waiting';
    perform public.expect_error($$select public.village_say('ffffffff-ffff-ffff-ffff-ffffffffffff','Eavesdrop')$$, 'PT409');
    perform public.test_wait(0.6);
    assert public.village_sync(commons, 3, 6)#>>'{match,state}' = 'waiting';

    perform set_config('request.jwt.claim.sub', five::text, false);
    result := public.village_skip();
    assert result->>'status' = 'matched' and result#>>'{partner,id}' = six::text;

    perform set_config('request.jwt.claim.sub', anon::text, false);
    perform set_config('request.jwt.claims', '{"is_anonymous":true}', false);
    perform public.test_wait(2);
    snapshot := public.village_sync(commons, 0, 6);
    assert snapshot#>>'{match,state}' = 'partner_left' and snapshot#>>'{match,partner_left}' = 'true';
    assert snapshot#>>'{match,messages,0,body}' = 'Hi partner';
    perform public.expect_error($$select public.village_say('ffffffff-ffff-ffff-ffff-ffffffffffff','Hello?')$$, 'PT409');
    assert public.village_skip()->>'status' = 'waiting';
    perform set_config('request.jwt.claims', '{}', false);

    perform set_config('request.jwt.claim.sub', five::text, false);
    assert public.village_skip()->>'status' = 'waiting';

    perform set_config('request.jwt.claim.sub', six::text, false);
    perform public.test_wait(2);
    assert public.village_sync(commons, 3, 6)#>>'{match,state}' = 'partner_left';
    result := public.village_match();
    assert result#>>'{partner,id}' = anon::text;

    perform public.test_wait(31);
    perform set_config('request.jwt.claim.sub', anon::text, false);
    assert public.village_sync(commons, 0, 6)#>>'{match,state}' = 'partner_left';
    perform public.village_unmatch();
    perform public.test_wait(2);
    assert public.village_sync(commons, 0, 6)->'match' = 'null'::jsonb;

    perform set_config('request.jwt.claim.sub', five::text, false);
    for i in 1..25 loop
      begin
        perform public.village_skip();
        attempts := attempts + 1;
      exception when sqlstate 'PT429' then
        exit;
      end;
    end loop;
    assert attempts between 10 and 19;
    perform public.expect_error('select public.village_match()', 'PT429');
    perform public.village_unmatch();

    for i in 1..9 loop
      perform public.village_save('Five','druid',false,'','','','[]');
    end loop;
    perform public.expect_error($$select public.village_save('Five','druid',false,'','','','[]')$$, 'PT429');
    perform public.test_wait(61);
    perform public.village_save('Five','druid',false,'','','','[]');
    perform public.village_leave();
  end $test$;

  reset role;
  do $$ begin
    assert not exists (select 1 from village_private.profiles p
      join village_private.pairs r on r.id = p.pair_id where p.id not in (r.a, r.b));
    assert (select count(*) from village_private.pairs where ended_at is null) <= 1;
    assert (select count(*) = 1 from village_private.messages where pair_id is not null);
  end $$;
  select 'public tests passed';
`;

// Shared towns: who may see them, freshness, guests, bans and rate limits.
const townScenarios = `
  reset role;
  do $$ begin
    assert has_function_privilege('authenticated', 'public.village_town(uuid)', 'execute');
    assert not has_function_privilege('anon', 'public.village_town_share(jsonb)', 'execute');
    assert not has_function_privilege('service_role', 'public.village_town(uuid)', 'execute');
    assert exists (select 1 from village_private.bans where island_id = '00000000-0000-0000-0000-000000000001'
      and player_id = '00000000-0000-0000-0000-000000000002' and until > clock_timestamp());
    delete from village_private.pairs;
    delete from village_private.presence;
    delete from village_private.messages;
    update village_private.profiles set waiting_since = null, recent_partners = '[]', match_recent = '{}',
      last_sync_at = null, sync_due = false, hop_recent = '{}', chat_recent = '{}', last_spoke_at = null;
    insert into auth.users (id) values ('00000000-0000-0000-0000-000000000007');
  end $$;
  set role authenticated;
  select public.expect_error('select village_private.town_summary(null, null, now())', '42501');

  do $test$
  declare
    h uuid := '00000000-0000-0000-0000-000000000001';
    b uuid := '00000000-0000-0000-0000-000000000002';
    o uuid := '00000000-0000-0000-0000-000000000003';
    a uuid := '00000000-0000-0000-0000-000000000004';
    f uuid := '00000000-0000-0000-0000-000000000005';
    s uuid := '00000000-0000-0000-0000-000000000006';
    n uuid := '00000000-0000-0000-0000-000000000007';
    commons uuid := '00000000-0000-0000-0000-000000000000';
    halls jsonb := '[{"guild":"library","progress":72},{"guild":"forge","progress":100},{"guild":"stage","progress":0}]';
    t jsonb;
    snap jsonb;
    r jsonb;
    refusal text;
  begin
    perform set_config('request.jwt.claims', '{}', false);
    perform set_config('request.jwt.claim.sub', n::text, false);
    perform public.expect_error('select public.village_town_share(''[]'')', 'P0002');
    perform public.expect_error(format('select public.village_town(%L)', h), 'P0002');

    perform set_config('request.jwt.claim.sub', h::text, false);
    perform public.expect_error($$select public.village_town_share('[{"guild":"forge","progress":101}]')$$, '22023');
    perform public.expect_error($$select public.village_town_share('[{"guild":"forge","progress":5,"title":"secret"}]')$$, '22023');
    perform public.expect_error($$select public.village_town_share('{"guild":"forge","progress":5}')$$, '22023');
    perform public.village_town_share(halls);
    perform public.expect_error($$select public.village_town_share('[]')$$, 'PT429');
    perform public.village_town_share(null);
    perform public.expect_error('select public.village_town_share(null)', 'PT429');
    perform public.expect_error(format('select public.village_town(%L)', h), 'PT404');
    perform public.test_wait(3.1);
    perform public.village_town_share(halls);
    t := public.village_town(h);
    assert t = jsonb_build_object('id', h, 'name', 'Host', 'avatar', 'wizard', 'buildings', halls, 'working', 2, 'total', 3);
    perform public.expect_error(format('select public.village_town(%L)', h), 'PT429');
    perform public.village_sync(commons, 0, 6);

    perform set_config('request.jwt.claim.sub', o::text, false);
    perform public.village_sync(commons, 1, 6);
    perform set_config('request.jwt.claim.sub', b::text, false);
    perform public.village_town_share('[{"guild":"lodge","progress":10}]');
    perform public.village_sync(commons, 2, 6);
    perform set_config('request.jwt.claim.sub', a::text, false);
    perform set_config('request.jwt.claims', '{"is_anonymous":true}', false);
    perform public.village_town_share('[{"guild":"lodge","progress":50}]');
    perform public.village_sync(commons, 3, 6);
    perform set_config('request.jwt.claims', '{}', false);
    perform set_config('request.jwt.claim.sub', f::text, false);
    perform public.village_town_share('[{"guild":"forge","progress":100}]');
    perform public.village_sync(null, 0, 6);
    perform set_config('request.jwt.claim.sub', s::text, false);
    perform public.village_town_share('[]');
    perform public.village_sync(null, 0, 6);

    perform public.test_wait(1.6);
    perform set_config('request.jwt.claim.sub', o::text, false);
    snap := public.village_sync(commons, 1, 6);
    assert jsonb_array_length(snap->'players') = 4;
    assert (select e->'busy' from jsonb_array_elements(snap->'players') e where e->>'id' = h::text) = '{"working":2,"total":3}';
    assert (select e->'busy' from jsonb_array_elements(snap->'players') e where e->>'id' = a::text) = '{"working":1,"total":1}';
    assert (select e->'busy' from jsonb_array_elements(snap->'players') e where e->>'id' = o::text) = 'null';
    assert (select bool_and(e ?& array['id','name','avatar','x','y','busy'] and (select count(*) from jsonb_object_keys(e)) = 6) from jsonb_array_elements(snap->'players') e);
    t := public.village_town(h);
    assert (select array_agg(k order by k) from jsonb_object_keys(t) k) = array['avatar','buildings','id','name','total','working'];
    perform public.test_wait(1.1);
    assert public.village_town(a)->>'working' = '1';
    perform public.test_wait(1.1);
    refusal := public.error_of(format('select public.village_town(%L)', f));
    assert refusal like 'PT404:%';
    assert public.error_of(format('select public.village_town(%L)', o)) = refusal;
    assert public.error_of(format('select public.village_town(%L)', gen_random_uuid())) = refusal;
    assert public.error_of('select public.village_town(null)') = refusal;

    perform set_config('request.jwt.claim.sub', b::text, false);
    assert public.error_of(format('select public.village_town(%L)', h)) = refusal;
    snap := public.village_sync(commons, 2, 6);
    assert (select e->'busy' from jsonb_array_elements(snap->'players') e where e->>'id' = h::text) = 'null';
    assert (select e->'busy' from jsonb_array_elements(snap->'players') e where e->>'id' = a::text) = '{"working":1,"total":1}';
    perform set_config('request.jwt.claim.sub', h::text, false);
    assert public.error_of(format('select public.village_town(%L)', b)) = refusal;
    snap := public.village_sync(commons, 0, 6);
    assert (select e->'busy' from jsonb_array_elements(snap->'players') e where e->>'id' = b::text) = 'null';
    assert (select e->'busy' from jsonb_array_elements(snap->'players') e where e->>'id' = h::text) = '{"working":2,"total":3}';

    perform set_config('request.jwt.claim.sub', f::text, false);
    assert public.village_match()->>'status' = 'waiting';
    assert public.error_of(format('select public.village_town(%L)', s)) = refusal;
    perform set_config('request.jwt.claim.sub', s::text, false);
    r := public.village_match();
    assert r->>'status' = 'matched' and r#>>'{partner,id}' = f::text;
    assert r#>'{partner,busy}' = '{"working":0,"total":1}';
    assert public.village_town(f)->'buildings' = '[{"guild":"forge","progress":100}]';
    perform set_config('request.jwt.claim.sub', f::text, false);
    perform public.test_wait(0.6);
    snap := public.village_sync(null, 0, 6);
    assert snap#>>'{match,partner,id}' = s::text;
    assert snap#>'{match,partner,busy}' = '{"working":0,"total":0}';
    t := public.village_town(s);
    assert t->>'total' = '0' and t->'buildings' = '[]'::jsonb;
    perform set_config('request.jwt.claim.sub', o::text, false);
    assert public.error_of(format('select public.village_town(%L)', s)) = refusal;
    perform set_config('request.jwt.claim.sub', f::text, false);
    perform public.village_unmatch();
    perform public.test_wait(1.1);
    assert public.error_of(format('select public.village_town(%L)', s)) = refusal;

    perform public.test_wait(100);
    perform set_config('request.jwt.claim.sub', h::text, false);
    perform public.village_sync(commons, 0, 6);
    perform set_config('request.jwt.claim.sub', o::text, false);
    perform public.village_sync(commons, 1, 6);
    assert public.village_town(h)->>'id' = h::text;
    perform public.test_wait(15);
    assert public.error_of(format('select public.village_town(%L)', h)) = refusal;
    snap := public.village_sync(commons, 1, 6);
    assert (select e->'busy' from jsonb_array_elements(snap->'players') e where e->>'id' = h::text) = 'null';
    perform set_config('request.jwt.claim.sub', h::text, false);
    perform public.village_town_share(halls);
    perform set_config('request.jwt.claim.sub', o::text, false);
    assert public.village_town(h)->>'total' = '3';

    perform set_config('request.jwt.claim.sub', a::text, false);
    perform set_config('request.jwt.claims', '{"is_anonymous":true}', false);
    perform public.village_leave();
    perform set_config('request.jwt.claims', '{}', false);
  end $test$;
  reset role;
  do $$ begin
    assert (select town is null and town_at is null from village_private.profiles where id = '00000000-0000-0000-0000-000000000004');
    assert (select town is not null from village_private.profiles where id = '00000000-0000-0000-0000-000000000001');
  end $$;
  select 'town tests passed';
`;

// Heartbeat floor, indexes, cleanup, blocks and mutes, and guest purging.
const moderationScenarios = `
  reset role;
  do $$
  declare
    plan text := '';
    r record;
  begin
    perform set_config('enable_seqscan', 'off', true);
    for r in execute 'explain select id from village_private.messages m where m.island_id is null and m.pair_id is null and m.created_at >= now() order by m.id desc limit 50' loop
      plan := plan || r."QUERY PLAN";
    end loop;
    assert plan like '%messages_in_commons%';

    delete from village_private.pairs;
    delete from village_private.blocks;
    update village_private.profiles set waiting_since = null, recent_partners = '[]', match_recent = '{}',
      last_sync_at = null, sync_due = false, hop_recent = '{}', chat_recent = '{}', last_spoke_at = null;
    delete from village_private.presence where player_id in ('00000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000006');
    insert into village_private.pairs (a, b, created_at) values
      ('00000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000006', clock_timestamp() - interval '1 minute');
    update village_private.profiles set waiting_since = clock_timestamp() - interval '1 minute'
      where id = '00000000-0000-0000-0000-000000000005';
    perform village_private.sweep(clock_timestamp(), 1);
    assert not exists (select 1 from village_private.pairs where ended_at is null);
    assert (select waiting_since is null from village_private.profiles where id = '00000000-0000-0000-0000-000000000005');
    delete from village_private.pairs;

    insert into auth.users (id, is_anonymous, created_at, last_sign_in_at) values
      ('00000000-0000-0000-0000-00000000000a', true, now() - interval '8 days', null),
      ('00000000-0000-0000-0000-00000000000b', true, now() - interval '8 days', now() - interval '1 day'),
      ('00000000-0000-0000-0000-00000000000c', false, now() - interval '30 days', null);
    insert into village_private.profiles (id, name, avatar) values ('00000000-0000-0000-0000-00000000000a', 'Old', 'monk');
    assert village_private.purge_guests() = 1;
    assert not exists (select 1 from village_private.profiles where id = '00000000-0000-0000-0000-00000000000a');
    assert (select count(*) = 2 from auth.users where id in ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-00000000000c'));
  end $$;
  set role authenticated;
  select public.expect_error('select village_private.purge_guests()', '42501');
  select public.expect_error('select village_private.sweep(now(), 1)', '42501');

  do $test$
  declare
    h uuid := '00000000-0000-0000-0000-000000000001';
    b uuid := '00000000-0000-0000-0000-000000000002';
    o uuid := '00000000-0000-0000-0000-000000000003';
    a uuid := '00000000-0000-0000-0000-000000000004';
    f uuid := '00000000-0000-0000-0000-000000000005';
    s uuid := '00000000-0000-0000-0000-000000000006';
    n uuid := '00000000-0000-0000-0000-000000000007';
    commons uuid := '00000000-0000-0000-0000-000000000000';
    hit boolean := false;
  begin
    perform set_config('request.jwt.claims', '{}', false);
    perform set_config('request.jwt.claim.sub', o::text, false);
    perform public.village_sync(commons, 1, 6);
    perform public.village_unmatch();
    perform public.expect_error('select public.village_sync(''00000000-0000-0000-0000-000000000000'',1,6)', 'PT429');
    perform public.village_say(commons, 'Quick');
    perform public.expect_error('select public.village_sync(''00000000-0000-0000-0000-000000000000'',1,6)', 'PT429');
    perform public.test_wait(0.6);
    perform public.village_sync(commons, 1, 6);

    perform public.expect_error(format('select public.village_block(%L)', o), '22023');
    perform public.expect_error('select public.village_block(null)', '22023');
    perform public.village_block(gen_random_uuid());

    perform set_config('request.jwt.claim.sub', f::text, false);
    perform public.village_sync(null, 0, 6);
    assert public.village_match()->>'status' = 'waiting';
    perform set_config('request.jwt.claim.sub', s::text, false);
    perform public.village_sync(null, 0, 6);
    assert public.village_match()#>>'{partner,id}' = f::text;
    perform set_config('request.jwt.claim.sub', f::text, false);
    perform public.village_block(s);
    perform public.test_wait(1.6);
    assert public.village_sync(null, 0, 6)->'match' = 'null'::jsonb;
    perform set_config('request.jwt.claim.sub', s::text, false);
    assert public.village_sync(null, 0, 6)#>>'{match,state}' = 'partner_left';
    perform public.test_wait(601);
    perform public.village_sync(null, 0, 6);
    assert public.village_match()->>'status' = 'waiting';
    perform set_config('request.jwt.claim.sub', f::text, false);
    perform public.village_sync(null, 0, 6);
    assert public.village_match()->>'status' = 'waiting';
    perform public.test_wait(1.6);
    assert public.village_sync(null, 0, 6)#>>'{match,state}' = 'waiting';
    perform public.village_unmatch();
    perform set_config('request.jwt.claim.sub', s::text, false);
    perform public.village_unmatch();

    perform set_config('request.jwt.claim.sub', b::text, false);
    perform public.village_sync(commons, 2, 6);
    perform public.village_say(commons, 'Before');
    perform set_config('request.jwt.claim.sub', h::text, false);
    perform public.village_block(b);
    perform set_config('request.jwt.claim.sub', o::text, false);
    perform public.village_block(b);
    perform set_config('request.jwt.claim.sub', b::text, false);
    perform public.test_wait(1.1);
    perform public.village_say(commons, 'Two blocks are not a mute');
    perform set_config('request.jwt.claim.sub', a::text, false);
    perform set_config('request.jwt.claims', '{"is_anonymous":true}', false);
    perform public.village_block(b);
    perform set_config('request.jwt.claims', '{}', false);
    perform set_config('request.jwt.claim.sub', b::text, false);
    perform public.test_wait(1.1);
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000000','Muted')$$, 'PT403');
    assert public.village_match()->>'status' = 'waiting';
    perform set_config('request.jwt.claim.sub', n::text, false);
    perform public.village_save('Seven','monk',false,'','','','[]');
    perform public.village_sync(null, 0, 6);
    assert public.village_match()->>'status' = 'waiting';
    perform public.village_unmatch();

    perform set_config('request.jwt.claim.sub', h::text, false);
    for i in 1..25 loop
      begin
        perform public.village_block(o);
      exception when sqlstate 'PT429' then
        hit := true;
        exit;
      end;
    end loop;
    assert hit;

    perform public.test_wait(3601);
    perform set_config('request.jwt.claim.sub', b::text, false);
    perform public.village_sync(commons, 2, 6);
    perform public.village_say(commons, 'Back again');
    perform public.village_unmatch();
  end $test$;
  -- The online count spans every room, and drops players who leave or go quiet.
  set role authenticated;
  do $test$
  declare
    host uuid := '00000000-0000-0000-0000-000000000001';
    guest uuid := '00000000-0000-0000-0000-000000000002';
    other uuid := '00000000-0000-0000-0000-000000000003';
    commons uuid := '00000000-0000-0000-0000-000000000000';
    snapshot jsonb;
  begin
    perform public.test_wait(90000);
    perform set_config('request.jwt.claim.sub', host::text, false);
    assert public.village_sync(commons, 0, 6)->>'online' = '1';
    perform set_config('request.jwt.claim.sub', guest::text, false);
    assert public.village_sync(commons, 0, 6)->>'online' = '2';
    perform set_config('request.jwt.claim.sub', other::text, false);
    snapshot := public.village_sync(null, 0, 6);
    assert jsonb_array_length(snapshot->'players') = 1 and snapshot->>'online' = '3';
    -- A pair talking one-to-one still counts once each.
    perform set_config('request.jwt.claim.sub', host::text, false);
    perform public.village_match();
    perform set_config('request.jwt.claim.sub', guest::text, false);
    assert public.village_match()->>'status' = 'matched';
    perform public.test_wait(2);
    snapshot := public.village_sync(commons, 0, 6);
    assert snapshot#>>'{match,state}' = 'matched' and snapshot->>'online' = '3';
    perform set_config('request.jwt.claim.sub', other::text, false);
    perform public.village_leave();
    perform set_config('request.jwt.claim.sub', guest::text, false);
    perform public.test_wait(2);
    assert public.village_sync(commons, 0, 6)->>'online' = '2';
    perform public.test_wait(31);
    assert public.village_sync(commons, 0, 6)->>'online' = '1';
  end $test$;
  reset role;
  select 'moderation tests passed';
`;
