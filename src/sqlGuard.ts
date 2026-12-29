export interface SqlGuardResult {
  ok: boolean;
  reason?: string;
}

// What can write or lock inside a single statement that starts with SELECT or
// WITH, and other words SingleStore reserves. Words it also takes as a name
// (START, COMMIT, TRUNCATE, ...) or uses in a SELECT (USE INDEX, CHARACTER SET)
// can't start a statement there, so they aren't listed.
const FORBIDDEN_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'REPLACE',
  'CREATE',
  'DROP',
  'ALTER',
  'RENAME',
  'GRANT',
  'REVOKE',
  'LOAD',
  'CALL',
  'LOCK',
  'UNLOCK',
  // SELECT ... INTO writes to files, S3, Kafka, variables, ...
  'INTO',
];

const FORBIDDEN = FORBIDDEN_KEYWORDS.map((keyword) => ({
  keyword,
  // REPLACE(str, a, b) is a function.
  pattern: new RegExp(
    `(?<![A-Z0-9_])${keyword}(?![A-Z0-9_])${keyword === 'REPLACE' ? '(?!\\s*\\()' : ''}`,
    'i',
  ),
}));

/**
 * Verifies a query is a single read-only SELECT (or pure-SELECT WITH/CTE).
 *
 * It doesn't parse the SQL: no parser we can use knows SingleStore's own syntax
 * (`:>`, `::$`, `TABLE(...)`, ...), so requiring a parse rejects valid queries.
 * It checks what is left once literals and comments are blanked out: one
 * statement, starting with SELECT or WITH, without a token that writes or locks.
 * SingleStore itself reports syntax errors, and the database user having only
 * SELECT is what really prevents writes.
 */
export function assertReadOnlySelect(rawQuery: string): SqlGuardResult {
  const query = rawQuery?.trim();
  if (!query) return { ok: false, reason: 'Query is empty' };

  if (query.length > 50_000) return { ok: false, reason: 'Query exceeds 50000 chars' };

  // `/*` followed by a NUL doesn't start a comment in SingleStore.
  if (query.includes('\0')) return { ok: false, reason: 'NUL bytes are not allowed' };

  const { sql: masked, problem } = maskQuery(query);
  if (problem) return { ok: false, reason: problem };

  // SingleStore ends a number where a keyword starts: `1e0INTO` is `1e0 INTO`.
  const sql = masked.replace(/(?<![A-Z0-9_])\d[\d.]*(?:E\d+)?/gi, '$& ');

  if (/;\s*\S/.test(sql)) {
    return { ok: false, reason: 'Multiple statements are not allowed' };
  }

  if (!/^[\s(]*(SELECT|WITH)(?![A-Z0-9_$])/i.test(sql)) {
    const hint = sql.startsWith('--') ? ' (`--` only starts a comment before a space)' : '';
    return { ok: false, reason: `Only SELECT queries are allowed${hint}` };
  }

  // The table hint WITH (LEFT_JOIN=...) crashes the SingleStore node (9.0.30, 10.10.0).
  if (/(?<![A-Z0-9_])WITH\s*\(/i.test(sql)) {
    return { ok: false, reason: 'WITH (...) hints are not allowed: some crash SingleStore' };
  }

  for (const { keyword, pattern } of FORBIDDEN) {
    if (pattern.test(sql)) {
      return {
        ok: false,
        reason: `Forbidden token detected: ${keyword} (if it is a column, alias or JSON key, put only that word in backticks)`,
      };
    }
  }

  return { ok: true };
}

/**
 * Blanks out string literals, quoted identifiers and comments, reading them the
 * way SingleStore does (without ANSI_QUOTES in its sql_mode): a difference would
 * let a query hide a token from the guard. `problem` is set when the query can't
 * be read safely.
 */
function maskQuery(query: string): { sql: string; problem?: string } {
  let sql = '';
  let i = 0;
  const len = query.length;
  while (i < len) {
    const ch = query[i];
    const next = query[i + 1];

    // `--` only starts a comment before whitespace: `1--1` is 1 - (-1).
    if (ch === '#' || (ch === '-' && next === '-' && /^[\x00-\x20]?$/.test(query[i + 2] ?? ''))) {
      // A carriage return ends the line too.
      while (i < len && query[i] !== '\n' && query[i] !== '\r') i++;
      sql += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      // SingleStore runs what is inside /*!50000 ... */.
      if (query[i + 2] === '!') {
        return { sql, problem: 'Executable comments (/*! ... */) are not allowed' };
      }
      const close = query.indexOf('*/', i + 2);
      if (close === -1) return { sql, problem: 'Unterminated comment' };
      i = close + 2;
      sql += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      // A doubled quote reads as two adjacent literals, which masks the same.
      let end = i + 1;
      while (end < len && query[end] !== ch) {
        // Backslash escapes in strings, not in backticked identifiers.
        end += query[end] === '\\' && ch !== '`' ? 2 : 1;
      }
      if (end >= len) return { sql, problem: `Unterminated ${ch}` };
      i = end + 1;
      sql += ch + ch;
      continue;
    }
    sql += ch;
    i++;
  }
  return { sql };
}
