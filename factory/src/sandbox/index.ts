import type { FactoryConfig } from '../config.ts';
import { DockerSandbox } from './docker.ts';
import { LocalSandbox } from './local.ts';
import type { Sandbox } from './types.ts';

export type { ExecOptions, ExecResult, Sandbox, SandboxProcess } from './types.ts';

/** Sandboxes this process started and has not removed yet. */
const live = new Set<Sandbox>();

/** Starts a sandbox with the driver `config.sandbox.driver` names. */
export async function createSandbox(config: FactoryConfig, labels: Record<string, string>): Promise<Sandbox> {
  let sandbox: Sandbox;
  switch (config.sandbox.driver) {
    case 'docker':
      sandbox = await DockerSandbox.create(config, labels);
      break;
    case 'local':
      sandbox = await LocalSandbox.create();
      break;
    default:
      throw new Error(`Unknown sandbox driver ${String(config.sandbox.driver)}; use docker or local`);
  }
  live.add(sandbox);
  const kill = sandbox.kill.bind(sandbox);
  sandbox.kill = async () => {
    live.delete(sandbox);
    await kill();
  };
  return sandbox;
}

/** Removes every sandbox this process still holds: for Ctrl-C and other signals. */
export async function killAllSandboxes(): Promise<void> {
  await Promise.all([...live].map((sandbox) => sandbox.kill().catch(() => undefined)));
}

/** Where the repository is cloned in a sandbox: `repoDir` from the config, relative to the sandbox's home or root. */
export function repoDirOf(sandbox: Sandbox, config: FactoryConfig): string {
  if (sandbox.workdir) return `${sandbox.workdir}/repo`;
  return config.sandbox.repoDir.startsWith('/') ? config.sandbox.repoDir : `${sandbox.home}/${config.sandbox.repoDir}`;
}
