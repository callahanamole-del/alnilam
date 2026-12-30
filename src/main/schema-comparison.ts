import type { SchemaColumn, SchemaDocument, SchemaTable, SchemaDifference, SchemaTableDifference, SchemaIndex, SchemaForeignKey, SchemaCheck } from '../shared/connection-api';

// Object and column IDs belong to one database, so compare logical names and metadata.
const columnProperties = {
  type_schema: 'string', data_type: 'string', is_user_defined: 'boolean',
  max_length_bytes: 'number', precision: 'number', scale: 'number',
  is_nullable: 'boolean', collation_name: 'string', is_identity: 'boolean',
  identity_seed: 'string', identity_increment: 'string', is_computed: 'boolean',
  computed_expression: 'string', is_persisted: 'boolean', default_constraint: 'string',
  default_expression: 'string', is_rowguidcol: 'boolean', is_sparse: 'boolean',
  is_hidden: 'boolean', generated_always_type_desc: 'string'
} as const;

const metadataProperties = {
  indexes: {
    object_id: 'number', index_id: 'number', name: 'string', type_desc: 'string', is_unique: 'boolean',
    is_primary_key: 'boolean', is_unique_constraint: 'boolean', is_disabled: 'boolean', filter_definition: 'string?',
    column_name: 'string?', key_ordinal: 'number?', index_column_id: 'number?', is_descending_key: 'boolean?', is_included_column: 'boolean?'
  },
  foreignKeys: {
    object_id: 'number', name: 'string', parent_object_id: 'number', referenced_object_id: 'number',
    source_schema: 'string', source_table: 'string', target_schema: 'string', target_table: 'string',
    source_column: 'string', target_column: 'string', constraint_column_id: 'number', on_delete: 'string', on_update: 'string',
    is_disabled: 'boolean', is_not_trusted: 'boolean', is_not_for_replication: 'boolean'
  },
  checks: {
    object_id: 'number', name: 'string', definition: 'string?', is_disabled: 'boolean', is_not_trusted: 'boolean', is_not_for_replication: 'boolean'
  }
} as const;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseSchemaDocument(json: string): SchemaDocument {
  const document: unknown = JSON.parse(json.replace(/^\uFEFF/, ''));
  if (!record(document) || typeof document.database !== 'string' || !document.database
    || !Array.isArray(document.tables)) throw new Error('Invalid schema document');
  const tables = new Set<string>();
  for (const table of document.tables) {
    if (!record(table) || typeof table.schema_name !== 'string' || !table.schema_name
      || typeof table.name !== 'string' || !table.name || typeof table.temporal_type !== 'string'
      || typeof table.is_memory_optimized !== 'boolean' || !Array.isArray(table.columns)) throw new Error('Invalid table');
    const key = JSON.stringify([table.schema_name, table.name]);
    if (tables.has(key)) throw new Error('Duplicate table');
    tables.add(key);
    for (const [collection, properties] of Object.entries(metadataProperties)) {
      // Older saved schemas contain only columns; missing metadata means an empty collection.
      if (table[collection] === undefined) continue;
      if (!Array.isArray(table[collection])) throw new Error('Invalid schema metadata');
      for (const item of table[collection]) {
        if (!record(item)) throw new Error('Invalid schema metadata');
        for (const [property, type] of Object.entries(properties)) {
          const value = item[property];
          if (value === null && type.endsWith('?')) continue;
          if (typeof value !== type.replace('?', '') || (typeof value === 'number' && !Number.isFinite(value))) throw new Error('Invalid schema metadata');
        }
        if (!item.name) throw new Error('Invalid metadata name');
      }
    }
    const columns = new Set<string>();
    for (const column of table.columns) {
      if (!record(column) || typeof column.name !== 'string' || !column.name
        || typeof column.data_type !== 'string' || !column.data_type
        || typeof column.type_schema !== 'string' || columns.has(column.name)) throw new Error('Invalid column');
      columns.add(column.name);
      for (const [property, type] of Object.entries(columnProperties)) {
        const value = column[property];
        if (value !== undefined && value !== null && (typeof value !== type
          || (type === 'number' && !Number.isFinite(value)))) throw new Error('Invalid column metadata');
      }
    }
  }
  return document as unknown as SchemaDocument;
}

