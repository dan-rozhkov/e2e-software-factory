import { sleep, type GitHub } from './github.ts';

export type MergeState = { pushedSha?: string; mergedSha?: string };

/**
 * The merge gate the factory runs when the merger answers `merge`. Polls the pull request until the head is still the
 * approved commit, it is mergeable, no check failed, none is pending, and every required check name
 * has passed; then merges the approved commit once. Refuses on a failure, a changed head, or when
 * `ciWaitMs` runs out, naming what it waited for.
 */
export async function mergeWhenReady(options: {
  github: Pick<GitHub, 'getPullRequest' | 'checks' | 'mergePullRequest'>;
  pullNumber: number;
  approvedSha: string;
  title: string;
  reason: string;
  /** Omitted or empty: no check name is required. */
  requiredChecks?: string[];
  ciWaitMs: number;
  state: MergeState;
  /** Injectable for tests; defaults to the real clock and a 20-second poll. */
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}): Promise<string> {
  const { github, pullNumber, approvedSha, state } = options;
  const requiredChecks = options.requiredChecks ?? [];
  const now = options.now ?? Date.now;
  const wait = options.wait ?? sleep;
  const deadline = now() + options.ciWaitMs;
  for (;;) {
    const pull = await github.getPullRequest(pullNumber);
    if (pull.merged) return 'Already merged.';
    if (pull.head.sha !== approvedSha) {
      return `Refused: head ${pull.head.sha} is not the approved commit ${approvedSha}.`;
    }
    if (pull.mergeable === false) return `Refused: GitHub reports the pull request as ${pull.mergeable_state}.`;
    const checks = await github.checks(pull.head.sha);
    if (checks.failed.length > 0) return `Refused: failing checks: ${checks.failed.join(', ')}.`;
    const missing = requiredChecks.filter((name) => !checks.passed.includes(name) && !checks.pending.includes(name));
    if (checks.pending.length > 0 || missing.length > 0) {
      if (now() > deadline) {
        const waiting = [
          checks.pending.length > 0 ? `checks still pending: ${checks.pending.join(', ')}` : '',
          missing.length > 0 ? `required checks never reported: ${missing.join(', ')}` : '',
        ];
        return `Refused: ${waiting.filter(Boolean).join('; ')}.`;
      }
      await wait(20_000);
      continue;
    }
    const merged = await github.mergePullRequest(pullNumber, approvedSha, `${options.title} (#${pullNumber})`);
    state.mergedSha = merged.sha;
    return `Merged as ${merged.sha}. Reason: ${options.reason}`;
  }
}
