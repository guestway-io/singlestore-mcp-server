import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadTlsConfig } from '../src/config.js';

const CA = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
const NAMES = ['SINGLESTORE_TLS', 'SINGLESTORE_TLS_CA'];
const original = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));

describe('loadTlsConfig', () => {
  afterEach(() => {
    for (const name of NAMES) {
      if (original[name] === undefined) delete process.env[name];
      else process.env[name] = original[name];
    }
  });

  it('trusts SINGLESTORE_TLS_CA instead of the vendored bundle', () => {
    process.env.SINGLESTORE_TLS = 'true';
    process.env.SINGLESTORE_TLS_CA = CA;
    const tls = loadTlsConfig();
    assert.equal(tls.caBundle, CA.trim());
    assert.equal(tls.rejectUnauthorized, true);
  });

  it('refuses a SINGLESTORE_TLS_CA that is not a PEM certificate', () => {
    process.env.SINGLESTORE_TLS = 'true';
    process.env.SINGLESTORE_TLS_CA = '/path/to/ca.pem';
    assert.throws(() => loadTlsConfig(), /SINGLESTORE_TLS_CA/);
  });

  it('ignores SINGLESTORE_TLS_CA while TLS is off', () => {
    process.env.SINGLESTORE_TLS = 'false';
    process.env.SINGLESTORE_TLS_CA = CA;
    assert.equal(loadTlsConfig().caBundle, undefined);
  });
});
