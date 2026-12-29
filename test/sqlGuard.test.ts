import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertReadOnlySelect } from '../src/sqlGuard.js';

describe('assertReadOnlySelect', () => {
  it('accepts a plain SELECT', () => {
    const r = assertReadOnlySelect('SELECT 1');
    assert.equal(r.ok, true);
  });

  it('accepts SELECT with WHERE', () => {
    const r = assertReadOnlySelect('SELECT id, name FROM users WHERE id = 1');
    assert.equal(r.ok, true);
  });

  it('accepts a CTE that ends in SELECT', () => {
    const r = assertReadOnlySelect('WITH x AS (SELECT 1 AS v) SELECT * FROM x');
    assert.equal(r.ok, true);
  });

  it('rejects a stacked DROP TABLE', () => {
    const r = assertReadOnlySelect('SELECT 1; DROP TABLE foo');
    assert.equal(r.ok, false);
  });

  it('rejects a comment-cloaked DELETE', () => {
    const r = assertReadOnlySelect('SELECT 1 /* harmless */; DELETE FROM foo');
    assert.equal(r.ok, false);
  });

  it('rejects an INSERT', () => {
    const r = assertReadOnlySelect('INSERT INTO foo (id) VALUES (1)');
    assert.equal(r.ok, false);
  });

  it('rejects an UPDATE', () => {
    const r = assertReadOnlySelect('UPDATE foo SET x = 1');
    assert.equal(r.ok, false);
  });

  it('rejects DDL', () => {
    const r = assertReadOnlySelect('CREATE TABLE foo (id INT)');
    assert.equal(r.ok, false);
  });

  it('rejects SET', () => {
    const r = assertReadOnlySelect('SET autocommit = 0');
    assert.equal(r.ok, false);
  });

  it('rejects a CTE that contains DELETE', () => {
    const r = assertReadOnlySelect('WITH d AS (DELETE FROM foo RETURNING *) SELECT * FROM d');
    assert.equal(r.ok, false);
  });

  it('rejects empty input', () => {
    const r = assertReadOnlySelect('');
    assert.equal(r.ok, false);
  });

  it('rejects SELECT INTO OUTFILE', () => {
    const r = assertReadOnlySelect("SELECT * FROM foo INTO OUTFILE '/tmp/x'");
    assert.equal(r.ok, false);
  });

  it('rejects FOR UPDATE', () => {
    const r = assertReadOnlySelect('SELECT * FROM foo WHERE id = 1 FOR UPDATE');
    assert.equal(r.ok, false);
  });

  it('does not get fooled by a SELECT that contains DROP inside a string literal', () => {
    const r = assertReadOnlySelect("SELECT 'DROP TABLE foo' AS msg");
    assert.equal(r.ok, true);
  });
});

describe('SingleStore syntax', () => {
  for (const query of [
    'SELECT object_id :> CHAR(64) AS object_id FROM audit_events',
    'SELECT id !:> BIGINT FROM t',
    'SELECT config::$a, config::a::$b, config::%c FROM t',
    'SELECT config::$`start` FROM t',
    "SELECT REPLACE(name, 'a', 'b'), TRUNCATE (price, 2) FROM t",
    'SELECT status, COUNT(*) FROM t GROUP BY status',
    'SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY id) FROM t',
    'SELECT * FROM t JOIN TABLE(JSON_TO_ARRAY(config)) j',
    '(SELECT 1) UNION ALL (SELECT 2)',
    '-- why\nselect 1; -- done',
    'SELECT updated_at, offset_id FROM t',
    'SELECT MIN(check_in) AS start, config::$start FROM t WHERE t.start > 1',
    'SELECT * FROM t USE INDEX (PRIMARY)',
    'SELECT id :> CHAR(36) CHARACTER SET utf8mb4 FROM t',
    'WITH RECURSIVE x (a) AS (SELECT 1) SELECT * FROM x',
  ]) {
    it(`accepts ${JSON.stringify(query)}`, () => {
      assert.deepEqual(assertReadOnlySelect(query), { ok: true });
    });
  }

  for (const query of [
    'SHOW TABLES',
    'SELECTED',
    'REPLACE INTO t VALUES (1)',
    'TRUNCATE t',
    'WITH x AS (SELECT 1) DELETE FROM t',
    'SELECT * FROM t LOCK IN SHARE MODE',
    'SELECT id FROM t INTO @a',
    "SELECT id :> CHAR(64) FROM t INTO S3 'bucket/key'",
    'SELECT 1 :> CHAR(1); SELECT 2',
  ]) {
    it(`rejects ${JSON.stringify(query)}`, () => {
      assert.equal(assertReadOnlySelect(query).ok, false);
    });
  }
});

