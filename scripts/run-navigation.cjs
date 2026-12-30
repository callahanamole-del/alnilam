const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'amtools-navigation-'));
const env = { ...process.env, AMTOOLS_NAVIGATION_DATA: directory };
delete env.ELECTRON_RUN_AS_NODE;
try {
  const result = spawnSync(require('electron'), [path.join(__dirname, 'check-navigation.cjs')], {
    env, stdio: 'inherit', timeout: 40000
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  // This directory was created above; remove it only after Electron releases its files.
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
