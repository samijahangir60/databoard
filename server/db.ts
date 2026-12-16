import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  ColumnProfile,
  DashboardState,
  DatasetQualitySummary,
  ExtractedTable,
  FormalReportConfig,
  RelationshipFinding,
  SupportedFileType,
  WorkspaceDetail,
  WorkspaceStage,
  WorkspaceSummary,
} from '../src/types/workspace.ts';

export const DATA_ROOT = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(DATA_ROOT, 'uploads');
export const DB_PATH = path.resolve(DATA_ROOT, 'insightforge.sqlite');

fs.mkdirSync(DATA_ROOT, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    file_type TEXT NOT NULL,
    file_size_bytes INTEGER NOT NULL,
    stored_file_path TEXT NOT NULL,
    stage TEXT NOT NULL DEFAULT 'extracted',
    total_rows INTEGER NOT NULL DEFAULT 0,
    total_columns INTEGER NOT NULL DEFAULT 0,
    combine_mode TEXT NOT NULL DEFAULT 'single',
    committed_headers_json TEXT NOT NULL DEFAULT '[]',
    warnings_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS extracted_tables (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    source_label TEXT NOT NULL,
    extraction_method TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 1.0,
    has_inferred_headers INTEGER NOT NULL DEFAULT 0,
    headers_json TEXT NOT NULL,
    rows_json TEXT NOT NULL,
    total_row_count INTEGER NOT NULL,
    warnings_json TEXT NOT NULL DEFAULT '[]',
    editable INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS column_profiles (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    profile_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS relationships (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    relationships_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS dashboards (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    dashboard_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    report_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
  );
`);

export function getWorkspaceTableName(workspaceId: string): string {
  const safeHex = workspaceId.replace(/[^a-zA-Z0-9]/g, '');
  if (!safeHex) {
    throw new Error('Invalid workspace identifier.');
  }
  return `ws_data_${safeHex}`;
}

export function sanitizeUploadPath(filename: string): string {
  const base = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const uniqueName = `${crypto.randomUUID()}_${base}`;
  const resolved = path.resolve(UPLOADS_DIR, uniqueName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('Resolved upload path escaped confined directory.');
  }
  return resolved;
}

export function createWorkspaceRecord(params: {
  id: string;
  name: string;
  originalFilename: string;
  fileType: SupportedFileType;
  fileSizeBytes: number;
  storedFilePath: string;
  warnings?: string[];
}): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO workspaces (
      id, name, original_filename, file_type, file_size_bytes, stored_file_path,
      stage, total_rows, total_columns, combine_mode, committed_headers_json, warnings_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'extracted', 0, 0, 'single', '[]', ?, ?, ?)`
  ).run(
    params.id,
    params.name,
    params.originalFilename,
    params.fileType,
    params.fileSizeBytes,
    params.storedFilePath,
    JSON.stringify(params.warnings ?? []),
    now,
    now
  );
}

export function saveExtractedTables(
  workspaceId: string,
  tables: Omit<ExtractedTable, 'workspaceId'>[]
): void {
  const insert = db.prepare(
    `INSERT INTO extracted_tables (
      id, workspace_id, name, source_label, extraction_method, confidence,
      has_inferred_headers, headers_json, rows_json, total_row_count,
      warnings_json, editable, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM extracted_tables WHERE workspace_id = ?').run(workspaceId);
    tables.forEach((tbl, idx) => {
      insert.run(
        tbl.id,
        workspaceId,
        tbl.name,
        tbl.sourceLabel,
        tbl.extractionMethod,
        tbl.confidence,
        tbl.hasInferredHeaders ? 1 : 0,
        JSON.stringify(tbl.headers),
        JSON.stringify(tbl.rows),
        tbl.totalRowCount,
        JSON.stringify(tbl.warnings),
        tbl.editable ? 1 : 0,
        idx
      );
    });
  });
  tx();
}

export function saveAnalysisResults(params: {
  workspaceId: string;
  profiles: ColumnProfile[];
  relationships: RelationshipFinding[];
  quality: DatasetQualitySummary;
  stage?: WorkspaceStage;
}): void {
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM column_profiles WHERE workspace_id = ?').run(params.workspaceId);
    db.prepare(
      'INSERT INTO column_profiles (id, workspace_id, profile_json, updated_at) VALUES (?, ?, ?, ?)'
    ).run(
      crypto.randomUUID(),
      params.workspaceId,
      JSON.stringify({ profiles: params.profiles, quality: params.quality }),
      now
    );

    db.prepare('DELETE FROM relationships WHERE workspace_id = ?').run(params.workspaceId);
    db.prepare(
      'INSERT INTO relationships (id, workspace_id, relationships_json, updated_at) VALUES (?, ?, ?, ?)'
    ).run(
      crypto.randomUUID(),
      params.workspaceId,
      JSON.stringify(params.relationships),
      now
    );

    if (params.stage) {
      db.prepare('UPDATE workspaces SET stage = ?, updated_at = ? WHERE id = ?').run(
        params.stage,
        now,
        params.workspaceId
      );
    }
  });
  tx();
}

export function saveDashboardState(workspaceId: string, dashboard: DashboardState): void {
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM dashboards WHERE workspace_id = ?').run(workspaceId);
    db.prepare(
      'INSERT INTO dashboards (id, workspace_id, dashboard_json, updated_at) VALUES (?, ?, ?, ?)'
    ).run(crypto.randomUUID(), workspaceId, JSON.stringify(dashboard), now);
    db.prepare('UPDATE workspaces SET stage = ?, updated_at = ? WHERE id = ?').run(
      'ready',
      now,
      workspaceId
    );
  });
  tx();
}

export function saveReportConfig(workspaceId: string, report: FormalReportConfig): void {
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM reports WHERE workspace_id = ?').run(workspaceId);
    db.prepare(
      'INSERT INTO reports (id, workspace_id, report_json, updated_at) VALUES (?, ?, ?, ?)'
    ).run(crypto.randomUUID(), workspaceId, JSON.stringify(report), now);
    db.prepare('UPDATE workspaces SET updated_at = ? WHERE id = ?').run(now, workspaceId);
  });
  tx();
}

export function listWorkspaces(): WorkspaceSummary[] {
  const rows = db
    .prepare(
      `SELECT w.*, (SELECT COUNT(*) FROM extracted_tables t WHERE t.workspace_id = w.id) AS table_count
       FROM workspaces w
       ORDER BY w.updated_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    originalFilename: String(row.original_filename),
    fileType: String(row.file_type) as SupportedFileType,
    fileSizeBytes: Number(row.file_size_bytes),
    stage: String(row.stage) as WorkspaceStage,
    totalRows: Number(row.total_rows),
    totalColumns: Number(row.total_columns),
    tableCount: Number(row.table_count ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }));
}

export function getWorkspaceDetail(workspaceId: string): WorkspaceDetail | null {
  const row = db
    .prepare('SELECT * FROM workspaces WHERE id = ?')
    .get(workspaceId) as Record<string, unknown> | undefined;

  if (!row) return null;

  const tableRows = db
    .prepare('SELECT * FROM extracted_tables WHERE workspace_id = ? ORDER BY sort_order ASC')
    .all(workspaceId) as Array<Record<string, unknown>>;

  const tables: ExtractedTable[] = tableRows.map((t) => ({
    id: String(t.id),
    workspaceId: String(t.workspace_id),
    name: String(t.name),
    sourceLabel: String(t.source_label),
    extractionMethod: String(t.extraction_method) as ExtractedTable['extractionMethod'],
    confidence: Number(t.confidence),
    hasInferredHeaders: Boolean(t.has_inferred_headers),
    headers: JSON.parse(String(t.headers_json)) as string[],
    rows: JSON.parse(String(t.rows_json)) as string[][],
    totalRowCount: Number(t.total_row_count),
    warnings: JSON.parse(String(t.warnings_json)) as string[],
    editable: Boolean(t.editable),
  }));

  const committedHeaders = JSON.parse(String(row.committed_headers_json || '[]')) as string[];
  const committedPreviewRows = getCommittedPreviewRows(workspaceId, committedHeaders, 50);

  const profileRow = db
    .prepare('SELECT profile_json FROM column_profiles WHERE workspace_id = ?')
    .get(workspaceId) as { profile_json: string } | undefined;
  const relRow = db
    .prepare('SELECT relationships_json FROM relationships WHERE workspace_id = ?')
    .get(workspaceId) as { relationships_json: string } | undefined;
  const dashRow = db
    .prepare('SELECT dashboard_json FROM dashboards WHERE workspace_id = ?')
    .get(workspaceId) as { dashboard_json: string } | undefined;
  const repRow = db
    .prepare('SELECT report_json FROM reports WHERE workspace_id = ?')
    .get(workspaceId) as { report_json: string } | undefined;

  const parsedProfile = profileRow
    ? (JSON.parse(profileRow.profile_json) as {
        profiles: ColumnProfile[];
        quality: DatasetQualitySummary;
      })
    : null;

  return {
    id: String(row.id),
    name: String(row.name),
    originalFilename: String(row.original_filename),
    fileType: String(row.file_type) as SupportedFileType,
    fileSizeBytes: Number(row.file_size_bytes),
    stage: String(row.stage) as WorkspaceStage,
    totalRows: Number(row.total_rows),
    totalColumns: Number(row.total_columns),
    tableCount: tables.length,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    tables,
    committedHeaders,
    committedPreviewRows,
    combineMode: String(row.combine_mode || 'single') as 'single' | 'append' | 'join',
    warnings: JSON.parse(String(row.warnings_json || '[]')) as string[],
    profiles: parsedProfile?.profiles,
    quality: parsedProfile?.quality,
    relationships: relRow
      ? (JSON.parse(relRow.relationships_json) as RelationshipFinding[])
      : undefined,
    dashboard: dashRow ? (JSON.parse(dashRow.dashboard_json) as DashboardState) : undefined,
    report: repRow ? (JSON.parse(repRow.report_json) as FormalReportConfig) : undefined,
  };
}

export function getCommittedPreviewRows(
  workspaceId: string,
  headers: string[],
  limit = 50,
  offset = 0
): string[][] {
  if (!headers.length) return [];
  const tableName = getWorkspaceTableName(workspaceId);
  const exists = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
    .get(tableName);
  if (!exists) return [];

  const colCols = headers.map((_, i) => `c${i}`).join(', ');
  const rows = db
    .prepare(`SELECT ${colCols} FROM ${tableName} ORDER BY _row_id ASC LIMIT ? OFFSET ?`)
    .all(limit, offset) as Array<Record<string, unknown>>;

  return rows.map((r) => headers.map((_, i) => (r[`c${i}`] == null ? '' : String(r[`c${i}`]))));
}

export function stageCommittedRows(params: {
  workspaceId: string;
  headers: string[];
  rowsIterator: Iterable<string[]>;
  combineMode: 'single' | 'append' | 'join';
}): { totalRows: number; totalColumns: number } {
  const { workspaceId, headers, rowsIterator, combineMode } = params;
  const tableName = getWorkspaceTableName(workspaceId);
  const colDefs = headers.map((_, i) => `c${i} TEXT`).join(', ');
  const placeholders = headers.map(() => '?').join(', ');
  const colList = headers.map((_, i) => `c${i}`).join(', ');

  let totalRows = 0;
  const tx = db.transaction(() => {
    db.exec(`DROP TABLE IF EXISTS ${tableName}`);
    db.exec(`CREATE TABLE ${tableName} (_row_id INTEGER PRIMARY KEY AUTOINCREMENT, ${colDefs})`);

    const insert = db.prepare(`INSERT INTO ${tableName} (${colList}) VALUES (${placeholders})`);
    for (const row of rowsIterator) {
      const normalized = headers.map((_, i) => (row[i] == null ? '' : String(row[i])));
      insert.run(...normalized);
      totalRows += 1;
    }

    db.prepare(
      `UPDATE workspaces
       SET stage = 'profiled',
           total_rows = ?,
           total_columns = ?,
           combine_mode = ?,
           committed_headers_json = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      totalRows,
      headers.length,
      combineMode,
      JSON.stringify(headers),
      new Date().toISOString(),
      workspaceId
    );
  });

  tx();
  return { totalRows, totalColumns: headers.length };
}

export function deleteWorkspace(workspaceId: string): boolean {
  const existing = db
    .prepare('SELECT stored_file_path FROM workspaces WHERE id = ?')
    .get(workspaceId) as { stored_file_path: string } | undefined;

  if (!existing) return false;

  const tableName = getWorkspaceTableName(workspaceId);
  db.exec(`DROP TABLE IF EXISTS ${tableName}`);
  db.prepare('DELETE FROM workspaces WHERE id = ?').run(workspaceId);

  const resolved = path.resolve(existing.stored_file_path);
  if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
  }
  return true;
}

export function getWorkspaceStoredFile(workspaceId: string): {
  storedFilePath: string;
  fileType: SupportedFileType;
  originalFilename: string;
} | null {
  const row = db
    .prepare('SELECT stored_file_path, file_type, original_filename FROM workspaces WHERE id = ?')
    .get(workspaceId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    storedFilePath: String(row.stored_file_path),
    fileType: String(row.file_type) as SupportedFileType,
    originalFilename: String(row.original_filename),
  };
}
