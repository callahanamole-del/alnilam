type SchemaTable = import('../shared/connection-api').SchemaTable;
type SchemaColumn = import('../shared/connection-api').SchemaColumn;
type SchemaIndex = import('../shared/connection-api').SchemaIndex;
type SchemaForeignKey = import('../shared/connection-api').SchemaForeignKey;
type SchemaCheck = import('../shared/connection-api').SchemaCheck;
type SchemaTableWithColumns = SchemaDocument['tables'][number];
type SchemaDocument = import('../shared/connection-api').SchemaDocument;
type SchemaTableDifference = import('../shared/connection-api').SchemaTableDifference;

let reading = false, disconnecting = false, saving = false, comparing = false;
let schemaToSave: string | null = null;
/// Disable inputs when reading is changed.
function updateControls() {
  const busy = reading || saving || comparing || disconnecting;
  $('database').disabled = busy || !$('database').value;
  $('read-schema').disabled = busy || !$('database').value;
  $('compare-schema').disabled = busy || !$('database').value;
  $('save-schema').hidden = schemaToSave === null;
  $('save-schema').disabled = busy;
  $('disconnect').disabled = saving || comparing || disconnecting;
}
/// When database is changed.
$('database').addEventListener('change', () => {
  schemaToSave = null;
  clearComparison();
  $('schema-results').hidden = true;
  $('schema-cards').replaceChildren();
  setStatus('');
  updateControls();
});
$('read-schema').addEventListener('click', async () => {
  if (reading || saving || comparing || disconnecting || !$('database').value) return;
  const database = $('database').value;
  reading = true;
  schemaToSave = null;
  clearComparison();
  updateControls();
  $('schema-results').hidden = true;
  setStatus('Reading schema...');
  try {
    const result = await window.connection.readSchema(database);
    if (disconnecting) return;
    if (!result.ok) { setStatus(result.message, true); return; }
    showCurrentSchema(JSON.parse(parseSchemaTables(database, result.tables, result.columns, result.indexes, result.foreignKeys, result.checks)) as SchemaDocument);
    setStatus(result.tables.length ? `Read ${result.tables.length} tables from ${database}.` : 'No visible tables found in this database.');
  } catch { if (!disconnecting) setStatus('Unable to read schema. Please try again.', true); }
  finally { reading = false; updateControls(); }
});
$('save-schema').addEventListener('click', async () => {
  if (!schemaToSave || reading || saving || comparing || disconnecting) return;
  saving = true;
  updateControls();
  setStatus('Saving schema...');
  try {
    const result = await window.connection.saveSchema(schemaToSave);
    if (!result.ok) { setStatus(result.message, true); return; }
    setStatus(result.canceled ? 'Save canceled.' : `Schema saved to ${result.filePath}.`);
  } catch { setStatus('Unable to save schema. Please try again.', true); }
  finally { saving = false; updateControls(); }
});
$('compare-schema').addEventListener('click', async () => {
  if (reading || saving || comparing || disconnecting || !$('database').value) return;
  comparing = true;
  clearComparison();
  updateControls();
  setStatus('Select a saved schema to compare...');
  try {
    const result = await window.connection.compareSchema($('database').value);
    if (disconnecting) return;
    if (!result.ok) { setStatus(result.message, true); return; }
    if (result.canceled) { setStatus('Comparison canceled.'); return; }
    showCurrentSchema(result.currentSchema);
    $('comparison-caption').textContent = `Comparison with ${result.fileName}`;
    $('comparison-context').textContent = `Saved database: ${result.savedDatabase}. Current database: ${result.currentSchema.database}. Changes are relative to the saved schema.`;
    $('comparison-cards').replaceChildren(...result.differences.map(createComparisonCard));
    $('comparison-results').hidden = false;
    setStatus(result.differences.length ? `Found differences in ${result.differences.length} ${result.differences.length === 1 ? 'table' : 'tables'}.` : 'No differences found. Schemas match.');
  } catch { setStatus('Unable to compare schemas. Please try again.', true); }
  finally { comparing = false; updateControls(); }
});
$('disconnect').addEventListener('click', async () => {
  if (saving || comparing || disconnecting) return;
  disconnecting = true;
  updateControls();
  setStatus('Disconnecting...');
  try { await window.connection.disconnect(); }
  catch { disconnecting = false; updateControls(); setStatus('Unable to disconnect. Please try again.', true); }
});
/// Page load.
(async () => {
  try {
    const { connection } = await window.connection.getActiveSession();
    if (!connection) return;
    $('connection-summary').textContent = `${connection.serverName} \u00b7 ${connection.username}`;
    $('actions-title').focus();
    /// Read list of databases. and set that as the value of the database select.
    const result = await window.connection.listDatabases();
    if (disconnecting) return;
    $('database').replaceChildren();
    if (!result.ok) { setStatus(result.message, true); return; }
    setOptions($('database'), result.databases);
    if (!result.databases.length) setStatus('No accessible databases found.');
    updateControls();
  } catch {
    setStatus('Unable to load databases. Disconnect and reconnect to try again.', true);
  }
})();

