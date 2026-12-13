import { readdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { ROOT, testingTool, type FactoryConfig, type TestingTool } from './config.ts';
import { harnessEnv, harnessFiles } from './harness.ts';
import { renderTemplate } from './prompts.ts';
import { verifierEnv, verifierFiles, verifierSettings } from './verifier.ts';

/**
 * The `testing` values prompts read: the active tool's commands and paths, and each fragment in its
 * `prompts` folder under its file name, such as `{{testing.implementer-environment}}`. A fragment
 * can use the other `{{testing.*}}` values.
 */
export function testingVars(
  config: Pick<FactoryConfig, 'testing'>,
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const tool = testingTool(config, env);
  const values: Record<string, string> = {
    name: tool.name,
    label: tool.label,
    tests: `${tool.label} tests`,
    aTest: `${/^[aeiou]/i.test(tool.label) ? 'an' : 'a'} ${tool.label} test`,
    command: tool.command,
    liveCommand: tool.liveCommand,
    exploreCommand: tool.exploreCommand,
    testFiles: tool.testFiles,
    mcp: tool.mcp.name,
    skill: tool.skill,
    cacheDir: tool.cacheDir,
  };
  const dir = resolve(ROOT, tool.prompts);
  const fragments: Record<string, string> = {};
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.md'))) {
    const path = resolve(dir, file);
    fragments[basename(file, '.md')] = renderTemplate(readFileSync(path, 'utf8').trim(), { testing: values }, path);
  }
  return { ...values, ...fragments };
}

/** Everything a prompt template can use besides its task's own values. */
export function promptVars(
  config: Pick<FactoryConfig, 'testing'>,
  env: Record<string, string | undefined> = process.env,
): { testing: Record<string, string> } {
  return { testing: testingVars(config, env) };
}

/**
 * The host variables and files the roles that run tests get: the tool's `env`, plus the e2e
 * verifier's credentials when the tool runs on it. A tool without `verifier` never reads its settings.
 */
export function testingCredentials(
  tool: Pick<TestingTool, 'env' | 'verifier'>,
  source: Record<string, string | undefined> = process.env,
): { env: Record<string, string>; files: { to: string; content: Uint8Array }[] } {
  const env = harnessEnv({ env: tool.env }, source);
  if (!tool.verifier) return { env, files: [] };
  const verifier = verifierSettings();
  return {
    env: { ...env, ...verifierEnv(verifier, source) },
    files: harnessFiles({ files: verifierFiles(verifier) }),
  };
}
