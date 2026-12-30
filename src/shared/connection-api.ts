export interface ConnectionIdentity {
  serverName: string;
  username: string;
  trustServerCertificate?: boolean;
}

export interface ConnectionRequest extends ConnectionIdentity {
  password: string;
}

export interface SavedProfile extends ConnectionIdentity {
  hasSavedPassword: boolean;
}

export interface Failure {
  ok: false;
  code?: string;
  message: string;
}

export type Result<T = object> = ({ ok: true } & T) | Failure;

export interface SchemaTable {
  object_id: number;
  schema_name: string;
  name: string;
  temporal_type: string;
  is_memory_optimized: boolean;
}

export interface SchemaColumn {
  object_id: number;
  column_id: number;
  name: string;
  type_schema: string;
  data_type: string;
  is_user_defined: boolean;
  max_length_bytes: number;
  precision: number;
  scale: number;
  is_nullable: boolean;
  collation_name: string | null;
  is_identity: boolean;
  identity_seed: string | null;
  identity_increment: string | null;
  is_computed: boolean;
  computed_expression: string | null;
  is_persisted: boolean | null;
  default_constraint: string | null;
  default_expression: string | null;
  is_rowguidcol: boolean;
  is_sparse: boolean;
  is_hidden: boolean;
  generated_always_type_desc: string;
}

export interface SchemaIndex {
  object_id: number;
  index_id: number;
  name: string;
  type_desc: string;
  is_unique: boolean;
  is_primary_key: boolean;
  is_unique_constraint: boolean;
  is_disabled: boolean;
  filter_definition: string | null;
  column_name: string | null;
  key_ordinal: number | null;
  index_column_id: number | null;
  is_descending_key: boolean | null;
  is_included_column: boolean | null;
}

export interface SchemaForeignKey {
  object_id: number;
  name: string;
  parent_object_id: number;
  referenced_object_id: number;
  source_schema: string;
  source_table: string;
  target_schema: string;
  target_table: string;
  source_column: string;
  target_column: string;
  constraint_column_id: number;
  on_delete: string;
  on_update: string;
  is_disabled: boolean;
  is_not_trusted: boolean;
  is_not_for_replication: boolean;
}

export interface SchemaCheck {
  object_id: number;
  name: string;
  definition: string | null;
  is_disabled: boolean;
  is_not_trusted: boolean;
  is_not_for_replication: boolean;
}

export interface SchemaDocument {
  database: string;
  tables: (SchemaTable & { columns: SchemaColumn[]; indexes?: SchemaIndex[]; foreignKeys?: SchemaForeignKey[]; checks?: SchemaCheck[] })[];
}

export interface SchemaDifference {
  column?: string;
  object?: string;
  property: string;
  saved: string | number | boolean | null;
  current: string | number | boolean | null;
}

export interface SchemaTableDifference {
  schema_name: string;
  name: string;
  status: 'added' | 'removed' | 'changed';
  changes: SchemaDifference[];
}

export type SchemaComparisonResult = { canceled: true } | {
  canceled: false;
  fileName: string;
  savedDatabase: string;
  currentSchema: SchemaDocument;
  differences: SchemaTableDifference[];
};

export interface ConnectionAPI {
  openActions(): Promise<Result>;
  getActiveSession(): Promise<{ connection: ConnectionIdentity | null }>;
  listDatabases(): Promise<Result<{ databases: string[] }>>;
  readSchema(database: string): Promise<Result<{ tables: SchemaTable[]; columns: SchemaColumn[]; indexes: SchemaIndex[]; foreignKeys: SchemaForeignKey[]; checks: SchemaCheck[] }>>;
  saveSchema(json: string): Promise<Result<{ canceled: boolean; filePath?: string }>>;
  compareSchema(database: string): Promise<Result<SchemaComparisonResult>>;
  disconnect(): Promise<{ ok: true }>;
  loadSavedProfile(): Promise<{
    profile: SavedProfile | null;
    warning: string | null;
    notice: string | null;
  }>;
  connect(request: ConnectionRequest): Promise<Result<{ connection: ConnectionIdentity }>>;
  onConnectionLost(listener: (result: Failure) => void): () => void;
  onProgress(listener: (text: string) => void): () => void;
}
