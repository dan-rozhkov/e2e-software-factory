import type {
  InitializeResponse,
  NewSessionResponse,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionNotification,
  ToolCallContent,
} from '@agentclientprotocol/sdk';
import { AcpConnection } from './acp/connection.ts';
import { lastJsonBlock, metaOf, RESULT_SERVER, RESULT_TOOL, submittedArguments } from './acp/result.ts';
import { validate, type JsonSchema } from './acp/schema-check.ts';
import { testingTool, type FactoryConfig } from './config.ts';
import { harnessEnv, harnessFiles, resolveHarness } from './harness.ts';
import type { AgentPrompt } from './prompts.ts';
import type { StageTrace, TranscriptEntry } from './trace/recorder.ts';
import type { Workspace } from './workspace.ts';

export type AgentRun<T> = { sessionId: string; output: T; session: AgentSession };

export class AgentError extends Error {
  readonly sessionId: string | undefined;
  constructor(message: string, sessionId: string | undefined) {
    super(message);
    this.sessionId = sessionId;
  }
}

const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;
const USAGE_LIMIT_WAIT_MS = 3 * 60 * 60 * 1000;
const USAGE_LIMIT_RETRY_MS = 10 * 60 * 1000;

/**
 * The agent's own words when an error says its subscription's usage limit is reached, the way
 * Codex (`usageLimitExceeded`) and Claude Code (`usage limit reached`, `hit your limit`) report it.
 */
export function usageLimitReason(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  if (!/usageLimitExceeded|usage limit|hit your (usage )?limit/i.test(message)) return undefined;
  const data = (error as { data?: unknown }).data;
  const said =
    typeof data === 'object' && data && 'message' in data ? String((data as { message: unknown }).message) : '';
  return said || message;
}
const EDIT_KINDS = new Set(['edit', 'delete', 'move']);

const RESULT_INSTRUCTIONS = `# Finishing

End every turn by calling the \`${RESULT_TOOL}\` tool of the \`${RESULT_SERVER}\` MCP server with your whole result; its input schema is the result format. If it reports problems, fix them and call it again. If you cannot call tools, end your last message with the result as one \`\`\`json block instead.`;

/** Permission modes, most wanted first: Codex, Claude Code, OpenCode. */
const READ_ONLY_MODES = ['read-only', 'default', 'plan'];
const WRITE_MODES = ['agent-full-access', 'bypassPermissions', 'build'];

/** Lowercase letters and digits only, for loose matching of model and effort names. */
/** How long an agent may take to start and open its session, at most. */
const STARTUP_TIMEOUT_MS = 3 * 60 * 1000;

/** Values of forwarded variables that hold credentials: kept out of transcripts. */
function secretValues(env: Record<string, string>): string[] {
  return Object.entries(env)
    .filter(([name, value]) => /KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|HEADERS/i.test(name) && value.length >= 8)
    .map(([, value]) => value);
}

/** Credentials inside a sign-in file such as `~/.codex/auth.json`: string values under token- or key-like names. */
export function fileSecrets(content: string): string[] {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return [];
  }
  const found: string[] = [];
  const walk = (value: unknown, key: string) => {
    if (typeof value === 'string') {
      if (/token|key|secret|password|credential/i.test(key) && value.length >= 8) found.push(value);
    } else if (value && typeof value === 'object') {
      for (const [name, entry] of Object.entries(value)) walk(entry, Array.isArray(value) ? key : name);
    }
  };
  walk(data, '');
  return found;
}