function clearComparison() {
  $('comparison-results').hidden = true;
  $('comparison-cards').replaceChildren();
}

function showCurrentSchema(schema: SchemaDocument) {
  $('schema-caption').textContent = `Tables in ${schema.database}`;
  $('schema-cards').replaceChildren(...schema.tables.map(createTableCard));
  $('schema-results').hidden = schema.tables.length === 0;
  schemaToSave = JSON.stringify(schema);
}

function createComparisonCard(table: SchemaTableDifference): HTMLElement {
  const card = document.createElement('details');
  card.className = `table-card comparison-card comparison-${table.status}`;
  const heading = document.createElement('summary');
  heading.className = 'table-card-heading';
  const title = document.createElement('h3');
  title.textContent = `${table.schema_name}.${table.name}`;
  const status = document.createElement('span');
  status.className = 'comparison-status';
  status.textContent = { added: 'Added in database', removed: 'Removed from database', changed: 'Changed' }[table.status];
  heading.append(title, status);
  card.append(heading);
  const changes = document.createElement('ul');
  changes.className = 'column-list';
  for (const change of table.changes) {
    const row = document.createElement('li');
    row.className = 'comparison-change';
    const label = document.createElement('p');
    label.className = 'comparison-property';
    const property = change.property === 'column'
      ? change.saved === null ? 'Added column' : 'Removed column'
      : change.property.replace(/_/g, ' ');
    label.textContent = change.column ? `${change.column} · ${property}`
      : change.object ? `${change.object} · ${change.saved === null ? 'Added' : change.current === null ? 'Removed' : 'Changed'} ${property}` : property;
    row.append(label);
    for (const [label, value] of [['Saved', change.saved], ['Current', change.current]] as const) {
      const field = document.createElement('div');
      field.className = 'comparison-value';
      const caption = document.createElement('span');
      caption.textContent = label;
      const text = document.createElement('code');
      text.textContent = value === null ? (change.property === 'column' || change.object ? 'Not present' : 'None') : String(value);
      field.append(caption, text);
      row.append(field);
    }
    changes.append(row);
  }
  if (!table.changes.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-columns';
    empty.textContent = 'This table has no visible columns.';
    card.append(empty);
  } else card.append(changes);
  return card;
}

function formatColumnType(column: SchemaColumn): string {
  const type = column.data_type;
  if (column.is_user_defined) return `${column.type_schema}.${type}`;
  if (['varchar', 'char', 'varbinary', 'binary', 'nvarchar', 'nchar'].includes(type)) {
    const length = column.max_length_bytes === -1 ? 'max'
      : column.max_length_bytes / (type.startsWith('n') ? 2 : 1);
    return `${type}(${length})`;
  }
  if (['decimal', 'numeric'].includes(type)) return `${type}(${column.precision}, ${column.scale})`;
  if (['datetime2', 'datetimeoffset', 'time'].includes(type)) return `${type}(${column.scale})`;
  if (type === 'float') return `${type}(${column.precision})`;
  return type;
}

