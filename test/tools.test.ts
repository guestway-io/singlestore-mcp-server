import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { closePool, createPool } from '../src/db.js';
import { logger } from '../src/logger.js';
import { buildMcpServer } from '../src/server.js';

describe('query tools', () => {
  const client = new Client({ name: 'test', version: '1' });
  const statements: string[] = [];
  const profile = { query_info: { total_runtime_ms: '14', compile_time_stats: { total: '4' } } };

  before(async () => {
    mock.method(logger, 'warn', () => {});
    mock.method(logger, 'info', () => {});
    const pool = createPool({
      host: '127.0.0.1', port: 1, user: '', password: '', database: '',
      connectionLimit: 1, connectTimeoutMs: 1, tls: { enabled: false, rejectUnauthorized: true },
    });
    const query = async (sql: string) => {
      statements.push(sql);
      if (sql === 'SHOW PROFILE JSON') return [[{ PROFILE: JSON.stringify(profile) }], []];
      return [[{ a: 1 }], sql.includes('JOIN') ? [{ name: 'a' }, { name: 'a' }] : [{ name: 'a' }]];
    };
    mock.method(pool, 'query', query as never);
    mock.method(pool, 'getConnection', (async () => ({ query, release() {} })) as never);

    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await buildMcpServer().connect(serverSide);
    await client.connect(clientSide);
  });

  after(async () => {
    await client.close();
    await closePool();
    mock.restoreAll();
  });

  async function call(name: string, query: string) {
    statements.length = 0;
    const result = await client.callTool({ name, arguments: { query } });
    return { isError: result.isError, text: (result.content as { text: string }[])[0]?.text ?? '' };
  }

  for (const name of ['run_read_query', 'optimize_sql']) {
    it(`${name} sends nothing to the database when the guard rejects the query`, async () => {
      const { isError, text } = await call(name, 'DELETE FROM t');
      assert.equal(isError, true);
      assert.match(text, /rejected by read-only guard/);
      assert.deepEqual(statements, []);
    });
  }

  it('run_read_query runs an accepted query', async () => {
    const { text } = await call('run_read_query', 'SELECT id :> CHAR(3) FROM t');
    assert.deepEqual(JSON.parse(text).rows, [{ a: 1 }]);
    assert.deepEqual(statements, ['SELECT id :> CHAR(3) FROM t']);
  });

  it('run_read_query warns when columns share a name', async () => {
    const joined = await call('run_read_query', 'SELECT x.a, y.a FROM x JOIN y');
    assert.match(JSON.parse(joined.text).warning, /named a:/);
    const single = await call('run_read_query', 'SELECT a FROM x');
    assert.equal(JSON.parse(single.text).warning, undefined);
  });

  it('optimize_sql reports the timings in the profile', async () => {
    const { text } = await call('optimize_sql', 'SELECT 1');
    assert.equal(JSON.parse(text).profile_summary.total_runtime_ms, '14');
    assert.equal(JSON.parse(text).profile_summary.execution_time_ms, '10');
  });
});