function plain(text: string | null | undefined): string {
  return (text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

type ToolState = {
  title: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  content?: ToolCallContent[];
  meta?: Record<string, unknown>;
};

/**
 * One ACP agent process in a sandbox and the one session it holds. The implementer keeps its
 * session across prompts (task, check fixes, review fixes), so it remembers its own work.
 */
export class AgentSession {
  readonly id: string;
  readonly harness: string;
  readonly schemaKey: string;
  private readonly connection: AcpConnection;
  private readonly agent: AgentPrompt;
  private stage: StageTrace | undefined;
  private readonly tools = new Map<string, ToolState>();
  private text = '';
  private thought = '';
  private costUsd: number | undefined;
  private submitted: unknown[] = [];
  private secrets: string[] = [];

  private constructor(options: { id: string; connection: AcpConnection; agent: AgentPrompt; schemaKey: string }) {
    this.id = options.id;
    this.connection = options.connection;
    this.agent = options.agent;
    this.harness = options.agent.harness;
    this.schemaKey = options.schemaKey;
  }

  /** Starts the harness in the workspace, opens a session, and selects the model and effort. */
  static async open(options: {
    agent: AgentPrompt;
    workspace: Workspace;
    config: FactoryConfig;
    stage: StageTrace;
    schema: Record<string, unknown>;
    env: Record<string, string>;
  }): Promise<AgentSession> {
    const { agent, workspace, config, stage, schema } = options;
    const harness = resolveHarness(config, agent);
    const { mcp } = testingTool(config);
    const files = harnessFiles(harness);
    for (const file of files) await workspace.writeFile(file.to, file.content);

    const env = { ...harnessEnv(harness), ...options.env };
    // An agent that prints a sign-in file must not put its tokens in the trace.
    const secrets = [
      ...secretValues(env),
      ...files.flatMap((file) => fileSecrets(Buffer.from(file.content).toString('utf8'))),
    ];
    stage.hide(secrets);
    const child = workspace.spawn(harness.command, { env });
    let session: AgentSession | undefined;
    const pendingUpdates: SessionNotification[] = [];
    const connection = new AcpConnection(child, {
      request: async (method, params) => {
        if (method === 'session/request_permission') {
          return (session ?? fallbackPermissions(agent)).answerPermission(params as RequestPermissionRequest);
        }
        throw new Error(`The factory does not offer ${method}`);
      },
      notification: (method, params) => {
        if (method !== 'session/update') return;
        if (session) session.observe(params as SessionNotification);
        else pendingUpdates.push(params as SessionNotification);
      },
    });

    // An agent that stalls before its session is open (a login prompt, a hung sandbox) is stopped.
    const startupMs = Math.min(agent.timeoutMs ?? DEFAULT_TIMEOUT_MS, STARTUP_TIMEOUT_MS);
    let startupExpired = false;
    const startup = setTimeout(() => {
      startupExpired = true;
      connection.close();
    }, startupMs);
    try {
      const init = await connection.request<InitializeResponse>('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'e2e-software-factory', version: '1' },
      });
      const capabilities = init.agentCapabilities as Record<string, unknown> | undefined;
      const sessionCapabilities = (capabilities?.sessionCapabilities ?? {}) as Record<string, unknown>;
      const system = `${agent.system}\n\n${RESULT_INSTRUCTIONS}`;
      const encodedSchema = Buffer.from(JSON.stringify(schema)).toString('base64');
      const created = await connection.request<NewSessionResponse>('session/new', {
        cwd: workspace.repoDir,
        mcpServers: [
          // The testing tool's live session on the app (`e2e`, or `browser` for browser-agent). Some agents
          // (Codex) start MCP servers with an almost empty environment, so the app's address, the testing
          // model's credentials, and the telemetry opt-out are declared here, not inherited.
          {
            name: mcp.name,
            command: mcp.command,
            args: mcp.args,
            env: Object.entries(options.env).map(([name, value]) => ({ name, value })),
          },
          {
            name: RESULT_SERVER,
            command: 'node',
            args: [`${workspace.sandbox.toolsDir}/result-mcp.ts`, encodedSchema],
            env: [],
          },
        ],
        ...(sessionCapabilities.systemPrompt
          ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: system }] } }
          : {}),
      });
      session = new AgentSession({ id: created.sessionId, connection, agent, schemaKey: encodedSchema });
      session.secrets = secrets;
      session.stage = stage;
      session.systemInPrompt = sessionCapabilities.systemPrompt ? undefined : system;
      for (const update of pendingUpdates) session.observe(update);
      // Choosing a value can change what else is offered: codex-acp lists its effort only once the model is set.
      let configOptions = created.configOptions ?? [];
      const model = await session.select(configOptions, 'model', agent.model, (next) => (configOptions = next));
      const effort = await session.select(configOptions, 'effort', agent.effort, (next) => (configOptions = next));
      const mode = await session.selectMode(configOptions);
      stage.record({
        kind: 'session',
        sessionId: created.sessionId,
        agent: init.agentInfo?.name ?? agent.harness,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(mode ? { mode } : {}),
      });
      return session;
    } catch (error) {
      connection.close();
      const reason = startupExpired ? `did not start within ${startupMs}ms` : (error as Error).message;
      throw new AgentError(`${agent.name} could not start ${harness.command.join(' ')}: ${reason}`, session?.id);
    } finally {
      clearTimeout(startup);
    }
  }

  /** The system prompt, when the agent cannot take one in `session/new`: sent ahead of the first prompt. */
  private systemInPrompt: string | undefined;

  /**
   * Picks a session option value: the model or the effort. Takes an exact value, else the one
   * whose value, name, or description mentions the wanted id. Fails when the agent offers the
   * option but not the value; warns when it has no such option at all.
   */
  private async select(
    options: SessionConfigOption[],
    what: 'model' | 'effort',
    wanted: string | undefined,
    onOptions: (options: SessionConfigOption[]) => void = () => undefined,
  ): Promise<string | undefined> {
    if (!wanted) return undefined;
    const option = options.find((entry) =>
      what === 'model'
        ? entry.category === 'model' || entry.id === 'model'
        : entry.category === 'thought_level' || /effort|reasoning|thought/i.test(entry.id),
    );
    if (!option || option.type !== 'select') {
      this.stage?.record({
        kind: 'notice',
        text: `${this.harness} offers no ${what} option; ${wanted} is not applied`,
      });
      return undefined;
    }
    const values = option.options.flatMap((entry) => ('group' in entry ? entry.options : [entry])) as {
      value: string;
      name?: string;
      description?: string | null;
    }[];
    // `claude-opus-5-5` also matches an entry named `Opus 5.5`. Values and names come before
    // descriptions: a `default` entry describes the model it stands for.
    const targets = [plain(wanted), plain(wanted).replace(/^claude/, '')].filter(Boolean);
    const mentions = (texts: (string | null | undefined)[], target: string) =>
      texts.some((text) => plain(text).includes(target));
    const byField = (field: (entry: (typeof values)[number]) => (string | null | undefined)[]) =>
      targets.map((target) => values.find((entry) => mentions(field(entry), target))).find(Boolean);
    const match =
      values.find((entry) => entry.value === wanted) ??
      values.find((entry) => targets.includes(plain(entry.value))) ??
      byField((entry) => [entry.value, entry.name]) ??
      byField((entry) => [entry.description]);
    if (!match) {
      throw new Error(
        `${this.harness} does not offer ${what} ${wanted}; it offers ${values.map((entry) => entry.value).join(', ')}`,
      );
    }
    const answer = (await this.connection.request('session/set_config_option', {
      sessionId: this.id,
      configId: option.id,
      value: match.value,
    })) as { configOptions?: SessionConfigOption[] } | undefined;
    if (answer?.configOptions?.length) onOptions(answer.configOptions);
    return match.value;
  }

  /**
   * Picks the harness's permission mode. A read-only agent gets the mode that asks before every
   * edit, so the factory can refuse it; any other agent gets the mode that never stops to ask:
   * the sandbox is its boundary. Keeps the harness default when no known mode is offered.
   */
  private async selectMode(options: SessionConfigOption[]): Promise<string | undefined> {
    const option = options.find((entry) => entry.category === 'mode' || entry.id === 'mode');
    if (!option || option.type !== 'select') return undefined;
    const values = option.options.flatMap((entry) => ('group' in entry ? entry.options : [entry])) as {
      value: string;
    }[];
    const preferred = this.agent.readOnly ? READ_ONLY_MODES : WRITE_MODES;
    const match = preferred.find((wanted) => values.some((entry) => entry.value === wanted));
    if (!match) return undefined;
    if (match !== option.currentValue) {
      await this.connection.request('session/set_config_option', {
        sessionId: this.id,
        configId: option.id,
        value: match,
      });
    }
    return match;
  }

  answerPermission(request: RequestPermissionRequest): unknown {
    return permissionAnswer(this.agent, request, (entry) => this.stage?.record(entry));
  }

  private flush(): void {
    if (this.thought.trim()) this.stage?.record({ kind: 'thought', text: this.thought });
    if (this.text.trim()) this.stage?.record({ kind: 'message', text: this.text });
    this.thought = '';
  }

  observe({ update }: SessionNotification): void {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (update.content.type === 'text') this.text += update.content.text;
        break;
      case 'agent_thought_chunk':
        if (update.content.type === 'text') this.thought += update.content.text;
        break;
      case 'tool_call':
      case 'tool_call_update': {
        const previous = this.tools.get(update.toolCallId);
        const state: ToolState = {
          title: update.title ?? previous?.title ?? 'tool',
          kind: update.kind ?? previous?.kind,
          status: update.status ?? previous?.status,
          rawInput: update.rawInput ?? previous?.rawInput,
          content: update.content ?? previous?.content,
          meta: Object.keys(metaOf(update)).length > 0 ? metaOf(update) : previous?.meta,
        };
        this.tools.set(update.toolCallId, state);
        if (state.status === 'completed' || state.status === 'failed') {
          if (this.text.trim() || this.thought.trim()) {
            this.flush();
            this.text = '';
          }
          this.tools.delete(update.toolCallId);
          this.stage?.record({
            kind: 'tool',
            title: state.title,
            ...(state.kind ? { toolKind: state.kind } : {}),
            status: state.status,
            input: state.rawInput,
            ...(state.content ? { output: toolOutput(state.content) } : {}),
          });
          const args = submittedArguments({
            rawInput: state.rawInput,
            title: state.title,
            meta: state.meta,
          });
          if (args !== undefined) this.submitted.push(args);
        }
        break;
      }
      case 'usage_update':
        if (update.cost && update.cost.currency === 'USD') this.costUsd = update.cost.amount;
        break;
      default:
        break;
    }
  }

  /** Sends one prompt and waits for the end of the turn, or cancels it after `timeoutMs`. */
  private async prompt(text: string): Promise<{ stopReason: string; text: string }> {
    const timeoutMs = this.agent.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const full = this.systemInPrompt ? `${this.systemInPrompt}\n\n---\n\n${text}` : text;
    this.stage?.record({ kind: 'prompt', text: full });
    this.text = '';
    const costBefore = this.costUsd;
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const turn = this.connection.request<{ stopReason: string }>('session/prompt', {
      sessionId: this.id,
      prompt: [{ type: 'text', text: full }],
    });
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.connection.notify('session/cancel', { sessionId: this.id });
        // An agent that ignores the cancel is stopped; one that ends its turn keeps its session.
        const stop = setTimeout(() => this.close(), 5_000);
        stop.unref();
        turn.then(
          () => clearTimeout(stop),
          () => clearTimeout(stop),
        );
        reject(new AgentError(`${this.agent.name} timed out after ${timeoutMs}ms`, this.id));
      }, timeoutMs);
    });
    try {
      const response = await Promise.race([turn, timedOut]);
      // Only a turn that ran carried the system prompt: a prompt the agent rejected sends it again.
      this.systemInPrompt = undefined;
      const message = this.text;
      this.flush();
      this.text = '';
      const costUsd = this.costUsd !== undefined ? this.costUsd - (costBefore ?? 0) : undefined;
      this.stage?.record({
        kind: 'turn',
        stopReason: response.stopReason,
        durationMs: Date.now() - started,
        ...(costUsd !== undefined ? { costUsd } : {}),
      });
      return { stopReason: response.stopReason, text: message };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Runs one task and returns the result the agent submitted, checked against `schema`. Without
   * a valid result, it asks once more in the same session, then fails.
   */
  async run<T>(
    stage: StageTrace,
    task: string,
    schema: Record<string, unknown>,
    limits: Pick<FactoryConfig['limits'], 'usageLimitWaitMs' | 'usageLimitRetryMs'> = {},
  ): Promise<T> {
    this.stage = stage;
    stage.hide(this.secrets);
    stage.update({ sessionId: this.id });
    let problems: string[] = ['no result was submitted'];
    let request = task;
    for (let attempt = 1; attempt <= 2; attempt++) {
      this.submitted = [];
      const turn = await this.promptThroughUsageLimits(request, task, limits);
      if (turn.stopReason === 'refusal') throw new AgentError(`${this.agent.name} refused the task`, this.id);
      const candidates = this.submitted.toReversed();
      // A json block in the message counts only when the agent never called the tool.
      const block = this.submitted.length === 0 ? lastJsonBlock(turn.text) : undefined;
      if (block !== undefined) candidates.push(block);
      for (const candidate of candidates) {
        const errors = validate(schema as JsonSchema, candidate);
        if (errors.length === 0) {
          stage.record({ kind: 'result', output: candidate });
          return candidate as T;
        }
        if (candidate === candidates[0]) problems = errors;
      }
      if (candidates.length === 0) problems = ['no result was submitted'];
      request = `Your turn ended without a valid result:\n${problems.map((problem) => `- ${problem}`).join('\n')}\n\nCall \`${RESULT_TOOL}\` now with the whole result.`;
    }
    throw new AgentError(`${this.agent.name} returned no valid result: ${problems.join('; ')}`, this.id);
  }

  /**
   * Sends a prompt. When the subscription's usage limit stops the turn, waits and asks again in the
   * same session, so the agent keeps what it did, until the limit lifts or `usageLimitWaitMs` passes.
   */
  private async promptThroughUsageLimits(
    request: string,
    task: string,
    limits: Pick<FactoryConfig['limits'], 'usageLimitWaitMs' | 'usageLimitRetryMs'>,
  ): Promise<{ stopReason: string; text: string }> {
    const deadline = Date.now() + (limits.usageLimitWaitMs ?? USAGE_LIMIT_WAIT_MS);
    const retryMs = limits.usageLimitRetryMs ?? USAGE_LIMIT_RETRY_MS;
    for (;;) {
      try {
        return await this.prompt(request);
      } catch (error) {
        const reason = usageLimitReason(error);
        if (!reason || this.connection.closed || Date.now() + retryMs > deadline) throw error;
        const minutes = Math.round(retryMs / 60_000);
        const text = `${this.agent.name} hit its usage limit (${reason}); trying again in ${minutes ? `${minutes} min` : `${retryMs} ms`}`;
        this.stage?.record({ kind: 'notice', text });
        console.log(`[${this.agent.name}] ${text}`);
        await new Promise((resolve) => setTimeout(resolve, retryMs));
        request = `A usage limit stopped your last turn; it has lifted. Continue the task below from where you stopped: the work you already did is still here. Finish as the task says.\n\n${task}`;
      }
    }
  }

  close(): void {
    if (!this.connection.closed) this.connection.close();
  }
}