function createTableCard(table: SchemaTableWithColumns): HTMLElement {
  const card = document.createElement('details');
  card.className = 'table-card';
  const heading = document.createElement('summary');
  heading.className = 'table-card-heading';
  const title = document.createElement('h3');
  const schema = document.createElement('span');
  schema.className = 'table-schema';
  schema.textContent = `${table.schema_name}.`;
  title.append(schema, table.name);
  const count = document.createElement('span');
  count.className = 'column-count';
  count.textContent = `${table.columns.length} ${table.columns.length === 1 ? 'column' : 'columns'}`;
  heading.append(title, count);
  const details = document.createElement('p');
  details.className = 'table-details';
  details.textContent = table.temporal_type.replace(/_/g, ' ').toLowerCase()
    + (table.is_memory_optimized ? ' · Memory optimized' : '');
  card.append(heading, details);
  if (!table.columns.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-columns';
    empty.textContent = 'No visible columns.';
    card.append(empty);
  }
  const columns = document.createElement('ul');
  columns.className = 'column-list';
  for (const column of table.columns) {
    const row = document.createElement('li');
    row.className = 'column-item';
    const name = document.createElement('span');
    name.className = 'column-name';
    name.textContent = column.name;
    const type = document.createElement('code');
    type.className = 'column-type';
    type.textContent = formatColumnType(column);
    const attributes = document.createElement('span');
    attributes.className = 'column-attributes';
    attributes.textContent = [column.is_nullable ? 'Nullable' : 'Not null',
      ...(column.is_identity ? ['Identity'] : []),
      ...(column.is_computed ? ['Computed'] : [])].join(' · ');
    row.append(name, type, attributes);
    columns.append(row);
  }
  card.append(columns);
  card.append(createMetadataSection('Indexes', table.indexes || []),
    createMetadataSection('Foreign keys', table.foreignKeys || []),
    createMetadataSection('Checks', table.checks || []));
  return card;
}

function createMetadataSection(title: string, rows: (SchemaIndex | SchemaForeignKey | SchemaCheck)[]): HTMLElement {
  const section = document.createElement('section');
  section.className = 'schema-metadata';
  const heading = document.createElement('h4');
  const grouped = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!grouped.has(row.name)) grouped.set(row.name, []);
    grouped.get(row.name)!.push(row);
  }
  heading.textContent = `${title} (${grouped.size})`;
  section.append(heading);
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'table-details';
    empty.textContent = `No ${title.toLowerCase()}.`;
    section.append(empty);
  }
  for (const [name, entries] of grouped) {
    const object = document.createElement('details');
    object.className = 'metadata-object';
    const summary = document.createElement('summary');
    summary.textContent = name;
    object.append(summary);
    for (const entry of entries) {
      const fields = document.createElement('dl');
      for (const [property, value] of Object.entries(entry)) {
        if (['name', 'object_id', 'index_id', 'parent_object_id', 'referenced_object_id', 'index_column_id'].includes(property)) continue;
        const label = document.createElement('dt');
        label.textContent = property.replace(/_/g, ' ');
        const text = document.createElement('dd');
        text.textContent = value === null ? 'None' : typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value);
        fields.append(label, text);
      }
      object.append(fields);
    }
    section.append(object);
  }
  return section;
}

function parseSchemaTables(name: string, schemaTables: SchemaTable[], schemaColumns: SchemaColumn[],
  indexes: SchemaIndex[] = [], foreignKeys: SchemaForeignKey[] = [], checks: SchemaCheck[] = []) {
  const tables = [];
  for (const x of schemaTables) {
    tables.push({
      object_id: x.object_id,
      schema_name: x.schema_name,
      name: x.name,
      temporal_type: x.temporal_type,
      is_memory_optimized: x.is_memory_optimized,
      columns: schemaColumns.filter(column => column.object_id === x.object_id),
      indexes: indexes.filter(index => index.object_id === x.object_id),
      foreignKeys: foreignKeys.filter(key => key.parent_object_id === x.object_id),
      checks: checks.filter(check => check.object_id === x.object_id)
    });
  }
  return JSON.stringify({
    database: name,
    tables: tables
  });
}
