const { app, BrowserWindow } = require('electron');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sql = require('mssql');
const directory = process.env.AMTOOLS_NAVIGATION_DATA;
if (!directory) throw new Error('Run this check through npm run test:navigation');
app.setPath('userData', directory);
const pools = [];
sql.ConnectionPool = class extends EventEmitter {
  constructor() { super(); this.closed = false; pools.push(this); }
  async connect() {}
  async close() { this.closed = true; }
  request() { return { query: async query => {
    this.lastQuery = query;
    return { recordset: query.includes('sys.databases') ? [{ name: 'master' }, { name: 'Sample' }] : [
      { TABLE_SCHEMA: 'dbo', TABLE_NAME: 'Items', COLUMN_NAME: 'Id', DATA_TYPE: 'int', IS_NULLABLE: 'NO' }
    ] };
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
    assert.equal(await evaluate(`document.querySelectorAll('#actions-view button:disabled').length`), 1);
    assert.deepEqual(await evaluate(`Array.from(document.getElementById('database').options, option => option.value)`), ['master', 'Sample']);
    assert.equal(await evaluate(`document.activeElement.id`), 'actions-title');
    assert.equal(await evaluate(`document.querySelector('input[type="password"]') === null`), true);
    const profile = fs.readFileSync(path.join(directory, 'connection.json'), 'utf8');
    assert.ok(!profile.includes('test-only-password'));
    assert.equal(await evaluate(`window.connection.connect({}).then(() => false, () => true)`), true);
    assert.equal(await evaluate(`window.connection.loadSavedProfile().then(() => false, () => true)`), true);
    await evaluate(`document.getElementById('database').value = 'Sample'; document.getElementById('read-schema').click()`);
    await waitFor('actions-view.html', `document.querySelectorAll('#schema-rows tr').length === 1 && !document.getElementById('read-schema').disabled`);
    assert.match(pools[0].lastQuery, /FROM \[Sample\]\.INFORMATION_SCHEMA.COLUMNS/);
    assert.equal(await evaluate(`document.querySelector('#schema-rows td').textContent`), 'dbo');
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
    console.log('Navigation checks passed: page split, active reload, permissions, loss recovery, missing session, load failure, and loss during transition.');
    clearTimeout(timeout);
    await new Promise(resolve => setTimeout(resolve, 50));
    app.quit();
  } catch (error) {
    console.error(error);
    clearTimeout(timeout);
    app.exit(1);
  }
});
