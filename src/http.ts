import { randomUUID } from 'node:crypto';
import http from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { AppConfig } from './config.js';
import { logger } from './logger.js';
import { buildMcpServer } from './server.js';

const MCP_PATH = '/mcp';

/** Clients rarely close their session, so one that went unused this long is dropped. */
const SESSION_IDLE_MS = 24 * 60 * 60 * 1000;

interface ActiveSession {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  openRequests: number;
  lastUsed: number;
}

export interface HttpServerHandle {
  close(): Promise<void>;
  port: number;
}

export async function startHttpServer(cfg: AppConfig, sessionIdleMs = SESSION_IDLE_MS): Promise<HttpServerHandle> {
  const sessions = new Map<string, ActiveSession>();

  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false }));

  const corsOptions: cors.CorsOptions = {
    origin: cfg.http.allowedOrigins.length > 0 ? cfg.http.allowedOrigins : false,
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Mcp-Session-Id', 'MCP-Protocol-Version', 'Last-Event-ID'],
    exposedHeaders: ['Mcp-Session-Id'],
    credentials: false,
    maxAge: 600,
  };
  app.use(cors(corsOptions));

  // Before the rate limit: in development the tunnel shares the health check's address.
  app.get('/healthz', (_req, res) => {
    res.status(200).json({ status: 'ok', sessions: sessions.size });
  });

  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: cfg.http.rateLimitPerMinute,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'rate limit exceeded' },
    }),
  );

  if (cfg.http.allowedHosts.length > 0) {
    app.use((req, res, next) => {
      const host = req.headers.host;
      if (!host || !cfg.http.allowedHosts.includes(host)) {
        logger.warn({ host, ip: req.ip }, 'rejected request: host not allowed');
        return res.status(403).json({ error: 'host not allowed' });
      }
      next();
    });
  }

  app.use(MCP_PATH, express.json({ limit: cfg.http.bodyLimit }));

  const handler = async (req: Request, res: Response): Promise<void> => {
    try {
      const sessionHeader = req.headers['mcp-session-id'];
      const sessionId = Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader;

      let active: ActiveSession | undefined;
      if (sessionId && sessions.has(sessionId)) {
        active = sessions.get(sessionId);
      } else if (req.method === 'POST' && isInitializeRequest(req.body)) {
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => {
            sessions.set(id, session);
            logger.info({ sessionId: id, count: sessions.size }, 'mcp session opened');
          },
          onsessionclosed: (id) => {
            sessions.delete(id);
            logger.info({ sessionId: id, count: sessions.size }, 'mcp session closed');
          },
        });
        const server = buildMcpServer();
        const session: ActiveSession = { transport, server, openRequests: 0, lastUsed: Date.now() };
        await server.connect(transport);
        active = session;
      } else if (sessionId) {
        // 404 tells the client to start a new session, for example after a deploy.
        res.status(404).json({
          jsonrpc: '2.0',
          error: { code: -32_001, message: 'Session not found' },
          id: null,
        });
        return;
      } else {
        res.status(400).json({
          jsonrpc: '2.0',
          error: { code: -32_000, message: 'Bad Request: missing Mcp-Session-Id' },
          id: null,
        });
        return;
      }

      if (!active) {
        res.status(500).json({ error: 'Internal Server Error' });
        return;
      }

      const session = active;
      session.openRequests++;
      res.once('close', () => {
        session.openRequests--;
        session.lastUsed = Date.now();
      });

      await session.transport.handleRequest(req, res, req.body);
    } catch (err) {
      logger.error({ err }, 'mcp http handler error');
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32_603, message: 'Internal error' },
          id: null,
        });
      }
    }
  };

  app.post(MCP_PATH, handler);
  app.get(MCP_PATH, handler);
  app.delete(MCP_PATH, handler);

  // Express's own handler logs the whole error, and a body-parser error holds the
  // request body: SQL that can contain guests' data.
  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
    const status = err.status ?? 500;
    if (err.type) logger.warn({ type: err.type, status }, 'rejected request: invalid body');
    else logger.error({ stack: err.stack, status }, 'http error');
    if (res.headersSent) return next(err);
    res.status(status).json({
      jsonrpc: '2.0',
      error: status < 500 ? { code: -32_700, message: 'Invalid request body' } : { code: -32_603, message: 'Internal error' },
      id: null,
    });
  });

  const httpServer = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(cfg.http.port, cfg.http.host, () => {
      httpServer.removeListener('error', reject);
      resolve();
    });
  });

  const sweep = setInterval(() => {
    for (const [id, session] of sessions) {
      if (session.openRequests > 0 || Date.now() - session.lastUsed < sessionIdleMs) continue;
      sessions.delete(id);
      logger.info({ sessionId: id, count: sessions.size }, 'mcp session expired');
      session.transport.close().catch((err: unknown) => logger.warn({ err }, 'error closing session transport'));
    }
  }, Math.min(sessionIdleMs, 60_000));
  sweep.unref();

  logger.info(
    {
      host: cfg.http.host,
      port: cfg.http.port,
      allowedOrigins: cfg.http.allowedOrigins,
      allowedHosts: cfg.http.allowedHosts,
    },
    'mcp Streamable HTTP transport listening (no auth)',
  );

  const isLoopback = cfg.http.host === '127.0.0.1' || cfg.http.host === 'localhost' || cfg.http.host === '::1';
  if (!isLoopback) {
    logger.warn(
      { host: cfg.http.host, port: cfg.http.port },
      'MCP HTTP endpoint is bound to a non-loopback interface WITHOUT authentication. ' +
        'Anyone able to reach this host:port can run read-only SQL via the MCP. ' +
        'The Cloudflare Access tunnel does NOT cover this hop.',
    );
  }

  return {
    port: cfg.http.port,
    async close() {
      clearInterval(sweep);
      const closed = new Promise<void>((resolve) => httpServer.close(() => resolve()));
      // An open SSE stream keeps the server from closing, so end the sessions first.
      for (const [, session] of sessions) {
        try {
          await session.transport.close();
        } catch (err) {
          logger.warn({ err }, 'error closing session transport');
        }
      }
      sessions.clear();
      httpServer.closeAllConnections();
      await closed;
    },
  };
}
