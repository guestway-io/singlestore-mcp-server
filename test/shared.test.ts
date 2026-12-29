import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { logger } from '../src/logger.js';
import { jsonResult, requireReadOnlySelect } from '../src/tools/shared.js';

function render(value: unknown): unknown {
  const content = jsonResult({ value }).content[0];
  assert.equal(content?.type, 'text');
  return JSON.parse((content as { text: string }).text).value;
}

describe('jsonResult', () => {
  it('returns binary columns that hold text as text', () => {
    assert.equal(render(Buffer.from('change')), 'change');
    assert.equal(render(Buffer.from('héllo\n🏨')), 'héllo\n🏨');
    assert.equal(render(Buffer.alloc(0)), '');
  });

  it('drops the NUL padding of BINARY(n)', () => {
    assert.equal(render(Buffer.from('change\0\0')), 'change');
  });

  it('returns other binary values as a hex literal', () => {
    assert.equal(render(Buffer.from('00112233445566778899aabbccddeeff', 'hex')), '0x00112233445566778899aabbccddeeff');
    assert.equal(render(Buffer.from([0, 0, 0, 5])), '0x00000005');
    assert.equal(render(Buffer.from([0, 0])), '0x0000');
    assert.equal(render(Buffer.from([0xff, 0xfe])), '0xfffe');
    assert.equal(render(Buffer.from([0x41, 0x01])), '0x4101');
  });

  it('leaves other values alone', () => {
    const value = [{ a: 1, b: null, c: { type: 'Buffer', data: [1] } }];
    assert.deepEqual(render(value), value);
    assert.equal(render(10n), '10');
  });
});

describe('requireReadOnlySelect', () => {
  afterEach(() => mock.restoreAll());

  it('logs the reason, not the query', () => {
    const warn = mock.method(logger, 'warn', () => {});
    assert.throws(
      () => requireReadOnlySelect('run_read_query', "SELECT 'O'Brien', 'guest@example.com'"),
      /Query rejected by read-only guard: Unterminated '/,
    );
    assert.deepEqual(warn.mock.calls[0]?.arguments, [
      { tool: 'run_read_query', reason: "Unterminated '" },
      'query rejected by read-only guard',
    ]);
  });

  it('logs nothing for an accepted query', () => {
    const warn = mock.method(logger, 'warn', () => {});
    requireReadOnlySelect('run_read_query', 'SELECT 1');
    assert.equal(warn.mock.callCount(), 0);
  });
});
