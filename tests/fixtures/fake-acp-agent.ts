/**
 * A scripted ACP agent for the factory's runner tests. FAKE_ACP_SCRIPT is a JSON array with one
 * list of actions per prompt; the agent plays the list for the prompt it is on, then ends the turn.
 *
 * Actions:
 * - `{ "submit": {...} }`: a completed `submit_result` call the way Claude Code reports it
 * - `{ "submitCodex": {...} }`: the same, wrapped the way Codex reports MCP calls
 * - `{ "text": "..." }`: an agent message chunk
 * - `{ "edit": "path" }`: asks permission to edit, then submits `{ "outcome": <option kind> }`
 * - `{ "echo": true }`: submits what it received: system prompt, prompt text, prompt count, model, effort, MCP servers
 * - `{ "sleep": ms }`: waits, unless the prompt is cancelled first
 * - `{ "call": {...} }`: a completed tool call with this raw input and no adapter metadata
 * - `{ "usageLimit": true }`: fails the prompt with the error codex-acp sends when the subscription's usage limit is hit
 *
 * FAKE_ACP_HANG=initialize makes the agent never answer `initialize`.
 * FAKE_ACP_NO_SYSTEM_PROMPT=1 does not offer a system prompt in `session/new`, the way Codex does not.
 * FAKE_ACP_EFFORT_AFTER_MODEL=1 offers the effort option (as `reasoning_effort`) only in the
 * answer to choosing a model, the way codex-acp does.
 */
import { createInterface } from 'node:readline';

type Action = {
  submit?: unknown;
  submitCodex?: unknown;
  text?: string;
  edit?: string;
  echo?: boolean;
  sleep?: number;
  call?: unknown;
  usageLimit?: boolean;
};

const script = JSON.parse(process.env.FAKE_ACP_SCRIPT ?? '[]') as Action[][];
let prompts = 0;
let nextId = 1000;
let system: string | null = null;
/** The variables the client declared for the e2e MCP server. */
let e2eEnv: Record<string, string> = {};
let mcpServers: { name: string; command: string; args: string[]; env: string[] }[] = [];
let model = 'default';
let effort = 'default';
let mode = 'agent';
let cancel: (() => void) | undefined;
const waiting = new Map<number, (result: unknown) => void>();

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function update(sessionUpdate: Record<string, unknown>): void {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fake-session', update: sessionUpdate } });
}

function submit(rawInput: unknown, meta: Record<string, unknown>): void {
  const toolCallId = `call-${nextId++}`;
  update({
    sessionUpdate: 'tool_call',
    toolCallId,
    title: 'submit_result',
    kind: 'other',
    status: 'pending',
    rawInput,
    _meta: meta,
  });
  update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
}

const claudeMeta = { claudeCode: { toolName: 'mcp__factory__submit_result' } };

function ask(method: string, params: unknown): Promise<unknown> {
  const id = nextId++;
  send({ jsonrpc: '2.0', id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

async function play(actions: Action[], text: string): Promise<string> {
  for (const action of actions) {
    if (action.usageLimit) {
      throw Object.assign(new Error('Internal error'), {
        code: -32603,
        data: {
          message: 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage or try again at 8:12 PM.',
          codexErrorInfo: 'usageLimitExceeded',
        },
      });
    }
    if (action.text !== undefined)
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: action.text } });
    if (action.submit !== undefined) submit(action.submit, claudeMeta);
    if (action.submitCodex !== undefined) {
      submit({ server: 'factory', tool: 'submit_result', arguments: action.submitCodex }, { is_mcp_tool_call: true });
    }
    if (action.call !== undefined) {
      const toolCallId = `call-${nextId++}`;
      update({
        sessionUpdate: 'tool_call',
        toolCallId,
        title: 'call',
        kind: 'other',
        status: 'pending',
        rawInput: action.call,
      });
      update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
    }
    if (action.echo) submit({ system, prompt: text, prompts, model, effort, mode, e2eEnv, mcpServers }, claudeMeta);
    if (action.edit !== undefined) {
      const toolCallId = `edit-${nextId++}`;
      const toolCall = { toolCallId, title: `Edit ${action.edit}`, kind: 'edit', status: 'pending' };
      update({ sessionUpdate: 'tool_call', ...toolCall });
      const answer = (await ask('session/request_permission', {
        sessionId: 'fake-session',
        toolCall,
        options: [
          { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
          { optionId: 'always', name: 'Always', kind: 'allow_always' },
          { optionId: 'no', name: 'Reject', kind: 'reject_once' },
        ],
      })) as { outcome: { outcome: string; optionId?: string } };
      const kinds: Record<string, string> = { yes: 'allow_once', always: 'allow_always', no: 'reject_once' };
      submit({ outcome: kinds[answer.outcome.optionId ?? ''] ?? answer.outcome.outcome }, claudeMeta);
    }
    if (action.sleep !== undefined) {
      const cancelled = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), action.sleep);
        cancel = () => {
          clearTimeout(timer);
          resolve(true);
        };
      });
      cancel = undefined;
      if (cancelled) return 'cancelled';
    }
  }
  return 'end_turn';
}