/** Answers a permission request: a read-only agent may not edit, delete, or move files. */
function permissionAnswer(
  agent: AgentPrompt,
  request: RequestPermissionRequest,
  record: (entry: TranscriptEntry) => void,
): unknown {
  const kind = request.toolCall.kind ?? undefined;
  const refuse = agent.readOnly === true && kind !== undefined && EDIT_KINDS.has(kind);
  const order = refuse ? ['reject_once', 'reject_always'] : ['allow_always', 'allow_once'];
  const option = order.map((wanted) => request.options.find((entry) => entry.kind === wanted)).find(Boolean);
  record({
    kind: 'permission',
    title: request.toolCall.title ?? kind ?? 'tool',
    outcome: refuse ? 'refused (read-only)' : 'allowed',
  });
  return option
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : { outcome: { outcome: 'cancelled' } };
}

function fallbackPermissions(agent: AgentPrompt): { answerPermission(request: RequestPermissionRequest): unknown } {
  return { answerPermission: (request) => permissionAnswer(agent, request, () => undefined) };
}

function toolOutput(content: ToolCallContent[]): unknown {
  return content.map((entry) => {
    if (entry.type === 'content')
      return entry.content.type === 'text' ? { type: 'text', text: entry.content.text } : entry.content;
    if (entry.type === 'diff') return { type: 'text', text: `diff ${entry.path}` };
    return entry;
  });
}

