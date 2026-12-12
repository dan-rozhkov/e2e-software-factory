import type { TranscriptEntry } from './recorder.ts';

const COLORS: Record<string, string> = {
  planner: '\x1b[35m',
  implementer: '\x1b[34m',
  reviewer: '\x1b[33m',
  merger: '\x1b[32m',
};

function oneLine(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function describeToolInput(input: unknown): string {
  if (typeof input !== 'object' || input === null) return input === undefined ? '' : String(input);
  const record = input as Record<string, unknown>;
  const pick =
    record.command ??
    record.file_path ??
    record.path ??
    record.pattern ??
    record.url ??
    record.query ??
    record.description;
  if (typeof pick === 'string') return pick;
  if (Array.isArray(pick)) return pick.join(' ');
  return JSON.stringify(input);
}

/** Prints a compact live view of what an agent is doing. The full entry goes to the transcript. */
export function printEntry(agent: string, entry: TranscriptEntry): void {
  if (process.env.FACTORY_QUIET) return;
  const color = COLORS[agent] ?? '\x1b[37m';
  const prefix = `${color}[${agent}]\x1b[0m`;
  switch (entry.kind) {
    case 'session':
      console.log(
        `${prefix} \x1b[2msession ${entry.sessionId} on ${entry.agent ?? 'agent'} ${entry.model ?? ''}\x1b[0m`,
      );
      break;
    case 'message':
      if (entry.text.trim()) console.log(`${prefix} ${oneLine(entry.text)}`);
      break;
    case 'tool':
      console.log(`${prefix} \x1b[2m→ ${entry.title}\x1b[0m ${oneLine(describeToolInput(entry.input), 140)}`);
      break;
    case 'permission':
      if (entry.outcome !== 'allowed') console.log(`${prefix} \x1b[31mrefused\x1b[0m ${oneLine(entry.title)}`);
      break;
    case 'turn': {
      const status = entry.stopReason === 'end_turn' ? '\x1b[32mdone\x1b[0m' : `\x1b[31m${entry.stopReason}\x1b[0m`;
      const cost = entry.costUsd !== undefined ? `, $${entry.costUsd.toFixed(2)}` : '';
      console.log(`${prefix} ${status} in ${(entry.durationMs / 1000).toFixed(0)}s${cost}`);
      break;
    }
    case 'notice':
      console.log(`${prefix} \x1b[33m${oneLine(entry.text)}\x1b[0m`);
      break;
    default:
      break;
  }
}
