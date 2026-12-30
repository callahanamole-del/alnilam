const { app, BrowserWindow, ipcMain, safeStorage, dialog } = require('electron');
const { writeFile, readFile } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const sql = require('mssql');
const { ProfileStore } = require('./profile-store');
const { Connection } = require('./connection');
const { parseSchemaDocument, createSchemaDocument, compareSchemas } = require('./schema-comparison');
let window, connection, session = null, notice = null, quitting = false;
const page = path.join(__dirname, '../renderer/index.html');
const pageURL = pathToFileURL(page).href;
const actionsPage = path.join(__dirname, '../renderer/actions-view.html');
const actionsURL = pathToFileURL(actionsPage).href;
function currentSession() { return connection?.active && session ? { serverName: session.serverName, username: session.username } : null; }
function returnToForm(message) {
  session = null;
  notice = message;
  if (!window || window.isDestroyed() || quitting) return;
  if (window.webContents.getURL() === pageURL && !window.webContents.isLoading()) {
    send('connection:lost', { message });
  } else {
    void window.loadFile(page).catch(() => {});
  }
}
async function openActions() {
  if (!currentSession() || quitting || window.isDestroyed()) return;
  try { await window.loadFile(actionsPage); }
  catch {
    if (quitting || window.isDestroyed()) return;
    if (!currentSession()) return;
    const pool = connection.active;
    connection.active = null;
    session = null;
    await connection.closePool(pool);
    returnToForm('Could not open Actions View. Select Connect to try again.');
  }
}
function send(channel, data) { if (window && !window.isDestroyed()) window.webContents.send(channel, data); }
function trusted(event, url = pageURL) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== url) throw new Error('Unauthorized request');
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });
  app.whenReady().then(() => {
    const crypto = {
      available: async () => {
        if (safeStorage.isAsyncEncryptionAvailable) return safeStorage.isAsyncEncryptionAvailable();
        return safeStorage.isEncryptionAvailable();
      },
      encrypt: async text => safeStorage.encryptStringAsync ? safeStorage.encryptStringAsync(text) : safeStorage.encryptString(text),
      decrypt: async bytes => safeStorage.decryptStringAsync ? (await safeStorage.decryptStringAsync(bytes)).result : safeStorage.decryptString(bytes)
    };
    connection = new Connection({ store: new ProfileStore(app.getPath('userData'), crypto), createPool: config => new sql.ConnectionPool(config),
      onLost: result => returnToForm(result.message), onProgress: text => send('connection:progress', text) });
    ipcMain.handle('connection:load', async event => {
      trusted(event);
      const result = await connection.loadSavedProfile();
      const message = notice;
      notice = null;
      return { ...result, notice: message };
    });
    ipcMain.handle('connection:connect', async (event, request) => {
      trusted(event);
      const result = await connection.connect(request);
      if (result.ok && connection.active) { session = result.connection; notice = null; }
      return result;
    });
    ipcMain.handle('actions:open', event => {
      trusted(event);
      if (!currentSession()) return { ok: false, message: notice || 'The connection is no longer active. Select Connect to try again.' };
      setImmediate(() => void openActions());
      return { ok: true };
    });
    ipcMain.handle('actions:state', event => {
      trusted(event, actionsURL);
      const active = currentSession();
      if (!active) setImmediate(() => returnToForm(notice || 'The SQL Server connection is no longer active. Select Connect to try again.'));
      return { connection: active };
    });
    ipcMain.handle('actions:databases', event => {
      trusted(event, actionsURL);
      return connection.listDatabases();
    });
    ipcMain.handle('actions:read-schema', (event, database) => {
      trusted(event, actionsURL);
      return connection.readSchema(database);
    });
    ipcMain.handle('actions:save-schema', async (event, json) => {
      trusted(event, actionsURL);
      let schema;
      try {
        if (typeof json !== 'string') throw new Error('Invalid schema');
        schema = parseSchemaDocument(json);
        if (!schema || typeof schema.database !== 'string' || !schema.database || schema.database.length > 128
          || !Array.isArray(schema.tables) || !schema.tables.every(table => table && Array.isArray(table.columns))) throw new Error('Invalid schema');
      } catch { return { ok: false, message: 'Read a schema before saving.' }; }
      try {
        const filename = `schema-${schema.database.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')}.json`;
        const { canceled, filePath } = await dialog.showSaveDialog(window, {
          title: 'Save schema',
          defaultPath: filename,
          filters: [{ name: 'JSON schema', extensions: ['json'] }]
        });
        if (canceled || !filePath) return { ok: true, canceled: true };
        await writeFile(filePath, JSON.stringify(schema, null, 2) + '\n', 'utf8');
        return { ok: true, canceled: false, filePath };
      } catch { return { ok: false, message: 'Unable to save schema. Check the folder permissions and try again.' }; }
    });
    ipcMain.handle('actions:compare-schema', async (event, database) => {
      trusted(event, actionsURL);
      if (typeof database !== 'string' || !database || database.length > 128) return { ok: false, message: 'Select a valid database.' };
      const pool = connection.active;
      if (!pool) return { ok: false, message: 'Reconnect before comparing schemas.' };
      let filePath, json;
      try {
        const selected = await dialog.showOpenDialog(window, {
          title: 'Select saved schema', properties: ['openFile'],
          filters: [{ name: 'JSON schema', extensions: ['json'] }]
        });
        if (selected.canceled || !selected.filePaths.length) return { ok: true, canceled: true };
        filePath = selected.filePaths[0];
        json = await readFile(filePath, 'utf8');
      } catch { return { ok: false, message: 'Unable to open the schema file. Check access to the file and try again.' }; }
      let saved;
      try { saved = parseSchemaDocument(json); }
      catch { return { ok: false, message: 'Invalid schema JSON. Select a file created with Save schema.' }; }
      if (connection.active !== pool) return { ok: false, message: 'The connection changed. Reconnect and try again.' };
      const result = await connection.readSchema(database);
      if (!result.ok) return result;
      const currentSchema = createSchemaDocument(database, result.tables, result.columns, result.indexes, result.foreignKeys, result.checks);
      return { ok: true, canceled: false, fileName: path.basename(filePath), savedDatabase: saved.database,
        currentSchema, differences: compareSchemas(saved, currentSchema) };
    });
    ipcMain.handle('actions:disconnect', async event => {
      trusted(event, actionsURL);
      session = null;
      await connection.disconnect();
      setImmediate(() => returnToForm(null));
      return { ok: true };
    });
    window = new BrowserWindow({ width: 960, height: 720, minWidth: 800, minHeight: 600, backgroundColor: '#1e1e1e', title: 'AmTools · SQL Server', autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, '../preload/preload.js'), nodeIntegration: false, contextIsolation: true, sandbox: true } });
    window.setMenu(null);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('did-finish-load', () => {
      if (window.webContents.getURL() === actionsURL && !currentSession()) returnToForm(notice || 'The SQL Server connection is no longer active. Select Connect to try again.');
    });
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.loadFile(page);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault(); quitting = true;
    const timer = setTimeout(() => app.exit(), 3000);
    Promise.resolve(connection?.shutdown()).finally(() => { clearTimeout(timer); app.exit(); });
  });
}
