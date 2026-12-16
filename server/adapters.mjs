// Translate hook payloads into the small set of fields understood by handleHook.
export const SOURCES = Object.freeze(['claude', 'codex']);

const TOOL_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'];
const EVENTS = new Set(['SessionStart', ...TOOL_EVENTS, 'SubagentStart', 'SubagentStop', 'Stop']);
const STRING_FIELDS = [
  'hook_event_name', 'session_id', 'cwd', 'tool_name', 'tool_use_id', 'agent_id',
  'agent_type', 'last_assistant_message', 'agent_transcript_path', 'error',
];

function plainObject(value) {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function strings(obj, keys) {
  const result = {};
  for (const key of keys) if (typeof obj[key] === 'string') result[key] = obj[key];
  return result;
}

function patchTarget(input) {
  for (const value of Object.values(input)) {
    if (typeof value !== 'string') continue;
    const match = /^[ \t]*\*\*\* (?:Update|Add|Delete) File:[ \t]*(\S[^\r\n]*)/m.exec(value);
    if (match) return { file_path: match[1].trim() };
  }
  return {};
}

function codexTool(name, input) {
  const tool = name.replace(/^collaboration\.?(spawn_agent|wait_agent|send_input|close_agent|resume_agent|send_message|followup_task|interrupt_agent|list_agents)$/, '$1');
  switch (tool) {
    case 'spawn_agent': {
      // The message is opaque. Only send the label needed for the pending launch.
      const { task_name, agent_type } = strings(input, ['task_name', 'agent_type']);
      return { tool_name: 'Agent', tool_input: {
        subagent_type: task_name || agent_type || 'default', description: task_name || 'subagent',
      } };
    }
    case 'apply_patch':
      return { tool_name: 'Edit', tool_input: patchTarget(input) };
    case 'shell': case 'exec_command': case 'local_shell': case 'unified_exec': {
      let command = input.command ?? input.cmd ?? input.action?.command;
      if (Array.isArray(command) && command.every((arg) => typeof arg === 'string')) command = command.join(' ');
      return { tool_name: 'Bash', tool_input: typeof command === 'string' ? { command } : {} };
    }
    case 'Bash':
      return { tool_name: tool, tool_input: strings(input, ['command', 'description', 'cwd', 'workdir']) };
    default:
      return { tool_name: tool, tool_input: input };
  }
}

// The town reads only these tool_input fields (server.mjs describes the tool from them).
const INPUT_FIELDS = ['file_path', 'notebook_path', 'path', 'pattern', 'command', 'description', 'url', 'query'];
// The Agent tool launches a subagent: the town shows its type, model and task.
const AGENT_FIELDS = ['subagent_type', 'model', 'prompt'];
// From an Agent tool's result only these numbers/labels are used, to finish the child agent.
function agentResult(r) {
  if (!plainObject(r)) return undefined;
  const out = strings(r, ['agentId', 'status', 'resolvedModel']);
  for (const k of ['totalTokens', 'totalDurationMs']) if (Number.isFinite(r[k])) out[k] = r[k];
  return out;
}

export function normalize(source, payload) {
  if (!SOURCES.includes(source) || !plainObject(payload) || !EVENTS.has(payload.hook_event_name)) return null;
  const event = { ...strings(payload, STRING_FIELDS), source };
  if (plainObject(payload.tool_input)) event.tool_input = payload.tool_input;
  else if (TOOL_EVENTS.includes(event.hook_event_name)) event.tool_input = {};
  if (source === 'codex' && event.tool_name && event.tool_input) {
    Object.assign(event, codexTool(event.tool_name, event.tool_input));
  }
  // Arbitrary tool arguments (MCP calls, file contents) and tool output never leave the
  // shim: forward only the fields the town draws.
  if (event.tool_input) {
    const input = event.tool_input;
    event.tool_input = strings(input, event.tool_name === 'Agent' ? [...INPUT_FIELDS, ...AGENT_FIELDS] : INPUT_FIELDS);
    if (event.tool_name === 'Agent' && typeof input.run_in_background === 'boolean') event.tool_input.run_in_background = input.run_in_background;
  }
  if (event.tool_name === 'Agent') {
    const result = agentResult(payload.tool_response);
    if (result) event.tool_response = result;
  }
  return event;
}
