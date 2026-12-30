const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseSchemaDocument, createSchemaDocument, compareSchemas } = require('../dist/main/schema-comparison');
const metadata = require('./fixtures/schema-metadata.json');

function schemaWithMetadata() {
  const document = schema();
  return createSchemaDocument(document.database, document.tables, document.tables[0].columns,
    structuredClone(metadata.indexes), structuredClone(metadata.foreignKeys), structuredClone(metadata.checks));
}

function schema() {
  return createSchemaDocument('Sample', [
    { object_id: 1, schema_name: 'dbo', name: 'Items', temporal_type: 'NON_TEMPORAL_TABLE', is_memory_optimized: false }
  ], [
    { object_id: 1, column_id: 1, name: 'Id', type_schema: 'sys', data_type: 'int', is_nullable: false, is_identity: true },
    { object_id: 1, column_id: 2, name: 'Name', type_schema: 'sys', data_type: 'nvarchar', max_length_bytes: 100, is_nullable: true }
  ]);
}

test('matches logical names across databases and ignores local IDs and JSON property order', () => {
  const saved = schema(), current = schema();
  current.database = 'AnotherDatabase';
  current.tables[0].object_id = 88;
  for (const column of current.tables[0].columns) { column.object_id = 88; column.column_id += 20; }
  current.tables[0].columns[0] = Object.fromEntries(Object.entries(current.tables[0].columns[0]).reverse());
  assert.deepEqual(compareSchemas(saved, current), []);
});

test('reports added and removed tables, including empty tables, and distinguishes schemas', () => {
  const saved = schema(), current = schema();
  current.tables[0].schema_name = 'archive';
  current.tables.push({ ...current.tables[0], schema_name: 'dbo', name: 'Empty', columns: [] });
  const changes = compareSchemas(saved, current);
  assert.deepEqual(changes.map(table => [table.schema_name, table.name, table.status]), [
    ['archive', 'Items', 'added'], ['dbo', 'Empty', 'added'], ['dbo', 'Items', 'removed']
  ]);
});

test('reports column additions, removals and changed type, length, nullability and expressions', () => {
  const saved = schema(), current = schema();
  current.tables[0].columns.shift();
  Object.assign(current.tables[0].columns[0], {
    data_type: 'varchar', max_length_bytes: 200, is_nullable: false,
    default_expression: "('test')", computed_expression: '[Id] + 1'
  });
  current.tables[0].columns.push({ name: 'Created', data_type: 'datetime2', type_schema: 'sys' });
  const changes = compareSchemas(saved, current);
  assert.equal(changes[0].status, 'changed');
  assert.deepEqual(changes[0].changes.find(change => change.column === 'Id'), { column: 'Id', property: 'column', saved: 'int', current: null });
  assert.deepEqual(changes[0].changes.find(change => change.column === 'Created'), { column: 'Created', property: 'column', saved: null, current: 'datetime2' });
  assert.deepEqual(changes[0].changes.filter(change => change.column === 'Name').map(change => change.property),
    ['data_type', 'max_length_bytes', 'is_nullable', 'computed_expression', 'default_expression']);
});

test('compares table properties and actual column order without mistaking additions for reordering', () => {
  const saved = schema(), current = schema();
  current.tables[0].is_memory_optimized = true;
  current.tables[0].temporal_type = 'SYSTEM_VERSIONED_TEMPORAL_TABLE';
  current.tables[0].columns.reverse();
  assert.deepEqual(compareSchemas(saved, current)[0].changes.map(change => change.property),
    ['temporal_type', 'is_memory_optimized', 'column_order']);
  const added = schema();
  added.tables[0].columns.unshift({ name: 'New', data_type: 'int', type_schema: 'sys' });
  assert.deepEqual(compareSchemas(saved, added)[0].changes.map(change => change.property), ['column']);
});

test('table names containing dots do not collide and table ordering does not affect comparisons', () => {
  const saved = schema();
  saved.tables[0].schema_name = 'a.b'; saved.tables[0].name = 'c';
  saved.tables.push({ ...saved.tables[0], schema_name: 'a', name: 'b.c', columns: [] });
  const current = structuredClone(saved);
  current.tables.reverse();
  assert.deepEqual(compareSchemas(saved, current), []);
  current.tables[0].is_memory_optimized = true;
  assert.equal(compareSchemas(saved, current).length, 1);
});

test('accepts saved schema JSON and BOM, rejects malformed schemas and duplicate names', () => {
  assert.deepEqual(parseSchemaDocument('\uFEFF' + JSON.stringify(schema())), schema());
  const duplicateTable = schema(); duplicateTable.tables.push(duplicateTable.tables[0]);
  const duplicateColumn = schema(); duplicateColumn.tables[0].columns.push(duplicateColumn.tables[0].columns[0]);
  const badMetadata = schema(); badMetadata.tables[0].columns[0].is_nullable = 'false';
  for (const value of [null, [], {}, { database: 'Sample', tables: [{}] }, duplicateTable, duplicateColumn, badMetadata]) {
    assert.throws(() => parseSchemaDocument(JSON.stringify(value)));
  }
  assert.throws(() => parseSchemaDocument('{broken'));
});

