import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { test as base, expect } from 'e2e';
import { runAgent, type AgentSession } from '../factory/src/agent.ts';
import type { FactoryConfig } from '../factory/src/config.ts';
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
}) => Promise<{ output: T; session: AgentSession; stage: StageTrace }>;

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
      await use(async ({ script, schema = anything, agent = {}, session }) => {
        const stage = trace.stage('agent');
        const result = await runAgent({
          agent: { name: 'implementer', harness: 'fake', system: 'SYS', ...agent },
          task: 'Do the task',
          workspace,
          config,
          stage,
          schema,
          session,
          extraEnv: { FAKE_ACP_SCRIPT: JSON.stringify(script) },
        });
        sessions.push(result.session);
        return { output: result.output as never, session: result.session, stage };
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
