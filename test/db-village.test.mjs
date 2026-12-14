// Run against an isolated, single-user PostgreSQL instance. No database URL,
// network listener, Supabase credentials or existing database is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const windows = process.platform === 'win32';
const bin = process.env.SWARM_PG_BIN || (windows ? 'C:/Program Files/PostgreSQL/17/bin' : '/usr/lib/postgresql/17/bin');
const exe = name => join(bin, name + (windows ? '.exe' : ''));
const available = existsSync(exe('initdb')) && existsSync(exe('postgres')) && process.getuid?.() !== 0;
const migration = new URL('../supabase/migrations/20261213224500_village_multiplayer.sql', import.meta.url);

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
    const sql = [bootstrap, readFileSync(migration, 'utf8'), scenarios]
      .map(block => block.replace(/--[^\r\n]*/g, '').replace(/[\r\n]+/g, ' ')).join('\n') + '\n';
    const output = run('postgres', ['--single', '-D', data, 'postgres'], sql);
    assert.match(output, /village tests passed/);
  } finally {
    if (dirname(data) === root && basename(data).startsWith('swarm-village-db-')) {
      rmSync(data, { recursive: true, force: true });
    }
  }
});

const bootstrap = `
  create role anon;
  create role authenticated;
  create role service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub',true), '')::uuid;
  $$;
  insert into auth.users values
    ('00000000-0000-0000-0000-000000000001'),
    ('00000000-0000-0000-0000-000000000002'),
    ('00000000-0000-0000-0000-000000000003');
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
`;

const scenarios = `
  do $$ begin
    assert (select count(*) = 7 from pg_proc
      where pronamespace = 'public'::regnamespace and proname like 'village_%');
    assert (select count(*) = 7 from pg_proc
      where pronamespace = 'public'::regnamespace and proname like 'village_%'
      and has_function_privilege('authenticated', oid, 'execute')
      and not has_function_privilege('service_role', oid, 'execute')
      and not has_function_privilege('anon', oid, 'execute'));
    assert not exists (select 1 from pg_proc where pronamespace = 'village_private'::regnamespace
      and (has_function_privilege('anon', oid, 'execute')
        or has_function_privilege('authenticated', oid, 'execute')));
    assert not has_schema_privilege('authenticated', 'village_private', 'usage');
    assert (select count(*) = 3 from pg_class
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
    assert public.village_list()#>'{0,buildings}' = halls;
    assert not (public.village_list()->0 ? 'last_spoke_at');
    perform public.expect_error('select public.village_sync(null,27,0)', '22023');
    snapshot := public.village_sync(host,2,3);
    assert snapshot->>'hosting' = 'false';
    assert snapshot#>>'{island,is_open}' = 'true';
    assert jsonb_array_length(snapshot->'players') = 2;
    assert snapshot->'messages' = '[]'::jsonb;
    assert snapshot#>>'{players,0,x}' = '2';
    assert public.village_list()#>>'{0,visitors}' = '1';
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','<img>')$$,'22023');
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001',repeat('a',241))$$,'22023');
    perform public.village_say(host, 'Hello!');
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','Flood')$$,'PT429');
    perform set_config('request.jwt.claim.sub', other::text, false);
    perform public.village_save('Third','paladin',true,'','','','[]');
    assert jsonb_array_length(public.village_list()) = 1;
    perform public.village_sync(null,0,6);
    perform public.expect_error($$select public.village_say('00000000-0000-0000-0000-000000000001','Wrong room')$$,'PT409');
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
