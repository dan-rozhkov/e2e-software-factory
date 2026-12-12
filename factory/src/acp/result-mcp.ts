/**
 * A stdio MCP server with one tool, `submit_result`, whose input schema is the stage's result
 * schema. The agent ends its turn by calling it. The server only checks the arguments and says
 * what is wrong; the factory takes the result from the agent's tool call as the ACP stream shows
 * it, never from anything this process or the sandbox writes.
 *
 * Usage: node result-mcp.ts <base64 JSON schema>
 */
import { createInterface } from 'node:readline';
import { validate, type JsonSchema } from './schema-check.ts';

const schema = JSON.parse(Buffer.from(process.argv[2] ?? '', 'base64').toString('utf8') || '{}') as JsonSchema;

const tool = {
  name: 'submit_result',
  description:
    'Submit your final result. Call this exactly once, as the last thing you do, with the whole result. If it reports problems, fix them and call it again.',
  inputSchema: schema,
};

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function answer(method: string, params: Record<string, unknown> | undefined): unknown {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'factory', version: '1.0.0' },
      };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: [tool] };
    case 'tools/call': {
      if (params?.name !== tool.name) {
        return { content: [{ type: 'text', text: `Unknown tool ${String(params?.name)}` }], isError: true };
      }
      const errors = validate(schema, params.arguments ?? {});
      return errors.length === 0
        ? { content: [{ type: 'text', text: 'Accepted. Your turn is done; stop here.' }] }
        : { content: [{ type: 'text', text: `Not accepted:\n${errors.join('\n')}` }], isError: true };
    }
    default:
      return undefined;
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let message: { id?: number | string; method?: string; params?: Record<string, unknown> };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  if (message.id === undefined || !message.method) return;
  const result = answer(message.method, message.params);
  if (result === undefined)
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
  else send({ jsonrpc: '2.0', id: message.id, result });
});
