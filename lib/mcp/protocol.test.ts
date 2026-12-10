import { describe, expect, it, vi } from 'vitest';
import { handleMcpBody, LATEST_PROTOCOL_VERSION, validateArguments, type McpTool } from './protocol';

const server = { name: 'test', version: '1.0.0', instructions: 'Use the tools.' };

const echo: McpTool<{ who: string }> = {
  name: 'echo',
  title: 'Echo',
  description: 'Says the text back.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', minLength: 1 }, times: { type: 'integer', minimum: 1, maximum: 3 } },
    required: ['text'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
  run: async (args, context) =>
    args.text === 'fail'
      ? { ok: false, error: 'No such thing.' }
      : { ok: true, data: { said: String(args.text).repeat(Number(args.times ?? 1)), to: context.who } }
};

const call = (body: unknown) => handleMcpBody(body, server, [echo], { who: 'teacher' });
const request = (method: string, params?: unknown, id: number | string = 1) => ({ jsonrpc: '2.0', id, method, params });

describe('handleMcpBody', () => {
  it('initializes with the version the client asked for when it is supported', async () => {
    const reply = await call(request('initialize', { protocolVersion: '2025-06-18', capabilities: {} }));
    expect(reply).toEqual({
      status: 200,
      body: {
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'test', version: '1.0.0' },
          instructions: 'Use the tools.'
        }
      }
    });
  });

  it('answers an unknown protocol version with its own latest', async () => {
    const reply = await call(request('initialize', { protocolVersion: '1999-01-01' }));
    expect(reply.status === 200 && !Array.isArray(reply.body) && 'result' in reply.body && reply.body.result).toMatchObject({
      protocolVersion: LATEST_PROTOCOL_VERSION
    });
  });

  it('accepts a notification with 202 and no body', async () => {
    expect(await call({ jsonrpc: '2.0', method: 'notifications/initialized' })).toEqual({ status: 202 });
  });

  it('lists the tools without their implementation', async () => {
    const reply = await call(request('tools/list'));
    expect(reply).toEqual({
      status: 200,
      body: {
        jsonrpc: '2.0',
        id: 1,
        result: {
          tools: [
            {
              name: 'echo',
              title: 'Echo',
              description: 'Says the text back.',
              inputSchema: echo.inputSchema,
              annotations: { readOnlyHint: true, openWorldHint: false }
            }
          ]
        }
      }
    });
  });

  it('runs a tool with the context, returning text and structured content', async () => {
    const reply = await call(request('tools/call', { name: 'echo', arguments: { text: 'hi', times: 2 } }));
    expect(reply).toEqual({
      status: 200,
      body: {
        jsonrpc: '2.0',
        id: 1,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ said: 'hihi', to: 'teacher' }, null, 2) }],
          structuredContent: { said: 'hihi', to: 'teacher' }
        }
      }
    });
  });

  it("reports a tool's own refusal as a tool error the model can read", async () => {
    const reply = await call(request('tools/call', { name: 'echo', arguments: { text: 'fail' } }));
    expect(reply).toMatchObject({
      body: { result: { content: [{ type: 'text', text: 'No such thing.' }], isError: true } }
    });
  });

  it('reports bad arguments as a tool error naming each problem, without running the tool', async () => {
    const run = vi.spyOn(echo, 'run');
    const reply = await call(request('tools/call', { name: 'echo', arguments: { times: 9, extra: true } }));
    expect(reply).toMatchObject({ body: { result: { isError: true } } });
    const text = JSON.stringify(reply);
    expect(text).toContain('arguments.text is required');
    expect(text).toContain('arguments.times must be at most 3');
    expect(text).toContain('arguments.extra is not a known field');
    expect(run).not.toHaveBeenCalled();
    run.mockRestore();
  });

  it('hides an exception behind a generic tool error', async () => {
    const boom: McpTool<{ who: string }> = { ...echo, name: 'boom', run: async () => Promise.reject(new Error('db password')) };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reply = await handleMcpBody(request('tools/call', { name: 'boom', arguments: { text: 'x' } }), server, [boom], {
      who: 'teacher'
    });
    expect(JSON.stringify(reply)).not.toContain('db password');
    expect(reply).toMatchObject({ body: { result: { isError: true } } });
    quiet.mockRestore();
  });

  it('answers protocol mistakes with JSON-RPC errors', async () => {
    expect(await call(undefined)).toMatchObject({ body: { error: { code: -32700 } } });
    expect(await call({ hello: 'world' })).toMatchObject({ body: { error: { code: -32600 } } });
    expect(await call(request('resources/list'))).toMatchObject({ body: { id: 1, error: { code: -32601 } } });
    expect(await call(request('tools/call', { name: 'nope' }))).toMatchObject({ body: { error: { code: -32602 } } });
    expect(await call([])).toMatchObject({ body: { error: { code: -32600 } } });
  });

  it('answers a batch in order, leaving notifications out', async () => {
    const reply = await call([request('ping', undefined, 'a'), { jsonrpc: '2.0', method: 'notifications/x' }, request('ping', undefined, 'b')]);
    expect(reply).toEqual({
      status: 200,
      body: [
        { jsonrpc: '2.0', id: 'a', result: {} },
        { jsonrpc: '2.0', id: 'b', result: {} }
      ]
    });
  });
});

describe('validateArguments', () => {
  it('checks nested arrays, enums and free-form maps', () => {
    const schema = {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, maxItems: 2 },
        routes: { type: 'object', additionalProperties: { type: 'string', enum: ['support', 'extension'] } }
      }
    } as const;
    expect(validateArguments({ ids: ['a'], routes: { Оля: 'support' } }, schema)).toEqual([]);
    expect(validateArguments({ ids: ['a', 1, 'c'], routes: { Оля: 'fast' } }, schema)).toEqual([
      'arguments.ids must have at most 2 items',
      'arguments.routes.Оля must be one of support, extension'
    ]);
    expect(validateArguments({ ids: ['a', 1] }, schema)).toEqual(['arguments.ids[1] must be a string, got integer']);
  });
});
