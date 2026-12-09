/**
 * MCP over Streamable HTTP on 127.0.0.1 with bearer-token auth.
 * Adapted from ForgePilot Round 1 (src/mcp/server.ts): one fresh McpServer +
 * transport per request, sockets tracked so close() is prompt. Added: tool
 * handlers receive the request headers, so a run can be identified by a
 * per-run token.
 */
import * as http from 'node:http';
import type { Socket } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { ZodRawShape } from 'zod';

export interface ToolContext {
  headers: http.IncomingHttpHeaders;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema?: ZodRawShape;
  annotations?: ToolAnnotations;
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<CallToolResult>;
}

export interface McpEndpointDef {
  /** Served at /<name>/mcp. */
  name: string;
  tools: McpToolDef[];
}

export interface RunningMcpServer {
  port: number;
  urlFor: (endpoint: string) => string;
  close: () => Promise<void>;
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try { resolve(raw ? JSON.parse(raw) : undefined); } catch (err) { reject(err instanceof Error ? err : new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

export async function startMcpServer(opts: { port: number; token: string; endpoints: McpEndpointDef[] }): Promise<RunningMcpServer> {
  const endpoints = new Map(opts.endpoints.map((e) => [`/${e.name}/mcp`, e]));

  async function handle(endpoint: McpEndpointDef, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const server = new McpServer({ name: endpoint.name, version: '0.1.0' });
    const ctx: ToolContext = { headers: req.headers };
    for (const tool of endpoint.tools) {
      server.registerTool(tool.name, { description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations },
        async (args: Record<string, unknown>) => tool.handler(args ?? {}, ctx));
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    const body = req.method === 'POST' ? await readBody(req) : undefined;
    await transport.handleRequest(req, res, body);
  }

  const httpServer = http.createServer((req, res) => {
    void (async () => {
      try {
        const endpoint = req.url ? endpoints.get(req.url.split('?')[0] ?? '') : undefined;
        if (!endpoint || (req.method !== 'POST' && req.method !== 'GET')) { res.writeHead(404).end('not found'); return; }
        if (req.headers.authorization !== `Bearer ${opts.token}`) { res.writeHead(401).end('unauthorized'); return; }
        await handle(endpoint, req, res);
      } catch {
        if (!res.headersSent) res.writeHead(400).end('bad request');
      }
    })();
  });
  const sockets = new Set<Socket>();
  httpServer.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((resolve) => httpServer.listen(opts.port, '127.0.0.1', resolve));
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;
  return {
    port,
    urlFor: (name) => `http://127.0.0.1:${port}/${name}/mcp`,
    close: () => new Promise<void>((resolve, reject) => {
      sockets.forEach((s) => s.destroy());
      httpServer.close((err) => (err ? reject(err) : resolve()));
    }),
  };
}

export const text = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
});
export const fail = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true });
