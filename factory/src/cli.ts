import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadEnv, loadFactoryConfig, ROOT, testingTool } from './config.ts';
import { GitHub, sleep } from './github.ts';
import { runIssue } from './pipeline.ts';
import { loadAgentPrompt } from './prompts.ts';
import { promptVars, testingCredentials } from './testing.ts';
import { RUNS_DIR } from './trace/recorder.ts';
import { harnessFiles, resolveHarness, signIn } from './harness.ts';
import { CONTAINER_LABEL, OWNER_LABEL, staleContainers } from './sandbox/docker.ts';
import { killAllSandboxes } from './sandbox/index.ts';
import { verifierEnv, verifierFiles, verifierSettings } from './verifier.ts';
import { Workspace } from './workspace.ts';
import { serveTraces } from './trace/viewer.ts';

const HELP = `e2e software factory

Usage:
  pnpm factory run <issue>        Plan, implement, review, and merge one issue
  pnpm factory watch              Pick up open issues labeled "factory", one at a time
  pnpm factory traces [--port]    Browse the traces of every run (default port 4400)
  pnpm factory template           Build the Docker sandbox image with every harness installed
  pnpm factory doctor             Check the sandbox, each agent's harness and sign-in, the testing tool, and the repository
  pnpm factory smoke              Run this checkout's test suite live in a sandbox, as the agents do
  pnpm factory cleanup            Remove sandbox containers a stopped run left behind
`;

loadEnv();
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: 'string', default: '4400' },
    interval: { type: 'string', default: '60' },
    all: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h' },
  },
});
const [command, argument] = positionals;

if (values.help || !command) {
  console.log(HELP);
  process.exit(0);
}

const config = await loadFactoryConfig();

// Ctrl-C or a stopped job removes the sandboxes this run started instead of leaving them running.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    console.error(`\n${signal}: removing this run's sandboxes`);
    void killAllSandboxes().finally(() => process.exit(130));
  });
}

switch (command) {
  case 'run': {
    const issueNumber = Number(argument);
    if (!Number.isInteger(issueNumber) || issueNumber <= 0) throw new Error('Usage: pnpm factory run <issue number>');
    const trace = await runIssue({ config, github: github(), issueNumber });
    process.exitCode = trace.data.status === 'passed' ? 0 : 1;
    break;
  }
  case 'watch':
    await watch(Number(values.interval) * 1000);
    break;
  case 'traces':
    serveTraces(RUNS_DIR, Number(values.port));
    break;
  case 'template':
    buildImage();
    break;
  case 'doctor':
    await doctor();
    break;
  case 'smoke':
    await smoke();
    break;
  case 'cleanup':
    cleanup();
    break;
  default:
    console.log(HELP);
    process.exitCode = 1;
}

