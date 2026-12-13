// Fakes Claude Code hook traffic so the village can be tested without real agents.
// usage: node tools/simulate.mjs [agentCount=8] [--loop]
const URL_ = `http://127.0.0.1:${process.env.SWARM_VILLAGE_PORT || 4747}/hook`;
const N = Number(process.argv[2]) || 8;
const LOOP = process.argv.includes('--loop');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const rid = () => Math.random().toString(36).slice(2, 10);

async function post(ev) {
  try {
    const r = await fetch(URL_, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ev) });
    const j = await r.json();
    if (j.hookSpecificOutput?.additionalContext) console.log(`  ↳ whisper delivered to ${ev.agent_id}:\n    ${j.hookSpecificOutput.additionalContext.split('\n')[1]}`);
  } catch (e) { console.error('server not reachable:', e.message); process.exit(1); }
}

const TASKS = [
  ['Explore', 'Map the auth module', 'Find every file involved in login and session handling and summarize the flow.'],
  ['Explore', 'Find payment webhooks', 'Locate all Stripe webhook handlers and list the events they process.'],
  ['general-purpose', 'Refactor API client', 'Replace the hand-rolled fetch wrapper in src/api with a typed client and update call sites.'],
  ['general-purpose', 'Write unit tests for cart', 'Add Vitest coverage for src/cart/*.ts, aim for edge cases around discounts.'],
  ['Plan', 'Plan DB migration', 'Design a zero-downtime migration from Postgres 14 to 16 with the new schema.'],
  ['general-purpose', 'Fix flaky e2e test', 'checkout.spec.ts fails 1 in 5 runs on CI. Find out why and fix it.'],
  ['web-research', 'Research rate-limit libs', 'Compare 3 Node rate limiting libraries for Redis-backed sliding windows.'],
  ['general-purpose', 'Update README & docs', 'Document the new env vars and the deploy steps.'],
  ['Explore', 'Audit dependencies', 'List outdated and vulnerable npm packages with upgrade paths.'],
  ['code-reviewer', 'Review PR #482', 'Review the diff for the search feature and flag correctness bugs.'],
  ['general-purpose', 'Add dark mode', 'Implement theme tokens and a toggle in the settings page.'],
  ['Plan', 'Design caching layer', 'Propose a caching strategy for the product catalog endpoints.'],
];
const FILES = ['src/auth/session.ts', 'src/api/client.ts', 'src/cart/discounts.ts', 'tests/checkout.spec.ts', 'README.md', 'package.json', 'src/db/schema.sql', 'src/server/webhooks.ts', 'src/ui/Settings.tsx'];
const TOOLS = [
  () => ['Read', { file_path: pick(FILES) }],
  () => ['Read', { file_path: pick(FILES) }],
  () => ['Grep', { pattern: pick(['useSession', 'stripe\\.', 'TODO', 'fetch\\(', 'cache']), path: 'src' }],
  () => ['Glob', { pattern: pick(['src/**/*.ts', '**/*.test.ts', 'docs/*.md']) }],
  () => ['Edit', { file_path: pick(FILES) }],
  () => ['Write', { file_path: pick(FILES) }],
  () => ['Bash', { command: pick(['npm test', 'npx tsc --noEmit', 'git diff --stat', 'npm run lint']), description: pick(['Run the test suite', 'Type-check the project', 'Show changed files', 'Lint the code']) }],
  () => ['WebFetch', { url: pick(['https://docs.stripe.com/webhooks', 'https://www.npmjs.com/package/rate-limiter-flexible', 'https://nodejs.org/api/']) }],
  () => ['WebSearch', { query: pick(['postgres 16 logical replication', 'vitest mock timers', 'redis sliding window rate limit']) }],
  () => ['mcp__github__get_pull_request', { number: 482 }],
];

async function runAgent(session, task, delay) {
  await sleep(delay);
  const [type, description, prompt] = task;
  const toolUseId = 'toolu_' + rid();
  const agentId = 'a' + rid();
  await post({ hook_event_name: 'PreToolUse', session_id: session, cwd: 'C:/code/shop-app', tool_name: 'Agent', tool_use_id: toolUseId, tool_input: { subagent_type: type, description, prompt } });
  await sleep(300 + Math.random() * 500);
  await post({ hook_event_name: 'SubagentStart', session_id: session, cwd: 'C:/code/shop-app', agent_id: agentId, agent_type: type });
  console.log(`+ ${type.padEnd(16)} ${description}  (${agentId})`);
  const steps = 6 + Math.floor(Math.random() * 14);
  for (let i = 0; i < steps; i++) {
    await sleep(900 + Math.random() * 2600);
    const [tool_name, tool_input] = pick(TOOLS)();
    const id = 'toolu_' + rid();
    await post({ hook_event_name: 'PreToolUse', session_id: session, agent_id: agentId, agent_type: type, tool_name, tool_input, tool_use_id: id });
    await sleep(300 + Math.random() * 1800);
    const fail = Math.random() < 0.06;
    await post({ hook_event_name: fail ? 'PostToolUseFailure' : 'PostToolUse', session_id: session, agent_id: agentId, agent_type: type, tool_name, tool_input, tool_use_id: id, error: fail ? 'Command exited with code 1' : undefined, tool_response: {} });
  }
  await sleep(500);
  const result = `## ${description}\n\nDone. Touched ${2 + Math.floor(Math.random() * 6)} files.\n- Key finding: ${pick(['session tokens refresh in middleware', 'two handlers duplicate logic', 'race condition in cart totals', 'docs were 3 versions behind'])}\n- Next step: ${pick(['add integration test', 'remove dead code', 'ship behind a flag'])}`;
  await post({ hook_event_name: 'SubagentStop', session_id: session, agent_id: agentId, agent_type: type, last_assistant_message: result, agent_transcript_path: '' });
  await post({ hook_event_name: 'PostToolUse', session_id: session, tool_name: 'Agent', tool_use_id: toolUseId, tool_input: { subagent_type: type, description }, tool_response: { status: 'completed', agentId, totalTokens: 20000 + Math.floor(Math.random() * 60000), totalDurationMs: 30000 } });
  console.log(`✓ ${description}`);
}

const session = 'sim-' + rid();
do {
  await post({ hook_event_name: 'SessionStart', session_id: session, cwd: 'C:/code/shop-app', source: 'startup' });
  const tasks = [...TASKS].sort(() => Math.random() - 0.5).slice(0, N);
  await Promise.all(tasks.map((t, i) => runAgent(session, t, i * 900 + Math.random() * 600)));
  if (LOOP) await sleep(8000);
} while (LOOP);
