import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { logger } from '../logger.js';
import { assertReadOnlySelect } from '../sqlGuard.js';

export function jsonResult(value: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(value, replacer, 2),
      },
    ],
  };
}

/** For the descriptions of tools that return rows. */
export const BINARY_COLUMNS_NOTE =
  'Binary columns come back as text without their NUL padding, or as a 0x literal. ' +
  "To match a padded BINARY(n) column, cast the value: id = 'abc' :> BINARY(40).";

export function textResult(text: string): CallToolResult {
  return {
    content: [{ type: 'text', text }],
  };
}

/**
 * Throws when the guard rejects the query, and logs why. The query itself isn't
 * logged: it can hold guests' data, and an unescaped quote defeats any masking.
 */
export function requireReadOnlySelect(tool: string, query: string): void {
  const guard = assertReadOnlySelect(query);
  if (guard.ok) return;

  logger.warn({ tool, reason: guard.reason }, 'query rejected by read-only guard');
  throw new Error(`Query rejected by read-only guard: ${guard.reason}`);
}

function replacer(this: unknown, key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  // Buffer.toJSON() has already run on `value`; the holder still has the Buffer.
  const original = (this as Record<string, unknown>)[key];
  if (Buffer.isBuffer(original)) return bufferToText(original);
  return value;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Most of our binary columns hold text (UUIDs, enums), so return that, without
 * the NULs BINARY(n) is padded with. Anything else becomes a 0x... literal.
 */
function bufferToText(buffer: Buffer): string {
  let end = buffer.length;
  while (end > 0 && buffer[end - 1] === 0) end--;

  if (end > 0 || buffer.length === 0) {
    try {
      const text = utf8.decode(buffer.subarray(0, end));
      if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return text;
    } catch {
      // Not UTF-8.
    }
  }
  return `0x${buffer.toString('hex')}`;
}
