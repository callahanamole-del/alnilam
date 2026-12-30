const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Connection } = require('../dist/main/connection');
const request = { serverName: ' localhost ', username: ' user ', password: ' secret ' };
function fixture(overrides = {}) {
  const calls = [];
  const pool = new EventEmitter();
  pool.connect = async () => { calls.push('connect'); };
  pool.close = async () => { calls.push('close'); };
  const store = { read: async () => null, decrypt: async () => 'saved secret', save: async (values, password, guard) => { assert.ok(guard()); calls.push(['save', values, password]); } };
  const connection = new Connection({ store, createPool: config => { calls.push(['config', config]); return pool; }, onLost: result => calls.push(['lost', result]), ...overrides });
  return { connection, pool, store, calls };
}
test('validates before network access', async () => {
  const f = fixture();
  for (const r of [null, {}, { ...request, serverName: 'host;Password=x' }, { ...request, username: '' }, { ...request, password: '' }]) assert.equal((await f.connection.connect(r)).code, 'VALIDATION_ERROR');
  assert.deepEqual(f.calls, []);
});
test('connects then saves with exact password and secure configuration', async () => {
  const f = fixture();
  const result = await f.connection.connect(request);
  assert.deepEqual(result, { ok: true, connection: { serverName: 'localhost', username: 'user' } });
  const config = f.calls[0][1];
  assert.equal(config.password, ' secret '); assert.equal(config.database, undefined);
  assert.equal(config.options.encrypt, true); assert.equal(config.options.trustServerCertificate, false);
  assert.equal(config.connectionTimeout, 15000); assert.equal(config.port, 1433);
  assert.equal(f.calls[1], 'connect'); assert.equal(f.calls[2][0], 'save');
  await f.connection.shutdown(); assert.equal(f.calls.at(-1), 'close');
});
test('named instance has no explicit port', async () => {
  const f = fixture(); await f.connection.connect({ ...request, serverName: 'HOST\\INSTANCE' });
  assert.equal(f.calls[0][1].options.instanceName, 'INSTANCE'); assert.equal(f.calls[0][1].port, undefined);
});

test('SQL Server local aliases reach the connection pool', async () => {
  for (const serverName of ['.', '(local)', '.\\SQLEXPRESS', '(local)\\SQLEXPRESS']) {
    const f = fixture();
    assert.equal((await f.connection.connect({ ...request, serverName })).ok, true);
    assert.equal(f.calls[0][1].server, 'localhost');
    assert.equal(f.calls[0][1].options.instanceName, serverName.includes('\\') ? 'SQLEXPRESS' : undefined);
    await f.connection.shutdown();
  }
});

test('certificate trust requires an explicit boolean and is restored with the profile', async () => {
  const f = fixture();
  assert.equal((await f.connection.connect({ ...request, trustServerCertificate: 'true' })).code, 'VALIDATION_ERROR');
  assert.deepEqual(f.calls, []);
  assert.equal((await f.connection.connect({ ...request, trustServerCertificate: true })).ok, true);
  assert.equal(f.calls[0][1].options.encrypt, true);
  assert.equal(f.calls[0][1].options.trustServerCertificate, true);
  assert.equal(f.calls[2][1].trustServerCertificate, true);
  f.store.read = async () => ({ serverName: 'localhost', username: 'user', trustServerCertificate: true });
  assert.equal((await f.connection.loadSavedProfile()).profile.trustServerCertificate, true);
  await f.connection.shutdown();
});
test('saved password is reused only for an exact matching identity', async () => {
  const f = fixture(); f.store.read = async () => ({ serverName: 'localhost', username: 'user' });
  assert.equal((await f.connection.connect({ ...request, password: '', username: 'other' })).code, 'VALIDATION_ERROR');
  assert.equal((await f.connection.connect({ ...request, password: '' })).ok, true);
  assert.equal(f.calls[0][1].password, 'saved secret');
});
test('save failure closes candidate and never returns success', async () => {
  const f = fixture(); f.store.save = async () => { throw new Error('secret file path'); };
  const result = await f.connection.connect(request);
  assert.equal(result.code, 'SAVE_FAILED'); assert.equal(f.connection.active, null);
  assert.equal(f.calls.at(-1), 'close'); assert.ok(!JSON.stringify(result).includes('secret file path'));
});
test('authentication errors are sanitized and do not save', async () => {
  const f = fixture(); f.pool.connect = async () => { throw Object.assign(new Error('secret password'), { code: 'ELOGIN' }); };
  assert.equal((await f.connection.connect(request)).code, 'AUTH_FAILED');
  assert.ok(!f.calls.some(c => Array.isArray(c) && c[0] === 'save'));
});
test('parallel attempts are rejected', async () => {
  const f = fixture(); let release;
  f.pool.connect = () => new Promise(resolve => { release = resolve; });
  const first = f.connection.connect(request);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.connection.connect(request)).code, 'BUSY'); release();
  assert.equal((await first).ok, true);
});
test('pool errors before save prevent persistence; active errors notify once', async () => {
  const f = fixture(); f.pool.connect = async () => { f.pool.emit('error', new Error('private')); };
  assert.equal((await f.connection.connect(request)).code, 'CONNECTION_LOST');
  assert.ok(!f.calls.some(c => Array.isArray(c) && c[0] === 'save'));
  const g = fixture(); await g.connection.connect(request); g.pool.emit('error', new Error('private'));
  assert.equal(g.connection.active, null); assert.equal(g.calls.at(-1)[0], 'lost');
});
test('metadata never returns saved secrets and corrupt profiles recover', async () => {
  const f = fixture(); f.store.read = async () => ({ serverName: 'host', username: 'user', encryptedPassword: 'private' });
  const result = await f.connection.loadSavedProfile(); assert.equal(result.profile.hasSavedPassword, true);
  assert.ok(!JSON.stringify(result).includes('private'));
  f.store.read = async () => { throw new Error('private'); };
  assert.equal((await f.connection.loadSavedProfile()).profile, null);
});

