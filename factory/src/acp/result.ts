import type { ToolCallUpdate } from '@agentclientprotocol/sdk';

export const RESULT_SERVER = 'factory';
export const RESULT_TOOL = 'submit_result';

const WRAPPED_SERVER = ['server', 'serverName', 'server_name'] as const;
const WRAPPED_TOOL = ['tool', 'toolName', 'tool_name'] as const;
const WRAPPED_ARGS = ['arguments', 'args', 'input'] as const;

function pick(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) if (key in record) return record[key];
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The arguments of a `submit_result` call, as an ACP tool call shows them, or undefined when the
 * call is something else. Adapters report MCP calls differently: Claude Code names the tool in
 * `_meta.claudeCode.toolName` and gives the arguments as `rawInput`; Codex wraps them as
 * `{ server, tool, arguments }`; others put the tool name in the title.
 */
/** ACP's extension field `_meta`, which adapters fill with what the protocol has no field for. */
export function metaOf(value: unknown): Record<string, unknown> {
  // oxlint-disable-next-line no-underscore-dangle
  const meta = isRecord(value) ? value._meta : undefined;
  return isRecord(meta) ? meta : {};
}

export function submittedArguments(call: Partial<ToolCallUpdate> & { meta?: Record<string, unknown> }): unknown {
  const raw = call.rawInput;
  if (isRecord(raw)) {
    const server = pick(raw, WRAPPED_SERVER);
    const tool = pick(raw, WRAPPED_TOOL);
    if (tool === RESULT_TOOL && (server === undefined || server === RESULT_SERVER)) {
      const args = pick(raw, WRAPPED_ARGS);
      return typeof args === 'string' ? safeParse(args) : args;
    }
  }
  const meta = call.meta ?? {};
  const claude = isRecord(meta.claudeCode) ? meta.claudeCode : {};
  const toolName = typeof claude.toolName === 'string' ? claude.toolName : '';
  const title = call.title ?? '';
  const named =
    toolName === `mcp__${RESULT_SERVER}__${RESULT_TOOL}` ||
    (!toolName &&
      (title === RESULT_TOOL ||
        title.endsWith(`_${RESULT_TOOL}`) ||
        title.endsWith(`__${RESULT_TOOL}`) ||
        title.includes(`${RESULT_SERVER}/${RESULT_TOOL}`)));
  if (!named) return undefined;
  return typeof raw === 'string' ? safeParse(raw) : raw;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The last fenced ```json block of a message, parsed, or undefined. */
export function lastJsonBlock(text: string): unknown {
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)```/g)];
  const last = blocks.at(-1)?.[1];
  return last === undefined ? undefined : safeParse(last);
}
