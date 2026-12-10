/**
 * A Model Context Protocol server, tools only, over stateless Streamable HTTP
 * (app/api/mcp/route.ts): every POST carries one JSON-RPC message (or a batch)
 * and is answered with plain JSON — no SSE stream, no session id, nothing kept
 * between requests, which is what a serverless route handler can offer.
 *
 * Pure: no database, no request object. The route handler authenticates the
 * caller, then hands the parsed body, the tools and their context here.
 * Written by hand rather than on the SDK because tools/list, tools/call,
 * initialize and ping are the whole surface, and owning those ~200 lines is
 * cheaper than a dependency whose transports assume a long-lived process.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

/** The subset of JSON Schema the tools use — and that `validateArguments` checks. */
export type JsonSchema =
  | { type: 'string'; description?: string; enum?: readonly string[]; minLength?: number; maxLength?: number }
  | { type: 'integer' | 'number'; description?: string; minimum?: number; maximum?: number }
  | { type: 'boolean'; description?: string }
  | { type: 'array'; description?: string; items: JsonSchema; maxItems?: number; minItems?: number }
  | {
      type: 'object';
      description?: string;
      properties?: Record<string, JsonSchema>;
      required?: readonly string[];
      additionalProperties?: boolean | JsonSchema;
    };

export type ObjectSchema = Extract<JsonSchema, { type: 'object' }>;

/** What a tool's work came to: data for the model, or an error it can act on (a wrong id, a missing deadline). */
export type ToolOutcome = { ok: true; data: unknown } | { ok: false; error: string };

export interface McpTool<Context> {
  name: string;
  title: string;
  description: string;
  inputSchema: ObjectSchema;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: false };
  run(args: Record<string, unknown>, context: Context): Promise<ToolOutcome>;
}

export interface McpServerInfo {
  name: string;
  version: string;
  /** Shown to the model once, at initialize: how the tools fit together. */
  instructions: string;
}

type JsonRpcId = string | number;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId | null;
  method: string;
  params?: unknown;
}

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId | null; result: unknown }
  | { jsonrpc: '2.0'; id: JsonRpcId | null; error: { code: number; message: string } };

/** The HTTP answer: 200 with a body, or 202 with none when every message was a notification. */
export type McpHttpReply = { status: 200; body: JsonRpcResponse | JsonRpcResponse[] } | { status: 202 };

export const JSON_RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603
} as const;

function isRequest(value: unknown): value is JsonRpcRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  return (
    message.jsonrpc === '2.0' &&
    typeof message.method === 'string' &&
    (message.id === undefined || message.id === null || typeof message.id === 'string' || typeof message.id === 'number')
  );
}

const fail = (id: JsonRpcId | null, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: '2.0',
  id,
  error: { code, message }
});

const succeed = (id: JsonRpcId | null, result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });

function typeName(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/**
 * Problems with `value` against `schema`, each naming where it is — the model
 * reads these and retries, so they say what is wrong, not just that something is.
 */
export function validateArguments(value: unknown, schema: JsonSchema, at = 'arguments'): string[] {
  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') return [`${at} must be a string, got ${typeName(value)}`];
      if (schema.enum && !schema.enum.includes(value)) return [`${at} must be one of ${schema.enum.join(', ')}`];
      if (schema.minLength !== undefined && value.length < schema.minLength) return [`${at} must not be empty`];
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        return [`${at} must be at most ${schema.maxLength} characters`];
      }
      return [];
    }
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return [`${at} must be a number, got ${typeName(value)}`];
      if (schema.type === 'integer' && !Number.isInteger(value)) return [`${at} must be a whole number`];
      if (schema.minimum !== undefined && value < schema.minimum) return [`${at} must be at least ${schema.minimum}`];
      if (schema.maximum !== undefined && value > schema.maximum) return [`${at} must be at most ${schema.maximum}`];
      return [];
    }
    case 'boolean':
      return typeof value === 'boolean' ? [] : [`${at} must be true or false, got ${typeName(value)}`];
    case 'array': {
      if (!Array.isArray(value)) return [`${at} must be an array, got ${typeName(value)}`];
      if (schema.minItems !== undefined && value.length < schema.minItems) {
        return [`${at} must have at least ${schema.minItems} item(s)`];
      }
      if (schema.maxItems !== undefined && value.length > schema.maxItems) {
        return [`${at} must have at most ${schema.maxItems} items`];
      }
      return value.flatMap((item, index) => validateArguments(item, schema.items, `${at}[${index}]`));
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return [`${at} must be an object, got ${typeName(value)}`];
      }
      const record = value as Record<string, unknown>;
      const problems: string[] = [];
      for (const key of schema.required ?? []) {
        if (record[key] === undefined) problems.push(`${at}.${key} is required`);
      }
      for (const [key, item] of Object.entries(record)) {
        if (item === undefined) continue;
        const property = schema.properties?.[key];
        if (property) {
          problems.push(...validateArguments(item, property, `${at}.${key}`));
        } else if (typeof schema.additionalProperties === 'object') {
          problems.push(...validateArguments(item, schema.additionalProperties, `${at}.${key}`));
        } else if (schema.additionalProperties === false) {
          problems.push(`${at}.${key} is not a known field`);
        }
      }
      return problems;
    }
  }
}

