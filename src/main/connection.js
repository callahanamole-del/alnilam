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
      const COLUMNS = `
          SELECT c.object_id, c.column_id, c.name, ts.name AS type_schema,
                 ty.name AS data_type, ty.is_user_defined, c.max_length AS max_length_bytes,
                 c.precision, c.scale, c.is_nullable, c.collation_name,
                 c.is_identity, CONVERT(nvarchar(100), ic.seed_value) AS identity_seed,
                 CONVERT(nvarchar(100), ic.increment_value) AS identity_increment,
                 c.is_computed, cc.definition AS computed_expression, cc.is_persisted,
                 dc.name AS default_constraint, dc.definition AS default_expression,
                 c.is_rowguidcol, c.is_sparse, c.is_hidden, c.generated_always_type_desc
          FROM sys.columns c
          JOIN sys.tables t ON t.object_id = c.object_id
          JOIN sys.types ty ON ty.user_type_id = c.user_type_id
          JOIN sys.schemas ts ON ts.schema_id = ty.schema_id
          LEFT JOIN sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
          LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
          LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
          WHERE t.is_ms_shipped = 0 ORDER BY c.object_id, c.column_id
      `;
      const INDEXES = `
          SELECT i.object_id, i.index_id, i.name, i.type_desc, i.is_unique,
                 i.is_primary_key, i.is_unique_constraint, i.is_disabled, i.filter_definition,
                 c.name AS column_name, x.key_ordinal, x.index_column_id,
                 x.is_descending_key, x.is_included_column
          FROM sys.indexes i
          JOIN sys.tables t ON t.object_id = i.object_id
          LEFT JOIN sys.index_columns x ON x.object_id = i.object_id AND x.index_id = i.index_id
          LEFT JOIN sys.columns c ON c.object_id = x.object_id AND c.column_id = x.column_id
          WHERE t.is_ms_shipped = 0 AND i.index_id > 0 AND i.is_hypothetical = 0
          ORDER BY i.object_id, i.index_id, x.index_column_id
      `;
      const FOREIGN_KEYS = `
          SELECT fk.object_id, fk.name, fk.parent_object_id, fk.referenced_object_id,
                 ps.name AS source_schema, pt.name AS source_table,
                 rs.name AS target_schema, rt.name AS target_table,
                 pc.name AS source_column, rc.name AS target_column, fc.constraint_column_id,
                 fk.delete_referential_action_desc AS on_delete,
                 fk.update_referential_action_desc AS on_update,
                 fk.is_disabled, fk.is_not_trusted, fk.is_not_for_replication
          FROM sys.foreign_keys fk
          JOIN sys.foreign_key_columns fc ON fc.constraint_object_id = fk.object_id
          JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
          JOIN sys.schemas ps ON ps.schema_id = pt.schema_id
          JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
          JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
          JOIN sys.columns pc ON pc.object_id = pt.object_id AND pc.column_id = fc.parent_column_id
          JOIN sys.columns rc ON rc.object_id = rt.object_id AND rc.column_id = fc.referenced_column_id
          WHERE pt.is_ms_shipped = 0
          ORDER BY fk.object_id, fc.constraint_column_id
      `;
      const CHECKS = `
          SELECT cc.parent_object_id AS object_id, cc.name, cc.definition,
                 cc.is_disabled, cc.is_not_trusted, cc.is_not_for_replication
          FROM sys.check_constraints cc
          JOIN sys.tables t ON t.object_id = cc.parent_object_id
          WHERE t.is_ms_shipped = 0 ORDER BY cc.parent_object_id, cc.name
      `;
      const { recordsets: [tables, columns, indexes, foreignKeys, checks] } = await pool.request().query(`${TABLES}; ${COLUMNS}; ${INDEXES}; ${FOREIGN_KEYS}; ${CHECKS};`);
      if (this.active !== pool)
        return failure('CONNECTION_LOST');
      return {
        ok: true,
        tables: tables,
        columns: columns,
        indexes: indexes,
        foreignKeys: foreignKeys,
        checks: checks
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
