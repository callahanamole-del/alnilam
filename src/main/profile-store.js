const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

class ProfileStore {
  constructor(directory, crypto) {
    this.directory = directory;
    this.file = path.join(directory, 'connection.json');
    this.crypto = crypto;
  }
  async read() {
    try {
      const p = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (p.version !== 1 || !['serverName', 'username', 'encryptedPassword'].every(k => typeof p[k] === 'string' && p[k].length)) throw new Error('Invalid profile');
      return p;
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw new Error('Saved connection could not be read. Enter your credentials again.');
    }
  }
  async decrypt(profile) {
    if (!await this.crypto.available()) throw new Error('Secure storage unavailable');
    return this.crypto.decrypt(Buffer.from(profile.encryptedPassword, 'base64'));
  }
  async save(values, password, canCommit = () => true) {
    if (!await this.crypto.available()) throw Object.assign(new Error(), { code: 'STORAGE_UNAVAILABLE' });
    const encryptedPassword = (await this.crypto.encrypt(password)).toString('base64');
    const temporary = path.join(this.directory, `connection.${randomUUID()}.tmp`);
    await fs.mkdir(this.directory, { recursive: true });
    try {
      const handle = await fs.open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ version: 1, ...values, encryptedPassword }), 'utf8');
        await handle.sync();
      } finally { await handle.close(); }
      if (!canCommit()) throw Object.assign(new Error(), { code: 'CONNECTION_LOST' });
      await fs.rename(temporary, this.file);
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
  }
}
module.exports = { ProfileStore };
