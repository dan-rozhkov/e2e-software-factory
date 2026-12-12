import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT } from '../config.ts';
import { printEntry } from './console.ts';
import type { Telemetry } from './otel.ts';
import { renderRunHtml } from './viewer.ts';

export const RUNS_DIR = resolve(ROOT, '.factory/runs');

export type Status = 'running' | 'passed' | 'failed' | 'skipped';

/** One line of an agent's transcript, condensed from the ACP session updates. */
export type TranscriptEntry =
  | { kind: 'session'; sessionId: string; agent?: string; model?: string; effort?: string; mode?: string }
  | { kind: 'prompt'; text: string }
  | { kind: 'message'; text: string }
  | { kind: 'thought'; text: string }
  | {
      kind: 'tool';
      title: string;
      toolKind?: string;
      status: string;
      input?: unknown;
      output?: unknown;
    }
  | { kind: 'permission'; title: string; outcome: string }
  | { kind: 'turn'; stopReason: string; durationMs: number; costUsd?: number }
  | { kind: 'result'; output: unknown }
  | { kind: 'notice'; text: string };

export type StageData = {
  id: string;
  name: string;
  agent?: string;
  model?: string;
  effort?: string;
  sandboxId?: string;
  sessionId?: string;
  startedAt: string;
  endedAt?: string;
  status: Status;
  costUsd?: number;
  numTurns?: number;
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** File with this stage's transcript entries, one JSON object per line. */
  transcript?: string;
  summary?: string;
  output?: unknown;
  error?: string;
  /** Files copied out of the sandbox for this stage, relative to the run directory. */
  artifacts?: string[];
};

export type RunEvent = { at: string; message: string; url?: string };

export type RunData = {
  id: string;
  repo: string;
  issue: { number: number; title: string; url: string };
  startedAt: string;
  endedAt?: string;
  status: Status;
  pullRequest?: { number: number; url: string };
  costUsd: number;
  stages: StageData[];
  events: RunEvent[];
  otel?: { traceId: string };
};

/** Records one factory run on disk: run.json, a transcript per agent, artifacts, and index.html. */
export class RunTrace {
  readonly dir: string;
  readonly data: RunData;
  readonly telemetry: Telemetry;
  private seq = 0;

  constructor(data: Omit<RunData, 'stages' | 'events' | 'costUsd' | 'status' | 'startedAt'>, telemetry: Telemetry) {
    this.dir = join(RUNS_DIR, data.id);
    mkdirSync(this.dir, { recursive: true });
    this.telemetry = telemetry;
    this.data = { ...data, startedAt: new Date().toISOString(), status: 'running', costUsd: 0, stages: [], events: [] };
    const traceId = telemetry.traceId;
    if (traceId) this.data.otel = { traceId };
    this.save();
  }

  event(message: string, url?: string): void {
    this.data.events.push({ at: new Date().toISOString(), message, url });
    console.log(`\x1b[36m●\x1b[0m ${message}${url ? ` \x1b[2m${url}\x1b[0m` : ''}`);
    this.save();
  }

  stage(name: string, info: Partial<StageData> = {}): StageTrace {
    const id = `${String(++this.seq).padStart(2, '0')}-${name}`;
    const data: StageData = { id, name, startedAt: new Date().toISOString(), status: 'running', ...info };
    this.data.stages.push(data);
    this.save();
    return new StageTrace(this, data);
  }

  finish(status: Status): void {
    this.data.status = status;
    this.data.endedAt = new Date().toISOString();
    this.save();
  }

  save(): void {
    this.data.costUsd = this.data.stages.reduce((sum, stage) => sum + (stage.costUsd ?? 0), 0);
    writeFileSync(join(this.dir, 'run.json'), JSON.stringify(this.data, null, 2));
    writeFileSync(join(this.dir, 'index.html'), renderRunHtml(this.dir, this.data));
  }
}

export class StageTrace {
  readonly run: RunTrace;
  readonly data: StageData;
  readonly span: ReturnType<Telemetry['startStage']>;

  constructor(run: RunTrace, data: StageData) {
    this.run = run;
    this.data = data;
    this.span = run.telemetry.startStage(data);
  }

  get artifactsDir(): string {
    return join(this.run.dir, 'artifacts', this.data.id);
  }

  update(info: Partial<StageData>): void {
    Object.assign(this.data, info);
    this.run.save();
  }

  private readonly secrets: string[] = [];

  /** Values never written to the transcript or printed: each shows as `***`. */
  hide(values: string[]): void {
    for (const value of values) if (value.length >= 8 && !this.secrets.includes(value)) this.secrets.push(value);
  }

  private redact(text: string): string {
    let result = text;
    for (const secret of this.secrets) result = result.replaceAll(secret, '***');
    return result;
  }

  /** Appends one transcript entry and prints a one-line summary. */
  record(raw: TranscriptEntry): void {
    const entry = this.secrets.length ? (JSON.parse(this.redact(JSON.stringify(raw))) as TranscriptEntry) : raw;
    if (!this.data.transcript) this.data.transcript = `${this.data.id}.jsonl`;
    appendFileSync(
      join(this.run.dir, this.data.transcript),
      `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
    );
    printEntry(this.data.agent ?? this.data.name, entry);
    if (entry.kind === 'session')
      this.update({ sessionId: entry.sessionId, ...(entry.model ? { model: entry.model } : {}) });
    if (entry.kind === 'turn') {
      this.update({
        numTurns: (this.data.numTurns ?? 0) + 1,
        ...(entry.costUsd !== undefined ? { costUsd: (this.data.costUsd ?? 0) + entry.costUsd } : {}),
      });
    }
  }

  log(text: string): void {
    if (!this.data.transcript) this.data.transcript = `${this.data.id}.jsonl`;
    appendFileSync(
      join(this.run.dir, this.data.transcript),
      `${JSON.stringify({ at: new Date().toISOString(), log: this.redact(text) })}\n`,
    );
  }

  addArtifacts(paths: string[]): void {
    this.update({ artifacts: [...(this.data.artifacts ?? []), ...paths] });
  }

  end(status: Status, info: Partial<StageData> = {}): void {
    this.update({ ...info, status, endedAt: new Date().toISOString() });
    this.run.telemetry.endStage(this.span, this.data);
  }
}
