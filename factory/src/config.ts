import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type FactoryConfig = {
  /** GitHub repository as `owner/name`. Defaults to GITHUB_REPOSITORY, then the `origin` remote. */
  repo?: string;
  /** Branch that factory pull requests target. */
  baseBranch: string;
  /** The label that hands an issue to the factory. */
  label: string;
  sandbox: {
    /** `docker` runs each agent in its own container; `local` uses a temporary directory on this machine, without isolation. */
    driver: 'docker' | 'local';
    /** Docker image built by `pnpm factory template`. */
    image: string;
    /** CPU and memory limits for each container (docker only). */
    cpus?: number;
    memory?: string;
    /** Where the repository is cloned: absolute, or relative to the sandbox user's home. `local` clones into its temporary directory. */
    repoDir: string;
    /** Commands that prepare a fresh clone, run in order. */
    setup: string[];
  };
  /**
   * Agent runtimes that speak the Agent Client Protocol on stdio. Each role picks one with
   * `harness:` in the frontmatter of `factory/prompts/<role>/system.md`.
   */
  harnesses: Record<string, Harness>;
  /** Deterministic quality gates. Every command must exit 0 before a PR is opened or merged. */
  checks: Record<string, string>;
  e2e: {
    /** Runs the e2e suite inside the sandbox. */
    command: string;
    /** Runs `e2e explore`; the reviewer adds `--changed-since origin/<baseBranch>`. */
    exploreCommand: string;
    /** Port the app's dev server listens on inside the sandbox. */
    appPort: number;
  };
  limits: {
    /** How often the implementer may retry after failing checks. */
    checkAttempts: number;
    /** Review rounds before the factory gives up on an issue. */
    reviewRounds: number;
    /** How long the merger waits for pending CI checks, in ms. */
    ciWaitMs: number;
    /**
     * CI check names (check-run names or status contexts) that must appear and pass before a merge.
     * Omitted or empty: merge once nothing is pending or failing, even if no check ran.
     */
    requiredChecks?: string[];
    /**
     * How often the implementer's unfinished work is pushed to its branch, in ms, until the pull
     * request opens; a run that stops also pushes it. The next run on the issue continues from it.
     * Default 5 minutes.
     */
    checkpointMs?: number;
    /** How long an agent that hit its subscription's usage limit waits for it to lift, in ms. Default 3 hours; 0 stops at once. */
    usageLimitWaitMs?: number;
    /** How often a waiting agent tries again, in ms. Default 10 minutes. */
    usageLimitRetryMs?: number;
  };
  git: {
    branchPrefix: string;
    /** Orphan branch that stores screenshots and videos linked from pull requests. */
    evidenceBranch: string;
  };
  labels: {
    inProgress: string;
    done: string;
    blocked: string;
    needsInfo: string;
  };
};

/** How to start one ACP agent and what it may receive from the host. */
export type Harness = {
  /** The command that speaks ACP on stdio, run inside the sandbox. */
  command: string[];
  /** Shell command that installs it in the Docker image (`pnpm factory template`). */
  install?: string;
  /**
   * Host environment variables the agent gets, such as its API key or subscription token.
   * `PREFIX_*` forwards every variable with that prefix. Unset names are skipped. GitHub tokens
   * are never forwarded, even when listed.
   */
  env?: string[];
  /**
   * Host files copied into the sandbox before the agent starts, such as a saved subscription
   * login. `~` is the host home in `from` and the sandbox user's home in `to`.
   */
  files?: { from: string; to: string; optional?: boolean }[];
};

export function defineFactoryConfig(config: FactoryConfig): FactoryConfig {
  return config;
}

export const ROOT = resolve(import.meta.dirname, '../..');

export async function loadFactoryConfig(): Promise<FactoryConfig> {
  const file = resolve(ROOT, 'factory.config.ts');
  if (!existsSync(file)) throw new Error(`Missing ${file}`);
  const mod = (await import(pathToFileURL(file).href)) as { default: FactoryConfig };
  return mod.default;
}

export function loadEnv(): void {
  const file = resolve(ROOT, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} in the environment or in .env`);
  return value;
}