/** Builds the sandbox image with every harness from the config installed. */
function buildImage(): void {
  const installs = Object.values(config.harnesses)
    .map((harness) => harness.install)
    .filter(Boolean)
    .join(' && ');
  console.log(`Building ${config.sandbox.image} with ${Object.keys(config.harnesses).join(', ')}`);
  execFileSync(
    'docker',
    [
      'build',
      '-t',
      config.sandbox.image,
      '--build-arg',
      `HARNESS_INSTALL=${installs}`,
      '-f',
      'factory/template/Dockerfile',
      '.',
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );
}

function github(): GitHub {
  return new GitHub(GitHub.resolveRepo(config.repo), GitHub.resolveToken());
}

/** Polls for issues labeled for the factory that no run has claimed yet. */
async function watch(intervalMs: number): Promise<void> {
  const client = github();
  const claimed = Object.values(config.labels);
  console.log(`Watching ${client.repo} for issues labeled "${config.label}" every ${intervalMs / 1000}s`);
  for (;;) {
    const issues = await client.listIssuesWithLabel(config.label);
    const next = issues.find((issue) => !issue.labels.some((label) => claimed.includes(label.name)));
    if (next) {
      console.log(`\nPicking up #${next.number}: ${next.title}`);
      await runIssue({ config, github: client, issueNumber: next.number }).catch((error: Error) =>
        console.error(error),
      );
      continue;
    }
    await sleep(intervalMs);
  }
}

function ok(label: string): void {
  console.log(`\x1b[32m✓\x1b[0m ${label}`);
}

function bad(label: string, error: unknown): void {
  console.log(`\x1b[31m✗\x1b[0m ${label}: ${(error as Error).message ?? error}`);
  process.exitCode = 1;
}

async function check(label: string, fn: () => unknown): Promise<void> {
  try {
    const detail = await fn();
    ok(detail ? `${label}: ${detail}` : label);
  } catch (error) {
    bad(label, error);
  }
}

function docker(args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function doctor(): Promise<void> {
  const { driver, image } = config.sandbox;
  if (driver === 'docker') {
    await check('Docker', () => `server ${docker(['version', '--format', '{{.Server.Version}}'])}`);
    await check(`Image ${image}`, () => {
      try {
        docker(['image', 'inspect', image, '--format', '{{.Id}}']);
      } catch {
        throw new Error('missing; run `pnpm factory template`');
      }
      return '';
    });
  } else {
    await check('Sandbox driver local', () => 'no isolation: agents run as you, on this machine');
  }
  for (const role of ['planner', 'implementer', 'reviewer', 'merger'] as const) {
    await check(`${role}`, () => {
      const agent = loadAgentPrompt(role, promptVars(config));
      const harness = resolveHarness(config, agent);
      const [executable] = harness.command;
      if (driver === 'docker') {
        try {
          docker(['run', '--rm', '--entrypoint', 'sh', image, '-c', `command -v ${executable}`]);
        } catch {
          throw new Error(`${executable} is not in ${image}; rebuild it with \`pnpm factory template\``);
        }
      } else {
        execFileSync('sh', ['-c', `command -v ${executable}`], { stdio: 'ignore' });
      }
      let auth: string;
      try {
        auth = signIn(harness, driver);
      } catch (error) {
        throw new Error(`${agent.harness} has ${(error as Error).message}`, { cause: error });
      }
      return `${agent.harness} ${agent.model ?? '(default model)'}${agent.effort ? ` (${agent.effort})` : ''}, ${auth}`;
    });
  }
  const tool = testingTool(config);
  if (tool.name === 'browser-agent') {
    await check('browser-agent model', () => {
      const env = Object.keys(testingCredentials(tool).env);
      if (!env.includes('OPENROUTER_API_KEY') && !env.includes('BROWSER_AGENT_API_KEY'))
        throw new Error('set OPENROUTER_API_KEY or BROWSER_AGENT_API_KEY');
      return `signs in with ${env.join(', ')}`;
    });
  } else {
    await check('e2e verifier', () => {
      const verifier = verifierSettings();
      const env = Object.keys(verifierEnv(verifier));
      const files = harnessFiles({ files: verifierFiles(verifier) }).map((file) => file.to);
      if (env.length === 0 && files.length === 0) {
        if (driver === 'local' && verifier.provider.startsWith('acp-'))
          return `${verifier.provider}, nothing forwarded: it uses your own login on this machine`;
        throw new Error(`${verifier.provider} has no credentials in the environment`);
      }
      return `${verifier.provider}${verifier.model ? ` ${verifier.model}` : ''}, signs in with ${[...env, ...files].join(', ')}`;
    });
  }
  await check('GitHub repository', async () => {
    const client = github();
    const repo = await client.request<{ full_name: string; default_branch: string; permissions?: { push: boolean } }>(
      'GET',
      `https://api.github.com/repos/${client.repo}`,
    );
    if (repo.permissions && !repo.permissions.push) throw new Error('the token cannot push');
    await client.request('GET', `/branches/${config.baseBranch}`);
    return `${repo.full_name}, base branch ${config.baseBranch}`;
  });
}

/** Copies this working tree into a sandbox and runs the test suite live there, as the agents do, without GitHub. */
async function smoke(): Promise<void> {
  const workspace = await Workspace.create({
    config,
    repo: 'local/smoke',
    githubToken: '',
    metadata: { purpose: 'smoke' },
  });
  console.log(`Sandbox ${workspace.id} (${config.sandbox.driver}), app at ${workspace.appUrl}`);
  const archive = join(RUNS_DIR, '..', 'smoke.tgz');
  mkdirSync(RUNS_DIR, { recursive: true });
  try {
    execFileSync('sh', ['-c', `git ls-files -co --exclude-standard | tar czf ${archive} -T -`], {
      cwd: ROOT,
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const copy = `${workspace.repoDir}.tgz`;
    await workspace.sandbox.writeFile(copy, new Uint8Array(readFileSync(archive)));
    await workspace.execOrThrow(
      `mkdir -p ${workspace.repoDir} && tar xzf ${copy} -C ${workspace.repoDir} && rm -f ${copy}`,
      {
        cwd: '/',
      },
    );
    for (const setup of config.sandbox.setup) await workspace.execOrThrow(setup);
    const tool = testingTool(config);
    const credentials = testingCredentials(tool);
    for (const file of credentials.files) await workspace.writeFile(file.to, file.content);
    const result = await workspace.exec(tool.liveCommand, {
      timeoutMs: 20 * 60 * 1000,
      envs: { APP_URL: workspace.appUrl, APP_PORT: String(workspace.appPort), ...credentials.env },
    });
    console.log(result.stdout, result.stderr);
    process.exitCode = result.exitCode;
  } finally {
    rmSync(archive, { force: true });
    await workspace.kill();
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Removes the containers of runs that stopped without cleaning up. */
function cleanup(): void {
  const rows = docker([
    'ps',
    '-a',
    '--filter',
    `label=${CONTAINER_LABEL}`,
    '--format',
    `{{.ID}}\t{{.Label "${OWNER_LABEL}"}}`,
  ]);
  const all = rows
    .split('\n')
    .filter(Boolean)
    .map((row) => row.split('\t')[0]!);
  const ids = values.all ? all : staleContainers(rows, hostname(), isAlive);
  if (ids.length > 0) docker(['rm', '-f', ...ids]);
  const kept = all.length - ids.length;
  console.log(
    `Removed ${ids.length} container${ids.length === 1 ? '' : 's'}${kept ? `; kept ${kept} of runs still going (--all removes them too)` : ''}`,
  );
}