async function handle(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case 'initialize':
      if (process.env.FAKE_ACP_HANG === 'initialize') return new Promise(() => undefined);
      return {
        protocolVersion: 1,
        agentCapabilities: {
          mcpCapabilities: { http: false },
          sessionCapabilities:
            process.env.FAKE_ACP_NO_SYSTEM_PROMPT === '1' ? {} : { systemPrompt: { mode: { append: {} } } },
        },
        agentInfo: { name: 'fake-agent', version: '1' },
      };
    case 'session/new': {
      const prompt = params.systemPrompt as { content?: { text: string }[] } | undefined;
      system = prompt?.content?.map((block) => block.text).join('\n') ?? null;
      const servers = (params.mcpServers ?? []) as {
        name: string;
        command: string;
        args?: string[];
        env?: { name: string; value: string }[];
      }[];
      mcpServers = servers.map((server) => ({
        name: server.name,
        command: server.command,
        args: server.args ?? [],
        env: (server.env ?? []).map((v) => v.name),
      }));
      e2eEnv = Object.fromEntries(
        (servers.find((server) => server.name === 'e2e')?.env ?? []).map((v) => [v.name, v.value]),
      );
      return {
        sessionId: 'fake-session',
        configOptions: configOptions(process.env.FAKE_ACP_EFFORT_AFTER_MODEL !== '1'),
      };
    }
    case 'session/set_config_option':
      if (params.configId === 'model') model = String(params.value);
      if (params.configId === 'effort' || params.configId === 'reasoning_effort') effort = String(params.value);
      if (params.configId === 'mode') mode = String(params.value);
      return { configOptions: process.env.FAKE_ACP_EFFORT_AFTER_MODEL === '1' ? configOptions(true) : [] };
    case 'session/prompt': {
      const blocks = params.prompt as { type: string; text?: string }[];
      const text = blocks.map((block) => block.text ?? '').join('\n');
      prompts++;
      const stopReason = await play(script[prompts - 1] ?? [], text);
      return { stopReason };
    }
    default:
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line) as {
    id?: number;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
  };
  if (message.method === 'session/cancel') {
    cancel?.();
    return;
  }
  if (message.method && message.id !== undefined) {
    const id = message.id;
    handle(message.method, message.params ?? {}).then(
      (result) => send({ jsonrpc: '2.0', id, result }),
      (error: Error & { code?: number; data?: unknown }) =>
        send({ jsonrpc: '2.0', id, error: { code: error.code ?? -32603, message: error.message, data: error.data } }),
    );
  } else if (message.id !== undefined) {
    waiting.get(message.id)?.(message.result);
    waiting.delete(message.id);
  }
});

/** The session's options; `withEffort` false leaves out the effort option. */
function configOptions(withEffort: boolean): unknown[] {
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'default',
      options: [
        // As claude-agent-acp lists them: the default names the model it stands for.
        { value: 'default', name: 'Default (recommended)', description: 'Opus 5.5' },
        { value: 'opus', name: 'Opus 5.5', description: 'For complex work and everyday tasks' },
        { value: 'sonnet', name: 'Sonnet 5.5', description: 'Most efficient for simpler tasks' },
      ],
    },
    ...(withEffort
      ? [
          {
            id: process.env.FAKE_ACP_EFFORT_AFTER_MODEL === '1' ? 'reasoning_effort' : 'effort',
            name: 'Effort',
            category: 'thought_level',
            type: 'select',
            currentValue: 'default',
            options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
          },
        ]
      : []),
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'agent',
      options: [
        { value: 'read-only' },
        { value: 'workspace-write' },
        { value: 'agent' },
        { value: 'agent-full-access' },
      ],
    },
  ];
}