export function createSchemaDocument(database: string, tables: SchemaTable[], columns: SchemaColumn[], indexes: SchemaIndex[] = [], foreignKeys: SchemaForeignKey[] = [], checks: SchemaCheck[] = []): SchemaDocument {
  const grouped = new Map<number, SchemaColumn[]>();
  for (const column of columns) {
    if (!grouped.has(column.object_id)) grouped.set(column.object_id, []);
    grouped.get(column.object_id)!.push(column);
  }
  return { database, tables: tables.map(table => ({ ...table, columns: grouped.get(table.object_id) || [],
    indexes: indexes.filter(index => index.object_id === table.object_id),
    foreignKeys: foreignKeys.filter(key => key.parent_object_id === table.object_id),
    checks: checks.filter(check => check.object_id === table.object_id)
  })) };
}

function compareMetadata(changes: SchemaDifference[], collection: keyof typeof metadataProperties,
  saved: { name: string }[], current: { name: string }[]) {
  const properties = Object.keys(metadataProperties[collection]).filter(property => ![
    'object_id', 'index_id', 'parent_object_id', 'referenced_object_id', 'index_column_id'
  ].includes(property)).sort();
  const group = (rows: { name: string }[]) => {
    const groups = new Map<string, string[]>();
    for (const row of rows) {
      const values = row as unknown as Record<string, unknown>;
      const normalized = JSON.stringify(Object.fromEntries(properties.map(property => [property, values[property] ?? null])));
      if (!groups.has(row.name)) groups.set(row.name, []);
      groups.get(row.name)!.push(normalized);
    }
    return new Map([...groups].map(([name, values]) => [name, JSON.stringify(values.sort().map(value => JSON.parse(value)), null, 2)]));
  };
  const before = group(saved), after = group(current);
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const savedValue = before.get(name) ?? null, currentValue = after.get(name) ?? null;
    if (savedValue !== currentValue) changes.push({ object: name,
      property: { indexes: 'index', foreignKeys: 'foreign_key', checks: 'check' }[collection], saved: savedValue, current: currentValue });
  }
}

export function compareSchemas(saved: SchemaDocument, current: SchemaDocument): SchemaTableDifference[] {
  const key = (table: SchemaTable) => JSON.stringify([table.schema_name, table.name]);
  const before = new Map(saved.tables.map(table => [key(table), table]));
  const after = new Map(current.tables.map(table => [key(table), table]));
  const differences: SchemaTableDifference[] = [];
  for (const tableKey of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const oldTable = before.get(tableKey), newTable = after.get(tableKey);
    const table = newTable || oldTable!;
    const changes: SchemaDifference[] = [];
    const status = !oldTable ? 'added' : !newTable ? 'removed' : 'changed';
    if (oldTable && newTable) {
      for (const property of ['temporal_type', 'is_memory_optimized'] as const) {
        if (oldTable[property] !== newTable[property]) changes.push({ property, saved: oldTable[property], current: newTable[property] });
      }
    }
    const oldColumns = new Map((oldTable?.columns || []).map(column => [column.name, column]));
    const newColumns = new Map((newTable?.columns || []).map(column => [column.name, column]));
    for (const name of [...new Set([...oldColumns.keys(), ...newColumns.keys()])].sort()) {
      const oldColumn = oldColumns.get(name), newColumn = newColumns.get(name);
      if (!oldColumn || !newColumn) {
        changes.push({ column: name, property: 'column', saved: oldColumn ? oldColumn.data_type : null, current: newColumn ? newColumn.data_type : null });
        continue;
      }
      for (const property of Object.keys(columnProperties) as (keyof typeof columnProperties)[]) {
        const savedValue = oldColumn[property] ?? null, currentValue = newColumn[property] ?? null;
        if (savedValue !== currentValue) changes.push({ column: name, property, saved: savedValue, current: currentValue });
      }
    }
    // Detect actual order changes without comparing database-specific column IDs.
    if (oldTable && newTable) {
      const common = oldTable.columns.filter(column => newColumns.has(column.name)).map(column => column.name);
      const currentOrder = newTable.columns.filter(column => oldColumns.has(column.name)).map(column => column.name);
      if (JSON.stringify(common) !== JSON.stringify(currentOrder)) changes.push({ property: 'column_order', saved: JSON.stringify(common), current: JSON.stringify(currentOrder) });
    }
    for (const collection of ['indexes', 'foreignKeys', 'checks'] as const) {
      compareMetadata(changes, collection, oldTable?.[collection] || [], newTable?.[collection] || []);
    }
    if (status !== 'changed' || changes.length) differences.push({ schema_name: table.schema_name, name: table.name, status, changes });
  }
  return differences;
}