test('saves all metadata under its owning table and round-trips through JSON validation', () => {
  const document = schemaWithMetadata();
  assert.deepEqual(document.tables[0].indexes, metadata.indexes);
  assert.deepEqual(document.tables[0].foreignKeys, metadata.foreignKeys);
  assert.deepEqual(document.tables[0].checks, metadata.checks);
  assert.deepEqual(parseSchemaDocument(JSON.stringify(document)), document);
  const otherTable = { ...document.tables[0], object_id: 22, name: 'Other' };
  const grouped = createSchemaDocument('Sample', [otherTable], [], metadata.indexes, metadata.foreignKeys, metadata.checks);
  assert.deepEqual(grouped.tables[0], { ...otherTable, columns: [], indexes: [], foreignKeys: [], checks: [] });
});

test('metadata comparison ignores database IDs, row order and JSON key order', () => {
  const saved = schemaWithMetadata(), current = structuredClone(saved);
  for (const collection of ['indexes', 'foreignKeys', 'checks']) {
    current.tables[0][collection].reverse();
    current.tables[0][collection] = current.tables[0][collection].map(row => Object.fromEntries(
      Object.entries(row).reverse().map(([property, value]) => [property,
        ['object_id', 'index_id', 'parent_object_id', 'referenced_object_id', 'index_column_id'].includes(property) ? value + 100 : value])));
  }
  assert.deepEqual(compareSchemas(saved, current), []);
});

test('detects changes to index columns, sort order, included columns, flags and filters', () => {
  for (const [property, value] of Object.entries({ column_name: 'Other', key_ordinal: 2, is_descending_key: true,
    is_included_column: true, is_unique: false, is_primary_key: true, is_unique_constraint: true,
    is_disabled: true, filter_definition: null, type_desc: 'CLUSTERED' })) {
    const saved = schemaWithMetadata(), current = structuredClone(saved);
    current.tables[0].indexes[0][property] = value;
    const [table] = compareSchemas(saved, current);
    assert.equal(table.changes.length, 1, property);
    assert.equal(table.changes[0].property, 'index');
    assert.equal(table.changes[0].object, 'IX_Items');
  }
});

test('detects foreign key mappings, ordering, actions and trust/replication flags and check definitions', () => {
  for (const [collection, values, expected] of [
    ['foreignKeys', { target_schema: 'archive', target_table: 'Other', source_column: 'OtherId', target_column: 'OtherId',
      constraint_column_id: 2, on_delete: 'CASCADE', on_update: 'SET_NULL', is_disabled: true, is_not_trusted: true, is_not_for_replication: true }, 'foreign_key'],
    ['checks', { definition: '([Id]>(10))', is_disabled: true, is_not_trusted: true, is_not_for_replication: true }, 'check']
  ]) {
    for (const [property, value] of Object.entries(values)) {
      const saved = schemaWithMetadata(), current = structuredClone(saved);
      current.tables[0][collection][0][property] = value;
      assert.equal(compareSchemas(saved, current)[0].changes[0].property, expected, property);
    }
  }
});

test('reports metadata additions and removals, including on added/removed tables and legacy files', () => {
  const full = schemaWithMetadata(), empty = schema();
  for (const collection of ['indexes', 'foreignKeys', 'checks']) delete empty.tables[0][collection];
  const legacy = parseSchemaDocument(JSON.stringify(empty));
  assert.deepEqual(compareSchemas(legacy, full)[0].changes.map(change => [change.property, change.saved]),
    [['index', null], ['foreign_key', null], ['check', null]]);
  assert.ok(compareSchemas(full, legacy)[0].changes.every(change => change.current === null));
  assert.equal(compareSchemas({ database: 'Empty', tables: [] }, full)[0].changes.filter(change => change.object).length, 3);
  assert.equal(compareSchemas(full, { database: 'Empty', tables: [] })[0].changes.filter(change => change.object).length, 3);
});

test('rejects malformed metadata arrays and values in saved schemas', () => {
  for (const collection of ['indexes', 'foreignKeys', 'checks']) {
    for (const invalid of [null, {}, [null], [{ name: 'Incomplete' }]]) {
      const document = schemaWithMetadata();
      document.tables[0][collection] = invalid;
      assert.throws(() => parseSchemaDocument(JSON.stringify(document)));
    }
    const document = schemaWithMetadata();
    document.tables[0][collection][0].is_disabled = 'false';
    assert.throws(() => parseSchemaDocument(JSON.stringify(document)));
  }
});
