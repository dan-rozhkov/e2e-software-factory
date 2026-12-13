import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test as base, expect } from 'e2e';
import { fileSecrets, runAgent, usageLimitReason, type AgentSession } from '../factory/src/agent.ts';
import type { FactoryConfig, TestingToolName } from '../factory/src/config.ts';
import type { AgentPrompt } from '../factory/src/prompts.ts';
import { LocalSandbox } from '../factory/src/sandbox/local.ts';
import { Telemetry } from '../factory/src/trace/otel.ts';
import { RunTrace, type StageTrace } from '../factory/src/trace/recorder.ts';
import { Workspace } from '../factory/src/workspace.ts';
import factoryConfig from '../factory.config.ts';

const fakeAgent = new URL('./fixtures/fake-acp-agent.ts', import.meta.url).pathname;
const resultMcp = new URL('../factory/src/acp/result-mcp.ts', import.meta.url).pathname;

const config: FactoryConfig = {
  ...factoryConfig,
  sandbox: { ...factoryConfig.sandbox, driver: 'local' },
  harnesses: { fake: { command: ['node', fakeAgent], env: [] } },
};

const anything = { type: 'object' } as const;
const okSchema = {
  type: 'object',
  required: ['ok'],
  additionalProperties: false,
  properties: { ok: { type: 'boolean' } },
} as const;

type Run = <T>(options: {
  script: unknown[][];
  schema?: Record<string, unknown>;
  agent?: Partial<AgentPrompt>;
  session?: AgentSession;
  env?: Record<string, string>;
  limits?: Partial<FactoryConfig['limits']>;
  testing?: TestingToolName;
}) => Promise<{ output: T; session: AgentSession; stage: StageTrace; transcript: () => string }>;

