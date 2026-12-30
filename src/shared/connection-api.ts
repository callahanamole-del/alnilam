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

 

export interface ConnectionAPI {
  openActions(): Promise<Result>;
  getActiveSession(): Promise<{ connection: ConnectionIdentity | null }>;
  listDatabases(): Promise<Result<{ databases: string[] }>>;
  readSchema(database: string): Promise<Result<{ tables: any }>>;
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
