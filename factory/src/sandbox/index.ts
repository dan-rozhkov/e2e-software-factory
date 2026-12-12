import type { FactoryConfig } from '../config.ts';
import { DockerSandbox } from './docker.ts';
import { LocalSandbox } from './local.ts';
import type { Sandbox } from './types.ts';

export type { ExecOptions, ExecResult, Sandbox, SandboxProcess } from './types.ts';

/** Starts a sandbox with the driver `config.sandbox.driver` names. */
export async function createSandbox(config: FactoryConfig, labels: Record<string, string>): Promise<Sandbox> {
  switch (config.sandbox.driver) {
    case 'docker':
      return DockerSandbox.create(config, labels);
    case 'local':
      return LocalSandbox.create();
    default:
      throw new Error(`Unknown sandbox driver ${String(config.sandbox.driver)}; use docker or local`);
  }
}

/** Where the repository is cloned in a sandbox: `repoDir` from the config, relative to the sandbox's home or root. */
export function repoDirOf(sandbox: Sandbox, config: FactoryConfig): string {
  if (sandbox instanceof LocalSandbox) return `${sandbox.root}/repo`;
  return config.sandbox.repoDir.startsWith('/') ? config.sandbox.repoDir : `${sandbox.home}/${config.sandbox.repoDir}`;
}