/** Runs the factory's ACP runner against the scripted fake agent in a local sandbox. */
const test = base.extend<{ run: Run }>({
  // oxlint-disable-next-line no-empty-pattern
  run: async ({}, use) => {
    const sandbox = await LocalSandbox.create();
    const workspace = new Workspace(sandbox, config, 'local/test', '');
    mkdirSync(workspace.repoDir, { recursive: true });
    const trace = new RunTrace(
      {
        id: `acp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        repo: 'local/test',
        issue: { number: 1, title: 't', url: '' },
      },
      new Telemetry(),
    );
    const sessions: AgentSession[] = [];
    try {
      await use(async ({ script, schema = anything, agent = {}, session, env = {}, limits = {}, testing }) => {
        const stage = trace.stage('agent');
        const result = await runAgent({
          agent: { name: 'implementer', harness: 'fake', system: 'SYS', ...agent },
          task: 'Do the task',
          workspace,
          config: {
            ...config,
            limits: { ...config.limits, ...limits },
            testing: { ...config.testing, tool: testing ?? config.testing.tool },
          },
          stage,
          schema,
          session,
          extraEnv: { FAKE_ACP_SCRIPT: JSON.stringify(script), ...env },
        });
        sessions.push(result.session);
        const transcript = () => readFileSync(join(trace.dir, stage.data.transcript ?? ''), 'utf8');
        return { output: result.output as never, session: result.session, stage, transcript };
      });
    } finally {
      for (const session of sessions) session.close();
      await sandbox.kill();
    }
  },
});

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
}

test.describe('ACP runner', { tags: ['factory'] }, () => {
  test('waits out a usage limit, then continues the task in the same session', async ({ run }) => {
    const { output, transcript } = await run<{ prompt: string; prompts: number }>({
      script: [[{ usageLimit: true }], [{ echo: true }]],
      limits: { usageLimitRetryMs: 50, usageLimitWaitMs: 5_000 },
    });

    expect(output.prompts).toBe(2);
    expect(output.prompt).toContain('usage limit');
    expect(output.prompt).toContain('Do the task');
    expect(transcript()).toContain('hit its usage limit');
  });

  test('keeps the role in the prompt it sends again after a usage limit, when the harness takes no system prompt', async ({
    run,
  }) => {
    const { output } = await run<{ prompt: string; prompts: number; system: string | null }>({
      script: [[{ usageLimit: true }], [{ echo: true }]],
      limits: { usageLimitRetryMs: 50, usageLimitWaitMs: 5_000 },
      env: { FAKE_ACP_NO_SYSTEM_PROMPT: '1' },
    });

    expect(output.system).toBeNull();
    expect(output.prompts).toBe(2);
    expect(output.prompt).toContain('SYS');
    expect(output.prompt).toContain('Do the task');
  });

  test('gives the e2e MCP server the app’s address, the verifier’s credentials, and the telemetry opt-out', async ({
    run,
  }) => {
    const { output } = await run<{ e2eEnv: Record<string, string> }>({
      script: [[{ echo: true }]],
      env: { OPENAI_API_KEY: 'sk-verifier-key' },
    });

    expect(output.e2eEnv.APP_URL).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):\d+/);
    expect(output.e2eEnv.APP_PORT).toMatch(/^\d+$/);
    expect(output.e2eEnv.OPENAI_API_KEY).toBe('sk-verifier-key');
    expect(output.e2eEnv.E2E_TELEMETRY_DISABLED).toBe('1');
  });

  test('the e2e tool gives agents the e2e MCP server', async ({ run }) => {
    const { output } = await run<{ mcpServers: { name: string; command: string; args: string[] }[] }>({
      script: [[{ echo: true }]],
      testing: 'e2e',
    });

    const names = output.mcpServers.map((server) => server.name);
    expect(names).toContain('e2e');
    expect(names).not.toContain('browser');
    expect(output.mcpServers.find((server) => server.name === 'e2e')?.args).toEqual(['exec', 'e2e', 'mcp']);
  });

  test('the browser-agent tool gives agents the browser MCP server with the app’s address and the model’s key', async ({
    run,
  }) => {
    const { output } = await run<{ mcpServers: { name: string; command: string; args: string[]; env: string[] }[] }>({
      script: [[{ echo: true }]],
      testing: 'browser-agent',
      env: { OPENROUTER_API_KEY: 'sk-or-test' },
    });

    const names = output.mcpServers.map((server) => server.name);
    expect(names).toContain('browser');
    expect(names).not.toContain('e2e');
    const browser = output.mcpServers.find((server) => server.name === 'browser')!;
    expect([browser.command, ...browser.args]).toEqual(['pnpm', 'exec', 'browser-agent-mcp']);
    expect(browser.env).toContain('APP_URL');
    expect(browser.env).toContain('OPENROUTER_API_KEY');
  });

  test('stops once a usage limit outlasts usageLimitWaitMs', async ({ run }) => {
    const message = await failure(
      run({
        script: [[{ usageLimit: true }], [{ usageLimit: true }], [{ usageLimit: true }], [{ usageLimit: true }]],
        limits: { usageLimitRetryMs: 100, usageLimitWaitMs: 250 },
      }),
    );

    expect(message).toContain('usage limit');
  });

  test('returns the arguments of the submit_result call', async ({ run }) => {
    const { output } = await run<{ ok: boolean }>({
      script: [[{ text: 'Working' }, { submit: { ok: true } }]],
      schema: okSchema,
    });

    expect(output).toEqual({ ok: true });
  });

  test('unwraps a submit_result call reported the way Codex reports MCP calls', async ({ run }) => {
    const { output } = await run<{ ok: boolean }>({ script: [[{ submitCodex: { ok: false } }]], schema: okSchema });

    expect(output).toEqual({ ok: false });
  });

  test('falls back to the last json block of the final message', async ({ run }) => {
    const { output } = await run<{ ok: boolean }>({
      script: [[{ text: 'Done.\n```json\n{"ok": false}\n```\nThat is all.\n```json\n{"ok": true}\n```' }]],
      schema: okSchema,
    });

    expect(output).toEqual({ ok: true });
  });

  test('asks once more in the same session when no valid result came back', async ({ run }) => {
    const { output } = await run<{ ok: boolean }>({
      script: [[{ submit: { ok: 'yes' } }], [{ submit: { ok: true } }]],
      schema: okSchema,
    });

    expect(output).toEqual({ ok: true });
  });

  test('fails after the second turn without a result, naming the schema problem', async ({ run }) => {
    const message = await failure(
      run({ script: [[{ text: 'no result' }], [{ submit: { ok: 'still no' } }]], schema: okSchema }),
    );

    expect(message).toContain('no valid result');
    expect(message).toContain('$.ok must be boolean');
  });

  test('refuses edit permissions for a read-only agent', async ({ run }) => {
    const { output } = await run<{ outcome: string }>({
      script: [[{ edit: 'src/main.ts' }]],
      agent: { readOnly: true },
    });

    expect(output.outcome).toBe('reject_once');
  });

  test('grants edit permissions to an agent that may write', async ({ run }) => {
    const { output } = await run<{ outcome: string }>({ script: [[{ edit: 'src/main.ts' }]] });

    expect(output.outcome).toBe('allow_always');
  });

  test('puts a read-only agent in the harness mode that asks before every edit', async ({ run }) => {
    const { output } = await run<{ mode: string }>({ script: [[{ echo: true }]], agent: { readOnly: true } });

    expect(output.mode).toBe('read-only');
  });

  test('puts an agent that may write in the harness mode that never stops to ask', async ({ run }) => {
    const { output } = await run<{ mode: string }>({ script: [[{ echo: true }]] });

    expect(output.mode).toBe('agent-full-access');
  });

  test('sends the role prompt as the system prompt and selects the model and effort', async ({ run }) => {
    const { output } = await run<Record<string, unknown>>({
      script: [[{ echo: true }]],
      agent: { model: 'claude-opus-5-5', effort: 'high' },
    });

    expect(output.system).toContain('SYS');
    expect(output.system).toContain('submit_result');
    expect(output.prompt).toBe('Do the task');
    expect(output.model).toBe('opus');
    expect(output.effort).toBe('high');
  });

  test('selects an effort the harness offers only once the model is chosen, as Codex does', async ({ run }) => {
    const { output } = await run<Record<string, unknown>>({
      script: [[{ echo: true }]],
      agent: { model: 'sonnet', effort: 'medium' },
      env: { FAKE_ACP_EFFORT_AFTER_MODEL: '1' },
    });

    expect(output.model).toBe('sonnet');
    expect(output.effort).toBe('medium');
  });

  test('fails when the harness does not offer the model, listing what it offers', async ({ run }) => {
    const message = await failure(run({ script: [[{ echo: true }]], agent: { model: 'gpt-9' } }));

    expect(message).toContain('gpt-9');
    expect(message).toContain('default, opus, sonnet');
  });

  test('a later prompt continues the same session', async ({ run }) => {
    const first = await run<{ prompts: number }>({ script: [[{ echo: true }], [{ echo: true }]] });
    const second = await run<{ prompts: number }>({ script: [], session: first.session });

    expect(first.output.prompts).toBe(1);
    expect(second.output.prompts).toBe(2);
    expect(second.session).toBe(first.session);
  });

  test('cancels and fails a prompt that runs past timeoutMs', async ({ run }) => {
    const message = await failure(run({ script: [[{ sleep: 30_000 }]], agent: { timeoutMs: 500 } }));

    expect(message).toContain('timed out after 500ms');
  });

  test('gives up on an agent that does not start within timeoutMs', async ({ run }) => {
    const started = Date.now();
    const message = await failure(run({ script: [], agent: { timeoutMs: 500 }, env: { FAKE_ACP_HANG: 'initialize' } }));

    expect(message).toContain('did not start within 500ms');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test('keeps the session of an agent that obeys the cancel after a timeout', async ({ run }) => {
    const first = await run<{ prompts: number }>({
      script: [[{ echo: true }], [{ sleep: 30_000 }], [{ echo: true }]],
      agent: { timeoutMs: 1_000 },
    });
    const message = await failure(run({ script: [], session: first.session, agent: { timeoutMs: 1_000 } }));
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    const third = await run<{ prompts: number }>({ script: [], session: first.session, agent: { timeoutMs: 1_000 } });

    expect(message).toContain('timed out');
    expect(third.output.prompts).toBe(3);
  });

  test('ignores another tool whose input names submit_result as its tool', async ({ run }) => {
    const { output } = await run<{ ok: boolean }>({
      script: [[{ call: { session: 's1', tool: 'submit_result', args: { ok: true } } }], [{ submit: { ok: false } }]],
      schema: okSchema,
    });

    expect(output).toEqual({ ok: false });
  });

  test('takes no json block from the message once submit_result was called', async ({ run }) => {
    const { output } = await run<{ ok: boolean }>({
      script: [[{ submit: { ok: 'yes' } }, { text: '```json\n{"ok": true}\n```' }], [{ submit: { ok: false } }]],
      schema: okSchema,
    });

    expect(output).toEqual({ ok: false });
  });

  test('keeps the values of the variables it forwards out of the transcript', async ({ run }) => {
    const secret = 'sk-test-0123456789abcdef';
    const { transcript } = await run({
      script: [[{ text: `env says OPENAI_API_KEY=${secret}` }, { submit: { token: secret } }]],
      env: { OPENAI_API_KEY: secret },
    });

    expect(transcript()).not.toContain(secret);
    expect(transcript()).toContain('OPENAI_API_KEY=***');
  });

  test('records the result and the turn in the stage transcript', async ({ run }) => {
    const { stage } = await run({ script: [[{ submit: { ok: true } }]], schema: okSchema });

    expect(stage.data.sessionId).toBe('fake-session');
    expect(stage.data.numTurns).toBe(1);
    expect(stage.data.transcript).toBe(`${stage.data.id}.jsonl`);
  });
});

test.describe('submit_result server', { tags: ['factory'] }, () => {
  test('lists the tool with the stage schema and says what is wrong with a bad result', async () => {
    const child = spawn('node', [resultMcp, Buffer.from(JSON.stringify(okSchema)).toString('base64')], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const call = async (id: number, method: string, params: unknown) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return JSON.parse((await lines.next()).value as string) as { result: Record<string, unknown> };
    };
    try {
      const init = await call(1, 'initialize', { protocolVersion: '2025-06-18' });
      const list = await call(2, 'tools/list', {});
      const bad = await call(3, 'tools/call', { name: 'submit_result', arguments: { ok: 'yes', extra: 1 } });
      const good = await call(4, 'tools/call', { name: 'submit_result', arguments: { ok: true } });

      expect(init.result.capabilities).toEqual({ tools: {} });
      expect(list.result.tools).toEqual([expect.objectContaining({ name: 'submit_result', inputSchema: okSchema })]);
      expect(bad.result.isError).toBe(true);
      expect(JSON.stringify(bad.result.content)).toContain('$.ok must be boolean');
      expect(JSON.stringify(bad.result.content)).toContain('$.extra is not allowed');
      expect(good.result.isError).toBeUndefined();
    } finally {
      child.kill();
    }
  });
});

/** An error the way AcpConnection reports a JSON-RPC error answer. */
const rpc = (message: string, data?: unknown) =>
  Object.assign(new Error(`session/prompt: ${message}${data ? ` (${JSON.stringify(data)})` : ''}`), { data });

test.describe('usage limits', { tags: ['factory'] }, () => {
  test('recognizes the usage-limit errors of Codex and Claude Code, and nothing else', () => {
    expect(
      usageLimitReason(
        rpc('Internal error', {
          message: 'You’ve hit your usage limit. Try again at 8:12 PM.',
          codexErrorInfo: 'usageLimitExceeded',
        }),
      ),
    ).toContain('Try again at 8:12 PM');
    expect(usageLimitReason(rpc('Internal error', 'Claude AI usage limit reached|1767225600'))).toBeTruthy();
    expect(usageLimitReason(rpc('Internal error', "You've hit your limit · resets 3pm (UTC)"))).toBeTruthy();
    expect(usageLimitReason(rpc('Internal error', { message: 'stream disconnected' }))).toBeUndefined();
    expect(usageLimitReason(new Error('implementer timed out after 3600000ms'))).toBeUndefined();
  });
});

test.describe('secrets in sign-in files', { tags: ['factory'] }, () => {
  test('finds the tokens in a sign-in file, so transcripts can hide them', () => {
    const auth = JSON.stringify({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: {
        id_token: 'eyJ.id.token-value',
        access_token: 'eyJ.access.token',
        refresh_token: 'rt_refresh_value',
        account_id: 'acc-1',
      },
      last_refresh: '2026-12-12T10:00:00Z',
    });

    expect(fileSecrets(auth).toSorted()).toEqual(['eyJ.access.token', 'eyJ.id.token-value', 'rt_refresh_value']);
    expect(fileSecrets('{"provider": {"openai": {"options": {"apiKey": "sk-config-key-123"}}}}')).toEqual([
      'sk-config-key-123',
    ]);
    expect(fileSecrets('not json')).toEqual([]);
  });
});
