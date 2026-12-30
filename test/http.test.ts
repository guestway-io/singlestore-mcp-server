import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { startHttpServer, type HttpServerHandle } from '../src/http.js';
import { logger } from '../src/logger.js';
import type { AppConfig } from '../src/config.js';

const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe('http server', () => {
  const logged: string[] = [];
  let handle: HttpServerHandle | undefined;
  let base = '';

  async function start(options: { rateLimit?: number; idleMs?: number } = {}): Promise<void> {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const http = {
      enabled: true, host: '127.0.0.1', port, allowedOrigins: [], allowedHosts: [],
      rateLimitPerMinute: options.rateLimit ?? 1000, bodyLimit: '256kb',
    };
    handle = await startHttpServer({ http } as unknown as AppConfig, options.idleMs);
  }

  async function stop(): Promise<void> {
    await handle?.close();
    handle = undefined;
  }

  const post = (body: string, session?: string) =>
    fetch(`${base}/mcp`, { method: 'POST', body, headers: { ...HEADERS, ...(session ? { 'mcp-session-id': session } : {}) } });

  async function openSession(): Promise<string> {
    const response = await post(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    }));
    await response.text();
    return response.headers.get('mcp-session-id') ?? '';
  }

  const openStream = (session: string) =>
    fetch(`${base}/mcp`, { headers: { accept: 'text/event-stream', 'mcp-session-id': session } });

  const sessionCount = async () => ((await (await fetch(`${base}/healthz`)).json()) as { sessions: number }).sessions;

  before(() => {
    for (const level of ['info', 'warn', 'error'] as const) {
      mock.method(logger, level, (...args: unknown[]) => { logged.push(JSON.stringify(args)); });
    }
    mock.method(console, 'error', (...args: unknown[]) => { logged.push(args.map(String).join(' ')); });
  });

  after(async () => {
    await stop();
    mock.restoreAll();
  });

  it('answers an invalid body without logging it', async () => {
    await start();
    logged.length = 0;
    const response = await post(`{"query":"SELECT 'secret-guest'"} x`);
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { error: { code: number } }).error.code, -32_700);
    assert.match(logged.join(), /entity\.parse\.failed/);
    assert.doesNotMatch(logged.join(), /secret-guest/);
    await stop();
  });

  it('tells an unknown session (404) from a missing one (400)', async () => {
    await start();
    const list = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal((await post(list, 'unknown')).status, 404);
    assert.equal((await post(list)).status, 400);
    assert.equal((await post(list, await openSession())).status, 200);
    await stop();
  });

  it('keeps the health check out of the rate limit', async () => {
    await start({ rateLimit: 1 });
    await openSession();
    assert.equal((await post('{}')).status, 429);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    await stop();
  });

  it('drops an unused session, but not one with an open stream', async () => {
    await start({ idleMs: 100 });
    const streaming = await openStream(await openSession());
    await openSession();
    assert.equal(await sessionCount(), 2);
    await sleep(350);
    assert.equal(await sessionCount(), 1);
    await streaming.body?.cancel();
    await sleep(350);
    assert.equal(await sessionCount(), 0);
    await stop();
  });

  it('stops while a client has a stream open', { timeout: 5000 }, async () => {
    await start();
    const stream = await openStream(await openSession());
    await stop();
    await stream.text().catch(() => {});
  });
});