/**
 * Runs one agent task. Without `session`, starts the role's harness in the workspace and opens a
 * session; with one, continues it. `extraEnv` adds variables to a new agent process, such as the
 * app's URL and the testing tool's credentials.
 */
export async function runAgent<T>(options: {
  agent: AgentPrompt;
  task: string;
  workspace: Workspace;
  config: FactoryConfig;
  stage: StageTrace;
  schema: Record<string, unknown>;
  session?: AgentSession;
  extraEnv?: Record<string, string>;
}): Promise<AgentRun<T>> {
  const { agent, workspace, config, stage, schema } = options;
  stage.update({ agent: agent.name, model: agent.model, effort: agent.effort, sandboxId: workspace.id });
  let session = options.session;
  if (session && session.schemaKey !== Buffer.from(JSON.stringify(schema)).toString('base64')) {
    throw new AgentError(`${agent.name}: a session keeps the result schema it was opened with`, session.id);
  }
  if (!session) {
    session = await AgentSession.open({
      agent,
      workspace,
      config,
      stage,
      schema,
      env: {
        APP_URL: workspace.appUrl,
        APP_PORT: String(workspace.appPort),
        IS_SANDBOX: '1',
        DISABLE_AUTOUPDATER: '1',
        // e2e sends anonymous usage telemetry by default: off wherever the factory runs it.
        E2E_TELEMETRY_DISABLED: '1',
        DO_NOT_TRACK: '1',
        ...(agent.harness === 'claude'
          ? stage.run.telemetry.claudeEnv(stage.span, {
              'factory.run_id': stage.run.data.id,
              'factory.issue': String(stage.run.data.issue.number),
              'factory.agent': agent.name,
              'factory.stage': stage.data.id,
            })
          : {}),
        ...options.extraEnv,
      },
    });
  }
  try {
    const output = await session.run<T>(stage, options.task, schema, config.limits);
    return { sessionId: session.id, output, session };
  } catch (error) {
    // A session this call opened dies with it; a session passed in belongs to the caller.
    if (!options.session) session.close();
    throw error;
  }
}
