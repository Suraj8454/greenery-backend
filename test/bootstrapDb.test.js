const test = require('node:test');
const assert = require('node:assert/strict');
const { ensureDatabase } = require('../config/bootstrapDb');

test('succeeds via pool SELECT 1 without calling createConnection when DB exists (least-privilege user)', async () => {
  let createCalled = false;
  const pool = {
    async query(sql) {
      assert.equal(sql, 'SELECT 1');
      return [[{ 1: 1 }]];
    }
  };
  const createConnection = async () => {
    createCalled = true;
    throw new Error('Should not be called');
  };

  await ensureDatabase({
    pool,
    createConnection,
    env: { DB_HOST: 'host.docker.internal', DB_PORT: '3307', DB_USER: 'app', DB_PASSWORD: 'secret', DB_NAME: 'greenery' }
  });

  assert.equal(createCalled, false);
});

test('creates database using DB_PORT when pool fails with ER_BAD_DB_ERROR', async () => {
  let capturedConfig = null;
  let executedSql = null;
  let closed = false;

  const pool = {
    async query() {
      const err = new Error("Unknown database 'greenery'");
      err.code = 'ER_BAD_DB_ERROR';
      throw err;
    }
  };
  const createConnection = async (cfg) => {
    capturedConfig = cfg;
    return {
      async query(sql) {
        executedSql = sql;
      },
      async end() {
        closed = true;
      }
    };
  };

  await ensureDatabase({
    pool,
    createConnection,
    env: { DB_HOST: 'host.docker.internal', DB_PORT: '3307', DB_USER: 'root', DB_PASSWORD: 'pw', DB_NAME: 'greenery' }
  });

  assert.deepEqual(capturedConfig, {
    host: 'host.docker.internal',
    port: 3307,
    user: 'root',
    password: 'pw'
  });
  assert.equal(executedSql, 'CREATE DATABASE IF NOT EXISTS `greenery`');
  assert.equal(closed, true);
});

test('rethrows connection errors such as ECONNREFUSED without masking them', async () => {
  const pool = {
    async query() {
      const err = new Error('connect ECONNREFUSED 172.17.0.1:3306');
      err.code = 'ECONNREFUSED';
      throw err;
    }
  };

  await assert.rejects(
    () => ensureDatabase({ pool, createConnection: async () => {}, env: { DB_NAME: 'greenery' } }),
    (err) => err.code === 'ECONNREFUSED'
  );
});
