const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
require('../dist/main/main');
const timeout = setTimeout(() => { console.error('Desktop smoke timed out'); app.exit(1); }, 20000);
app.whenReady().then(async () => {
  try {
    const window = BrowserWindow.getAllWindows()[0];
    await new Promise(resolve => window.webContents.once('did-finish-load', resolve));
    await new Promise(resolve => setTimeout(resolve, 500));
    const result = await window.webContents.executeJavaScript(`(() => {
      for (const id of ['server', 'username', 'password']) document.getElementById(id).value = '';
      document.getElementById('server').dispatchEvent(new Event('input'));
      document.getElementById('connection-form').requestSubmit();
      return { inputs: document.querySelectorAll('input:not([type="checkbox"])').length,
        bridge: typeof window.connection.connect,
        actionsSections: document.querySelectorAll('#actions-view').length,
        formVisible: !document.getElementById('connection-view').hidden,
        status: document.getElementById('status').textContent,
        enabled: !document.getElementById('fields').disabled };
    })()`);
    assert.equal(result.inputs, 3); assert.equal(result.bridge, 'function');
    assert.equal(result.actionsSections, 0); assert.equal(result.formVisible, true);
    assert.equal(result.enabled, true); assert.equal(result.status, 'Complete the required fields.');
    console.log('Desktop smoke passed:', result);
    clearTimeout(timeout); app.quit();
  } catch (e) { console.error(e); clearTimeout(timeout); app.exit(1); }
});