function toolResult(outcome: ToolOutcome) {
  if (!outcome.ok) return { content: [{ type: 'text', text: outcome.error }], isError: true };
  const structured =
    typeof outcome.data === 'object' && outcome.data !== null && !Array.isArray(outcome.data) ? outcome.data : undefined;
  return {
    content: [{ type: 'text', text: JSON.stringify(outcome.data, null, 2) }],
    ...(structured ? { structuredContent: structured } : {})
  };
}

async function callTool<Context>(
  id: JsonRpcId | null,
  params: unknown,
  tools: readonly McpTool<Context>[],
  context: Context
): Promise<JsonRpcResponse> {
  if (typeof params !== 'object' || params === null) return fail(id, JSON_RPC_ERRORS.invalidParams, 'params required');
  const { name, arguments: rawArgs } = params as { name?: unknown; arguments?: unknown };
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) return fail(id, JSON_RPC_ERRORS.invalidParams, `Unknown tool: ${String(name)}`);
  const args = rawArgs === undefined ? {} : rawArgs;
  // Bad arguments are a tool error, not a protocol error: the model sees them and corrects itself.
  const problems = validateArguments(args, tool.inputSchema);
  if (problems.length > 0) {
    return succeed(id, toolResult({ ok: false, error: `Invalid arguments: ${problems.join('; ')}` }));
  }
  try {
    return succeed(id, toolResult(await tool.run(args as Record<string, unknown>, context)));
  } catch (error) {
    // A database failure or a bug: logged where it happened (the route), never its details to the caller.
    console.error(`mcp tool ${tool.name} failed`, error);
    return succeed(id, toolResult({ ok: false, error: 'Internal error while running the tool. Try again later.' }));
  }
}

async function handleOne<Context>(
  message: unknown,
  server: McpServerInfo,
  tools: readonly McpTool<Context>[],
  context: Context
): Promise<JsonRpcResponse | null> {
  if (!isRequest(message)) return fail(null, JSON_RPC_ERRORS.invalidRequest, 'Invalid JSON-RPC message');
  // A notification (no id) is never answered — notifications/initialized is the usual one.
  if (message.id === undefined || message.id === null) return null;
  const id = message.id;

  switch (message.method) {
    case 'initialize': {
      const requested = (message.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const protocolVersion =
        typeof requested === 'string' && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : LATEST_PROTOCOL_VERSION;
      return succeed(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: server.name, version: server.version },
        instructions: server.instructions
      });
    }
    case 'ping':
      return succeed(id, {});
    case 'tools/list':
      return succeed(id, {
        tools: tools.map(({ name, title, description, inputSchema, annotations }) => ({
          name,
          title,
          description,
          inputSchema,
          annotations
        }))
      });
    case 'tools/call':
      return callTool(id, message.params, tools, context);
    default:
      return fail(id, JSON_RPC_ERRORS.methodNotFound, `Method not found: ${message.method}`);
  }
}

/** One POST body, already parsed from JSON (or `undefined` when it was not JSON). */
export async function handleMcpBody<Context>(
  body: unknown,
  server: McpServerInfo,
  tools: readonly McpTool<Context>[],
  context: Context
): Promise<McpHttpReply> {
  if (body === undefined) return { status: 200, body: fail(null, JSON_RPC_ERRORS.parse, 'Parse error') };
  if (Array.isArray(body)) {
    if (body.length === 0) return { status: 200, body: fail(null, JSON_RPC_ERRORS.invalidRequest, 'Empty batch') };
    const replies: JsonRpcResponse[] = [];
    for (const message of body) {
      const reply = await handleOne(message, server, tools, context);
      if (reply) replies.push(reply);
    }
    return replies.length > 0 ? { status: 200, body: replies } : { status: 202 };
  }
  const reply = await handleOne(body, server, tools, context);
  return reply ? { status: 200, body: reply } : { status: 202 };
}
