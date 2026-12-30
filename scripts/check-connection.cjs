// Run with Electron. Supply AMTOOLS_SQL_PASSWORD via the environment, never arguments.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
if (!process.env.AMTOOLS_SQL_PASSWORD) {
  console.error('Set AMTOOLS_SQL_PASSWORD before running the live connection check.');
  app.exit(1);
} else {
  require('../dist/main/main');
  const timeout = setTimeout(() => { console.error('Live connection check timed out. Close other AmTools windows and retry.'); app.exit(1); }, 25000);
  app.whenReady().then(async () => {
    try {
      const window = BrowserWindow.getAllWindows()[0];
      await new Promise(resolve => window.webContents.once('did-finish-load', resolve));
      while (await window.webContents.executeJavaScript(`document.getElementById('fields').disabled`)) await new Promise(resolve => setTimeout(resolve, 50));
      const input = {
        serverName: process.env.AMTOOLS_SQL_SERVER || '.',
        username: process.env.AMTOOLS_SQL_USER || 'sa',
        password: process.env.AMTOOLS_SQL_PASSWORD,
        trustServerCertificate: process.env.AMTOOLS_SQL_TRUST_CERTIFICATE === 'true'
      };
      await window.webContents.executeJavaScript(`(() => {
        const input = ${JSON.stringify(input)};
        const $ = id => document.getElementById(id);
        $('server').value = input.serverName;
        $('username').value = input.username;
        $('password').value = input.password;
        $('trust-certificate').checked = input.trustServerCertificate;
        $('connection-form').requestSubmit();
      })()`);
      const deadline = Date.now() + 20000;
      let connected = false;
      while (Date.now() < deadline) {
        if (window.webContents.getURL().endsWith('/actions-view.html') && !window.webContents.isLoading()) {
          connected = await window.webContents.executeJavaScript(`document.getElementById('connection-summary')?.textContent.length > 0`);
          if (connected) break;
        } else if (!window.webContents.isLoading()) {
          const error = await window.webContents.executeJavaScript(`document.getElementById('status')?.classList.contains('error') ? document.getElementById('status').textContent : null`);
          if (error) throw new Error(error);
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.equal(connected, true, 'Actions page did not open');
      const result = await window.webContents.executeJavaScript(`(async () => ({
        session: await window.connection.getActiveSession(),
        disabledActions: document.querySelectorAll('#actions-view button:disabled').length,
        passwordInputs: document.querySelectorAll('input[type="password"]').length
      }))()`);
      assert.equal(result.disabledActions, 2);
      assert.equal(result.passwordInputs, 0);
      assert.equal(result.session.connection.username, input.username);
      console.log('Live SQL connection passed: authenticated through Connect and loaded Actions View with the active session.');
      clearTimeout(timeout);
      app.quit();
    } catch (error) {
      console.error('Live SQL connection check failed:', error.message);
      clearTimeout(timeout);
      app.exit(1);
    }
  });
}
