import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RowDataPacket } from 'mysql2';
import { getPool } from '../db.js';
import { BINARY_COLUMNS_NOTE, jsonResult, requireReadOnlySelect } from './shared.js';

const MAX_ROWS = 1000;

export function registerRunReadQuery(server: McpServer): void {
  server.registerTool(
    'run_read_query',
    {
      title: 'Run read-only query',
      description:
        'Execute a single SELECT (or pure-SELECT WITH/CTE) statement and return up to ' +
        `${MAX_ROWS} rows. DDL, DML, multiple statements, SET, and WITH (...) hints are rejected. ${BINARY_COLUMNS_NOTE}`,
      inputSchema: {
        query: z.string().min(1).max(50_000).describe('A single SELECT statement.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ query }) => {
      requireReadOnlySelect('run_read_query', query);

      const [rows, fields] = await getPool().query<RowDataPacket[]>(query);
      const truncated = rows.length > MAX_ROWS;
      const trimmed = truncated ? rows.slice(0, MAX_ROWS) : rows;

      // A row is an object, so of columns with the same name only the last one is in it.
      const names = fields.map((field) => field.name);
      const duplicates = [...new Set(names.filter((name, i) => names.indexOf(name) !== i))];

      return jsonResult({
        row_count: trimmed.length,
        truncated,
        ...(truncated ? { truncated_at: MAX_ROWS } : {}),
        ...(duplicates.length > 0
          ? { warning: `Several columns are named ${duplicates.join(', ')}: rows only hold the last one. Give them aliases.` }
          : {}),
        rows: trimmed,
      });
    },
  );
}