test('database actions require a session, escape identifiers, and sanitize query failures', async () => {
  const f = fixture();
  assert.equal((await f.connection.listDatabases()).code, 'CONNECTION_LOST');
  assert.equal((await f.connection.readSchema('master')).code, 'CONNECTION_LOST');
  await f.connection.connect(request);
  let query;
  f.pool.request = () => ({ query: async text => { query = text; return { recordset: [{ name: 'Sample' }], recordsets: [[], []] }; } });
  assert.deepEqual((await f.connection.listDatabases()).databases, ['Sample']);
  assert.match(query, /HAS_DBACCESS/);
  assert.equal((await f.connection.readSchema(null)).ok, false);
  assert.equal((await f.connection.readSchema('Sample]; DROP TABLE Items;--')).ok, true);
  assert.match(query, /USE \[Sample\]\]; DROP TABLE Items;--\];/);
  assert.match(query, /FROM sys.tables t JOIN sys.schemas/);
  f.pool.request = () => ({ query: async () => { throw new Error('private details'); } });
  for (const result of [await f.connection.listDatabases(), await f.connection.readSchema('Sample')]) {
    assert.equal(result.ok, false);
    assert.ok(!JSON.stringify(result).includes('private details'));
  }
  await f.connection.disconnect();
  assert.equal(f.connection.active, null);
  assert.equal(f.calls.at(-1), 'close');
  assert.equal((await f.connection.connect(request)).ok, true);
});

test('discard query results if the connection is disconnected during a read', async () => {
  const f = fixture();
  await f.connection.connect(request);
  let release;
  f.pool.request = () => ({ query: () => new Promise(resolve => { release = resolve; }) });
  const pending = f.connection.readSchema('Sample');
  await f.connection.disconnect();
  release({ recordsets: [[], []] });
  assert.equal((await pending).code, 'CONNECTION_LOST');
});

test('schema reads return columns, indexes, foreign keys, and checks alongside tables', async () => {
  const f = fixture();
  await f.connection.connect(request);
  const tables = [{ object_id: 1, schema_name: 'dbo', name: 'Items' }];
  const columns = [{ object_id: 1, column_id: 1, name: 'Id', data_type: 'int', type_schema: 'sys' }];
  const indexes = [{ object_id: 1, index_id: 1, name: 'PK_Items', column_name: 'Id', key_ordinal: 1 }];
  const foreignKeys = [{ object_id: 2, name: 'FK_Items_Parent', parent_object_id: 1, source_column: 'ParentId', target_column: 'Id', on_delete: 'CASCADE' }];
  const checks = [{ object_id: 1, name: 'CK_Items_Id', definition: '([Id]>(0))', is_disabled: false }];
  let query;
  f.pool.request = () => ({ query: async text => {
    query = text;
    return { recordsets: [tables, columns, indexes, foreignKeys, checks] };
  } });
  assert.deepEqual(await f.connection.readSchema('Sample'), { ok: true, tables, columns, indexes, foreignKeys, checks });
  assert.match(query, /USE \[Sample\];/);
  assert.match(query, /FROM sys.columns c/);
  assert.match(query, /ty.name AS data_type/);
  assert.match(query, /FROM sys.indexes i/);
  assert.match(query, /i.index_id > 0 AND i.is_hypothetical = 0/);
  assert.match(query, /LEFT JOIN sys.index_columns/);
  assert.match(query, /FROM sys.foreign_keys fk/);
  assert.match(query, /ORDER BY fk.object_id, fc.constraint_column_id/);
  assert.match(query, /FROM sys.check_constraints cc/);
  assert.match(query, /cc.is_disabled, cc.is_not_trusted, cc.is_not_for_replication/);
  f.pool.request = () => ({ query: async () => ({ recordsets: [[], [], [], [], []] }) });
  assert.deepEqual(await f.connection.readSchema('Empty'), { ok: true, tables: [], columns: [], indexes: [], foreignKeys: [], checks: [] });
  await f.connection.shutdown();
});
