const fs = require('node:fs/promises');
const path = require('node:path');

async function copyAssets() {
  const source = path.join(__dirname, '../src/renderer');
  const destination = path.join(__dirname, '../dist/renderer');
  await fs.mkdir(destination, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (entry.isFile() && /\.(html|css)$/.test(entry.name)) {
      await fs.copyFile(path.join(source, entry.name), path.join(destination, entry.name));
    }
  }
}

copyAssets().catch(error => { console.error(error); process.exitCode = 1; });
