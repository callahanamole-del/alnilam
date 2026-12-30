const messages = {
  VALIDATION_ERROR: 'Enter a valid server (localhost, ., or SERVER\\INSTANCE), username, and password. Custom ports and connection strings are not supported.',
  AUTH_FAILED: 'SQL Server rejected the credentials. Check your username and password.',
  CONNECTION_FAILED: 'Cannot reach SQL Server. Check the server name, TCP/IP, and network access.',
  CONNECTION_TIMEOUT: 'The connection timed out. Check the server and try again.',
  CERTIFICATE_ERROR: 'SQL Server certificate could not be verified. For a known development server, select Trust server certificate; otherwise configure a trusted certificate.',
  STORAGE_UNAVAILABLE: 'Secure credential storage is unavailable. Try again after signing into Windows.',
  SAVE_FAILED: 'The connection could not be saved. Check access to your application data folder.',
  BUSY: 'A connection attempt is already running.',
  CONNECTION_LOST: 'The SQL Server connection was lost. Select Connect to try again.',
  UNEXPECTED_ERROR: 'Unable to connect. Please try again.'
};
const failure = code => ({ ok: false, code, message: messages[code] || messages.UNEXPECTED_ERROR });
function errorCode(error) {
  const codes = [];
  let e = error;
  for (let i = 0; e && i < 5; i++, e = e.originalError || e.cause) codes.push(String(e.code || ''), String(e.message || ''));
  const text = codes.join(' ');
  if (/CERT|certificate|self.signed|unable to verify/i.test(text)) return 'CERTIFICATE_ERROR';
  if (/ELOGIN/.test(text)) return 'AUTH_FAILED';
  if (/ETIMEOUT|ETIMEDOUT/.test(text)) return 'CONNECTION_TIMEOUT';
  return 'CONNECTION_FAILED';
}
function normalize(request) {
  if (!request || !['serverName', 'username', 'password'].every(k => typeof request[k] === 'string')) return null;
  if (request.trustServerCertificate !== undefined && typeof request.trustServerCertificate !== 'boolean') return null;
  const serverName = request.serverName.trim().replace(/^(\.|\(local\))(?=\\|$)/i, 'localhost'), username = request.username.trim();
  if (!serverName || serverName.length > 255 || !username || username.length > 128 || request.password.length > 4096) return null;
  if (!/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*(?:\\[a-zA-Z0-9_$-]+)?$/.test(serverName)) return null;
  return { serverName, username, password: request.password, ...(request.trustServerCertificate === true ? { trustServerCertificate: true } : {}) };
}
class Connection {

  constructor({ store, createPool, onLost = () => { }, onProgress = () => { } }) {
    Object.assign(this, { store, createPool, onLost, onProgress });
    this.busy = false;
    this.stopped = false;
    this.active = null;
    this.candidate = null;
  }

  async loadSavedProfile() {
    try {
      const p = await this.store.read();
      if (!p) return { profile: null, warning: null };
      let usable = false;
      try { usable = Boolean(await this.store.decrypt(p)); } catch { }
      return { profile: { serverName: p.serverName, username: p.username, hasSavedPassword: usable, ...(p.trustServerCertificate === true ? { trustServerCertificate: true } : {}) }, warning: usable ? null : 'Saved password is unavailable. Enter your password again.' };
    } catch { return { profile: null, warning: 'Saved connection could not be read. Enter your credentials again.' }; }
  }

  async closePool(pool) { if (pool) await Promise.resolve().then(() => pool.close()).catch(() => { }); }

  async listDatabases() {
    const pool = this.active;
    if (!pool) return failure('CONNECTION_LOST');
    try {
      const result = await pool.request().query("SELECT name FROM sys.databases WHERE state = 0 AND HAS_DBACCESS(name) = 1 ORDER BY name;");
      if (this.active !== pool) return failure('CONNECTION_LOST');
      return { ok: true, databases: result.recordset.map(row => row.name) };
    } catch { return { ok: false, message: 'Unable to list databases. Check your database permissions and try reconnecting.' }; }
  }

  async readSchema(database) {
    if (typeof database !== 'string' || !database || database.length > 128) return { ok: false, message: 'Select a valid database.' };
    const pool = this.active;
    if (!pool) return failure('CONNECTION_LOST');
    try {
      const identifier = '[' + database.replace(/\]/g, ']]') + ']';
      const TABLES = `
          USE ${identifier};
          SELECT t.object_id, s.name AS schema_name, t.name,
          t.temporal_type_desc AS temporal_type, t.is_memory_optimized
          FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
          WHERE t.is_ms_shipped = 0 ORDER BY s.name, t.name
      `;
      const tables = (await pool.request().query(TABLES)).recordset;
      if (this.active !== pool)
        return failure('CONNECTION_LOST');
      return {
        ok: true,
        tables: tables
      };
    } catch (ex) {
      console.error(ex);
      return {
        ok: false,
        message: 'Unable to read schema. Check access to the selected database and try again.'
      };
    }
  }

  async disconnect() {
    const pool = this.active;
    this.active = null;
    await this.closePool(pool);
  }

  async connect(request) {
    if (this.busy) return failure('BUSY');
    if (this.stopped) return failure('CONNECTION_LOST');
    this.busy = true;
    let pool, failed = false, phase = 'connect';
    try {
      const values = normalize(request);
      if (!values) return failure('VALIDATION_ERROR');
      let password = values.password;
      if (!password) {
        try {
          const saved = await this.store.read();
          if (saved && saved.serverName === values.serverName && saved.username === values.username) password = await this.store.decrypt(saved);
        } catch { }
      }
      if (!password) return failure('VALIDATION_ERROR');
      await this.closePool(this.active);
      this.active = null;
      const [server, instanceName] = values.serverName.split('\\');
      pool = this.createPool({
        server, user: values.username, password,
        ...(instanceName ? {} : { port: 1433 }), connectionTimeout: 15000,
        pool: { max: 1, min: 0, idleTimeoutMillis: 30000 },
        options: { encrypt: true, trustServerCertificate: values.trustServerCertificate === true, ...(instanceName ? { instanceName } : {}) }
      });
      this.candidate = pool;
      pool.on('error', () => {
        failed = true;
        if (this.active === pool) {
          this.active = null;
          void this.closePool(pool);
          if (!this.stopped) this.onLost(failure('CONNECTION_LOST'));
        }
      });
      this.onProgress('Connecting...');
      await pool.connect();
      if (failed || this.stopped) return failure('CONNECTION_LOST');
      phase = 'save';
      this.onProgress('Saving...');
      const identity = { serverName: values.serverName, username: values.username, ...(values.trustServerCertificate ? { trustServerCertificate: true } : {}) };
      await this.store.save(identity, password, () => !failed && !this.stopped);
      if (failed || this.stopped) return failure('CONNECTION_LOST');
      this.active = pool;
      return { ok: true, connection: identity };
    } catch (e) {
      return failure(e.code === 'STORAGE_UNAVAILABLE' || e.code === 'CONNECTION_LOST' ? e.code : phase === 'save' ? 'SAVE_FAILED' : errorCode(e));
    } finally {
      if (pool !== this.active) await this.closePool(pool);
      this.candidate = null;
      this.busy = false;
    }
  }

  async shutdown() {
    this.stopped = true;
    await Promise.all([this.closePool(this.active), this.closePool(this.candidate)]);
    this.active = null;
  }

}
module.exports = { Connection, normalize };