// Each of these hides a token from a guard that reads the query differently than SingleStore.
describe('hidden tokens', () => {
  for (const query of [
    'SELECT 1 /*!50000 INTO @a */',
    'SELECT 1 /*! INTO @a */',
    'SELECT 1--1 INTO @a',
    'SELECT 1 AS `a\\` INTO @a -- `',
    "SELECT 'a\\\\' INTO @a -- '",
    "SELECT 'a''' INTO @a",
    "SELECT 1 -- '\n INTO @a -- '",
    'SELECT 1 # `\n INTO @a -- `',
    "SELECT 1 -- '\r INTO @a -- '",
    "SELECT 1 # '\r INTO @a -- '",
    'SELECT `a`INTO @a',
    'SELECT 1e0INTO @a',
    'SELECT 1.5e+3INTO @a',
    "SELECT 'a' INTO @a, 'b",
    'SELECT 1 /* a',
    "SELECT 'a",
    'SELECT 1 /*\0INTO @a */',
  ]) {
    it(`rejects ${JSON.stringify(query)}`, () => {
      assert.equal(assertReadOnlySelect(query).ok, false);
    });
  }
});

describe('forbidden tokens', () => {
  for (const keyword of [
    'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'CREATE', 'DROP', 'ALTER', 'RENAME',
    'GRANT', 'REVOKE', 'LOAD', 'CALL', 'LOCK', 'UNLOCK', 'INTO',
  ]) {
    it(`rejects ${keyword} after a CTE, but not as a quoted name`, () => {
      const { ok, reason } = assertReadOnlySelect(`WITH x AS (SELECT 1) ${keyword.toLowerCase()} t`);
      assert.equal(ok, false);
      assert.match(reason ?? '', new RegExp(`^Forbidden token detected: ${keyword} `));
      assert.equal(assertReadOnlySelect(`SELECT 1 AS \`${keyword}\``).ok, true);
    });
  }

  for (const statement of ['SET @a = 1', 'USE db', 'TRUNCATE t', 'START TRANSACTION', 'COMMIT']) {
    it(`rejects ${statement} on its own and stacked`, () => {
      assert.equal(assertReadOnlySelect(statement).ok, false);
      assert.equal(assertReadOnlySelect(`SELECT 1; ${statement}`).ok, false);
    });
  }
});

// The table hint LEFT_JOIN takes the whole SingleStore node down.
describe('WITH (...) hints', () => {
  for (const query of [
    'SELECT * FROM a WITH (LEFT_JOIN=TRUE) JOIN b ON a.id = b.id',
    'SELECT * FROM a with/* x */(left_join = false)',
    'SELECT * FROM `a`WITH(LEFT_JOIN=TRUE)',
    'WITH x AS (SELECT * FROM a WITH\n(LEFT_JOIN=TRUE)) SELECT * FROM x',
  ]) {
    it(`rejects ${JSON.stringify(query)}`, () => {
      assert.match(assertReadOnlySelect(query).reason ?? '', /hints are not allowed/);
    });
  }
});

it('explains that `--` needs a space', () => {
  assert.match(assertReadOnlySelect('--top\nSELECT 1').reason ?? '', /before a space/);
});
