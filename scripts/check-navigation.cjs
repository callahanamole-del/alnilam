const { app, BrowserWindow, dialog } = require('electron');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sql = require('mssql');
const metadata = require('../test/fixtures/schema-metadata.json');
const directory = process.env.AMTOOLS_NAVIGATION_DATA;
if (!directory) throw new Error('Run this check through npm run test:navigation');
app.setPath('userData', directory);
const schemaFile = path.join(directory, 'saved-schema.json');
let saveDialogResult = { canceled: true };
const saveDialogs = [];
dialog.showSaveDialog = async (window, options) => {
  saveDialogs.push({ window, options });
  return saveDialogResult;
};
let openDialogResult = { canceled: true, filePaths: [] };
const openDialogs = [];
dialog.showOpenDialog = async (window, options) => {
  openDialogs.push({ window, options });
  return openDialogResult;
};
const pools = [];
sql.ConnectionPool = class extends EventEmitter {
  constructor() { super(); this.closed = false; pools.push(this); }
  async connect() {}
  async close() { this.closed = true; }
  request() { return { query: async query => {
    this.lastQuery = query;
    if (!query.includes('sys.databases')) this.schemaReads = (this.schemaReads || 0) + 1;
    if (!query.includes('sys.databases') && this.schemaError) throw new Error('test query failure');
    if (query.includes('sys.databases')) return { recordset: [{ name: 'master' }, { name: 'Sample' }] };
    const currentMetadata = structuredClone(metadata);
    if (this.metadataChanged) {
      currentMetadata.indexes.forEach(index => { index.is_unique = false; });
      currentMetadata.foreignKeys.forEach(key => { key.on_delete = 'CASCADE'; });
      currentMetadata.checks[0].definition = '([Id]>(10))';
    }
    return { recordsets: [[
      { object_id: 1, schema_name: 'dbo', name: 'Items', temporal_type: 'NON_TEMPORAL_TABLE', is_memory_optimized: false }
    ].slice(0, this.emptySchema ? 0 : 1), [
      { object_id: 1, column_id: 1, name: 'Id', data_type: 'int', type_schema: 'sys', is_nullable: false, is_identity: true },
      { object_id: 1, column_id: 2, name: 'Name', data_type: 'nvarchar', type_schema: 'sys', max_length_bytes: this.columnLength || 100, is_nullable: true }
    ].slice(0, this.emptySchema ? 0 : 2),
      this.emptySchema ? [] : currentMetadata.indexes,
      this.emptySchema ? [] : currentMetadata.foreignKeys,
      this.emptySchema ? [] : currentMetadata.checks] };
  } }; }
};
require('../dist/main/main');
const timeout = setTimeout(() => { console.error('Navigation check timed out'); app.exit(1); }, 30000);
app.whenReady().then(async () => {
  const window = BrowserWindow.getAllWindows()[0];
  const evaluate = source => window.webContents.executeJavaScript(source);
  async function waitFor(page, expression) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (!window.webContents.isLoading() && window.webContents.getURL().endsWith('/' + page)) {
        try { if (await evaluate(expression)) return; } catch {}
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Timed out waiting for ' + page + ': ' + window.webContents.getURL() + ' ' + await evaluate(`document.getElementById('status')?.textContent || document.getElementById('connection-summary')?.textContent`));
  }
  const formReady = () => waitFor('index.html', `document.getElementById('fields') && !document.getElementById('fields').disabled`);
  const actionsReady = () => waitFor('actions-view.html', `document.getElementById('connection-summary')?.textContent === 'localhost · test_user' && !document.getElementById('read-schema').disabled`);
  async function connect() {
    await evaluate(`(() => {
      document.getElementById('server').value = '.';
      document.getElementById('username').value = 'test_user';
      document.getElementById('password').value = 'test-only-password';
      document.getElementById('connection-form').requestSubmit();
    })()`);
  }
  try {
    await formReady();
    assert.equal(await evaluate(`document.querySelector('#actions-view') === null`), true);
    assert.equal((await evaluate(`window.connection.openActions()`)).ok, false);
    await connect();
    await actionsReady();
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    assert.equal(await evaluate(`document.getElementById('compare-schema').disabled`), false);
    assert.deepEqual(await evaluate(`Array.from(document.getElementById('database').options, option => option.value)`), ['master', 'Sample']);
    assert.equal(await evaluate(`document.activeElement.id`), 'actions-title');
    assert.equal(await evaluate(`document.getElementById('save-schema').hidden`), true);
    assert.equal(await evaluate(`document.querySelector('input[type="password"]') === null`), true);
    const profile = fs.readFileSync(path.join(directory, 'connection.json'), 'utf8');
    assert.ok(!profile.includes('test-only-password'));
    assert.equal(await evaluate(`window.connection.connect({}).then(() => false, () => true)`), true);
    assert.equal(await evaluate(`window.connection.loadSavedProfile().then(() => false, () => true)`), true);
    const schema = await evaluate(`window.connection.readSchema('Sample')`);
    assert.deepEqual(schema, { ok: true, tables: [
      { object_id: 1, schema_name: 'dbo', name: 'Items', temporal_type: 'NON_TEMPORAL_TABLE', is_memory_optimized: false }
    ], columns: [
      { object_id: 1, column_id: 1, name: 'Id', data_type: 'int', type_schema: 'sys', is_nullable: false, is_identity: true },
      { object_id: 1, column_id: 2, name: 'Name', data_type: 'nvarchar', type_schema: 'sys', max_length_bytes: 100, is_nullable: true }
    ], ...metadata });
    const parsed = await evaluate(`JSON.parse(parseSchemaTables('Sample', ${JSON.stringify(schema.tables)}, ${JSON.stringify([...schema.columns, { object_id: 2, name: 'Other' }])}))`);
    assert.deepEqual(parsed.tables[0].columns, schema.columns);
    console.log('readSchema resolved through preload and IPC with one table.');
    const pauses = [];
    window.webContents.debugger.attach('1.3');
    window.webContents.debugger.on('message', async (_event, method, params) => {
      if (method !== 'Debugger.paused') return;
      const { result } = await window.webContents.debugger.sendCommand('Debugger.evaluateOnCallFrame', {
        callFrameId: params.callFrames[0].callFrameId,
        expression: 'JSON.stringify(result)'
      });
      pauses.push(result.value);
      await window.webContents.debugger.sendCommand('Debugger.resume');
    });
    await window.webContents.debugger.sendCommand('Debugger.enable');
    await evaluate(`document.getElementById('database').value = 'Sample'; document.getElementById('read-schema').click()`);
    await waitFor('actions-view.html', `!document.getElementById('read-schema').disabled`);
    window.webContents.debugger.detach();
    assert.deepEqual(pauses, [], 'Schema read paused after await with result: ' + pauses.join(', '));
    await waitFor('actions-view.html', `document.querySelectorAll('#schema-cards .table-card').length === 1 && !document.getElementById('read-schema').disabled`);
    assert.match(pools[0].lastQuery, /USE \[Sample\];/);
    assert.match(pools[0].lastQuery, /FROM sys.tables/);
    assert.equal(await evaluate(`document.querySelector('.table-card h3').textContent`), 'dbo.Items');
    assert.equal(await evaluate(`document.querySelector('.column-count').textContent`), '2 columns');
    assert.equal(await evaluate(`document.querySelector('.table-card').open`), false, 'Cards should start collapsed');
    assert.equal(await evaluate(`document.querySelector('.column-list').checkVisibility()`), false);
    assert.equal(await evaluate(`document.querySelector('.table-card').getBoundingClientRect().width === document.getElementById('schema-cards').getBoundingClientRect().width`), true, 'Cards should use the full content width');
    await evaluate(`document.querySelector('.table-card summary').click()`);
    assert.equal(await evaluate(`document.querySelector('.table-card').open && document.querySelector('.column-list').checkVisibility()`), true);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.column-name'), el => el.textContent)`), ['Id', 'Name']);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.column-type'), el => el.textContent)`), ['int', 'nvarchar(50)']);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.column-attributes'), el => el.textContent)`), ['Not null · Identity', 'Nullable']);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.schema-metadata h4'), el => el.textContent)`), ['Indexes (1)', 'Foreign keys (1)', 'Checks (1)']);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.metadata-object summary'), el => el.textContent)`), ['IX_Items', 'FK_Items_Parent', 'CK_Items_Id']);
    await evaluate(`document.querySelectorAll('.metadata-object summary').forEach(el => el.click())`);
    assert.match(await evaluate(`document.querySelectorAll('.schema-metadata')[0].textContent`), /Description/);
    assert.match(await evaluate(`document.querySelectorAll('.schema-metadata')[1].textContent`), /Parent/);
    assert.match(await evaluate(`document.querySelectorAll('.schema-metadata')[2].textContent`), /\[Id\]/);
    assert.equal(await evaluate(`document.querySelector('.metadata-object dd').checkVisibility()`), true);
    await evaluate(`document.querySelector('.table-card summary').click()`);
    assert.equal(await evaluate(`document.querySelector('.table-card').open`), false, 'Clicking again should collapse the card');
    assert.equal(await evaluate(`document.getElementById('schema-results').hidden`), false);
    assert.equal(await evaluate(`document.getElementById('schema-caption').textContent`), 'Tables in Sample');
    assert.equal(await evaluate(`document.getElementById('save-schema').hidden`), false);
    assert.equal((await evaluate(`window.connection.saveSchema('invalid json')`)).ok, false);
    assert.equal(saveDialogs.length, 0, 'Invalid schema should not open a dialog');
    fs.writeFileSync(schemaFile, 'existing file');
    saveDialogResult = { canceled: true, filePath: schemaFile };
    await evaluate(`document.getElementById('save-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').textContent === 'Save canceled.' && !document.getElementById('save-schema').disabled`);
    assert.equal(fs.readFileSync(schemaFile, 'utf8'), 'existing file', 'Cancel should preserve existing files');
    assert.equal(saveDialogs[0].window, window);
    assert.equal(saveDialogs[0].options.defaultPath, 'schema-Sample.json');
    assert.deepEqual(saveDialogs[0].options.filters, [{ name: 'JSON schema', extensions: ['json'] }]);
    saveDialogResult = { canceled: false, filePath: schemaFile };
    await evaluate(`document.getElementById('save-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').textContent.startsWith('Schema saved to ') && !document.getElementById('save-schema').disabled`);
    const savedSchemaText = fs.readFileSync(schemaFile, 'utf8');
    assert.deepEqual(JSON.parse(savedSchemaText), { database: 'Sample', tables: schema.tables.map(table => ({ ...table, columns: schema.columns, ...metadata })) });
    assert.ok(savedSchemaText.includes('\n  "database"'), 'JSON should be formatted');
    assert.ok(!savedSchemaText.includes('test-only-password'));
    saveDialogResult = { canceled: false, filePath: path.join(directory, 'missing-folder', 'schema.json') };
    await evaluate(`document.getElementById('save-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').classList.contains('error') && !document.getElementById('save-schema').disabled`);
    assert.match(await evaluate(`document.getElementById('status').textContent`), /Unable to save schema/);
    let readsBeforeCompare = pools[0].schemaReads;
    await evaluate(`document.getElementById('compare-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').textContent === 'Comparison canceled.' && !document.getElementById('compare-schema').disabled`);
    assert.equal(pools[0].schemaReads, readsBeforeCompare, 'Cancel should not query the database');
    assert.equal(openDialogs[0].window, window);
    assert.deepEqual(openDialogs[0].options.properties, ['openFile']);
    assert.deepEqual(openDialogs[0].options.filters, [{ name: 'JSON schema', extensions: ['json'] }]);
    openDialogResult = { canceled: false, filePaths: [schemaFile] };
    await evaluate(`document.getElementById('compare-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').textContent === 'No differences found. Schemas match.' && !document.getElementById('compare-schema').disabled`);
    assert.equal(pools[0].schemaReads, readsBeforeCompare + 1, 'Compare must read a fresh database schema');
    assert.equal(await evaluate(`document.getElementById('comparison-results').hidden`), false);
    assert.equal(await evaluate(`document.querySelectorAll('.comparison-card').length`), 0);
    pools[0].columnLength = 200;
    await evaluate(`document.getElementById('compare-schema').click()`);
    await waitFor('actions-view.html', `document.querySelectorAll('.comparison-card').length === 1 && !document.getElementById('compare-schema').disabled`);
    assert.equal(await evaluate(`document.querySelector('.comparison-status').textContent`), 'Changed');
    assert.equal(await evaluate(`document.querySelector('.comparison-card').open`), false);
    await evaluate(`document.querySelector('.comparison-card summary').click()`);
    assert.equal(await evaluate(`document.querySelector('.comparison-property').textContent`), 'Name · max length bytes');
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.comparison-value code'), el => el.textContent)`), ['100', '200']);
    assert.equal(await evaluate(`JSON.parse(schemaToSave).tables[0].columns[1].max_length_bytes`), 200, 'Save snapshot should refresh after comparison');
    pools[0].metadataChanged = true;
    await evaluate(`document.getElementById('compare-schema').click()`);
    await waitFor('actions-view.html', `document.querySelectorAll('.comparison-property').length === 4 && !document.getElementById('compare-schema').disabled`);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.comparison-property'), el => el.textContent)`),
      ['Name · max length bytes', 'IX_Items · Changed index', 'FK_Items_Parent · Changed foreign key', 'CK_Items_Id · Changed check']);
    assert.equal(await evaluate(`JSON.parse(schemaToSave).tables[0].indexes[0].is_unique`), false);
    assert.equal(await evaluate(`JSON.parse(schemaToSave).tables[0].foreignKeys[0].on_delete`), 'CASCADE');
    assert.equal(await evaluate(`JSON.parse(schemaToSave).tables[0].checks[0].definition`), '([Id]>(10))');
    saveDialogResult = { canceled: false, filePath: schemaFile };
    await evaluate(`document.getElementById('save-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').textContent.startsWith('Schema saved to ') && !document.getElementById('save-schema').disabled`);
    assert.equal(JSON.parse(fs.readFileSync(schemaFile, 'utf8')).tables[0].checks[0].definition, '([Id]>(10))');
    pools[0].metadataChanged = false;
    readsBeforeCompare = pools[0].schemaReads;
    fs.writeFileSync(schemaFile, '{broken JSON');
    await evaluate(`document.getElementById('compare-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').textContent.startsWith('Invalid schema JSON.') && !document.getElementById('compare-schema').disabled`);
    assert.equal(pools[0].schemaReads, readsBeforeCompare, 'Invalid files should not query the database');
    assert.equal(await evaluate(`document.getElementById('comparison-results').hidden`), true);
    fs.writeFileSync(schemaFile, savedSchemaText);
    openDialogResult = { canceled: false, filePaths: [path.join(directory, 'missing-schema.json')] };
    await evaluate(`document.getElementById('compare-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').textContent.startsWith('Unable to open the schema file.') && !document.getElementById('compare-schema').disabled`);
    openDialogResult = { canceled: false, filePaths: [schemaFile] };
    pools[0].schemaError = true;
    await evaluate(`document.getElementById('compare-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').textContent.startsWith('Unable to read schema.') && !document.getElementById('compare-schema').disabled`);
    pools[0].schemaError = false;
    pools[0].columnLength = 100;
    await evaluate(`document.getElementById('compare-schema').click()`);
    await waitFor('actions-view.html', `document.getElementById('status').textContent === 'No differences found. Schemas match.' && !document.getElementById('compare-schema').disabled`);
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: false
    });
    assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true, 'Cards overflow narrow viewport');
    await evaluate(`document.querySelector('#schema-cards .table-card').open = true; document.querySelectorAll('.metadata-object').forEach(el => { el.open = true; })`);
    assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true, 'Expanded metadata overflows narrow viewport');
    assert.equal(await evaluate(`getComputedStyle(document.getElementById('schema-cards')).gridTemplateColumns.split(' ').length`), 1);
    await window.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    window.webContents.debugger.detach();
    await evaluate(`document.getElementById('database').value = 'master'; document.getElementById('database').dispatchEvent(new Event('change'))`);
    assert.equal(await evaluate(`document.getElementById('schema-results').hidden && document.getElementById('schema-cards').children.length === 0 && document.getElementById('status').textContent === ''`), true);
    assert.equal(await evaluate(`document.getElementById('save-schema').hidden`), true);
    assert.equal(await evaluate(`document.getElementById('comparison-results').hidden`), true);
    pools[0].emptySchema = true;
    await evaluate(`document.getElementById('read-schema').click()`);
    await waitFor('actions-view.html', `!document.getElementById('read-schema').disabled && document.getElementById('status').textContent === 'No visible tables found in this database.'`);
    assert.equal(await evaluate(`document.getElementById('schema-results').hidden`), true);
    pools[0].schemaError = true;
    const failure = await evaluate(`window.connection.readSchema('master')`);
    assert.equal(failure.ok, false);
    assert.ok(!JSON.stringify(failure).includes('test query failure'));
    await evaluate(`document.getElementById('read-schema').click()`);
    await waitFor('actions-view.html', `!document.getElementById('read-schema').disabled && document.getElementById('status').classList.contains('error')`);
    assert.equal(await evaluate(`document.getElementById('status').textContent`), failure.message);
    assert.equal(await evaluate(`document.getElementById('save-schema').hidden`), true);
    pools[0].schemaError = false;
    pools[0].emptySchema = false;
    await evaluate(`document.getElementById('read-schema').click()`);
    await waitFor('actions-view.html', `!document.getElementById('read-schema').disabled && !document.getElementById('schema-results').hidden`);
    window.reload();
    await actionsReady();
    assert.equal(pools.length, 1);
    assert.equal(pools[0].closed, false);
    assert.equal(fs.readFileSync(path.join(directory, 'connection.json'), 'utf8'), profile);
    pools[0].emit('error', new Error('test loss'));
    await formReady();
    assert.match(await evaluate(`document.getElementById('status').textContent`), /connection was lost/i);
    assert.equal(pools[0].closed, true);
    assert.equal(await evaluate(`document.getElementById('username').value`), 'test_user');
    assert.equal(await evaluate(`window.connection.listDatabases().then(() => false, () => true)`), true);
    assert.equal(await evaluate(`window.connection.readSchema('master').then(() => false, () => true)`), true);
    assert.equal(await evaluate(`window.connection.saveSchema('{}').then(() => false, () => true)`), true);
    assert.equal(await evaluate(`window.connection.compareSchema('master').then(() => false, () => true)`), true);
    assert.equal(await evaluate(`window.connection.disconnect().then(() => false, () => true)`), true);
    await connect();
    await actionsReady();
    await evaluate(`document.getElementById('disconnect').click()`);
    await formReady();
    assert.equal(pools.at(-1).closed, true);
    assert.equal(await evaluate(`document.getElementById('username').value`), 'test_user');
    assert.equal(await evaluate(`document.getElementById('status').textContent`), '');
    await window.loadFile(path.join(__dirname, '../dist/renderer/actions-view.html')).catch(() => {});
    await formReady();
    await connect();
    await actionsReady();
    pools.at(-1).emit('error', new Error('test loss'));
    await formReady();
    const loadFile = window.loadFile.bind(window);
    window.loadFile = (file, ...args) => file.endsWith('actions-view.html') ? Promise.reject(new Error('test navigation failure')) : loadFile(file, ...args);
    await connect();
    await waitFor('index.html', `document.getElementById('status').textContent.includes('Could not open Actions View') && !document.getElementById('fields').disabled`);
    assert.equal(pools.at(-1).closed, true);
    window.loadFile = loadFile;
    // Drop the pool as the new document begins loading to exercise the transition race.
    window.webContents.once('did-start-loading', () => pools.at(-1).emit('error', new Error('loss during navigation')));
    await connect();
    await waitFor('index.html', `document.getElementById('status').textContent.includes('connection was lost') && !document.getElementById('fields').disabled`);
    assert.equal(pools.at(-1).closed, true);
    console.log('Navigation checks passed: schema display, save, comparison file picker, matching schemas, live changes, cancel, invalid/unreadable files, query failure/retry, responsive layout, session permissions and navigation recovery.');
    clearTimeout(timeout);
    await new Promise(resolve => setTimeout(resolve, 50));
    app.quit();
  } catch (error) {
    console.error(error);
    clearTimeout(timeout);
    app.exit(1);
  }
});
