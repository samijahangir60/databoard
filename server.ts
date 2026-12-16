import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer as createViteServer } from 'vite';
import {
  UPLOADS_DIR,
  createWorkspaceRecord,
  deleteWorkspace,
  getCommittedPreviewRows,
  getWorkspaceDetail,
  getWorkspaceStoredFile,
  listWorkspaces,
  saveAnalysisResults,
  saveDashboardState,
  saveExtractedTables,
  saveReportConfig,
  sanitizeUploadPath,
  stageCommittedRows,
  db,
} from './server/db.ts';
import {
  ExtractionError,
  deduplicateHeaders,
  extractTablesFromFile,
  readAllExcelSheetRows,
  streamAllCsvRows,
} from './server/extractors.ts';
import { buildDeterministicInsights, generateFormalReportDraft, isGeminiConfigured } from './server/gemini.ts';
import {
  buildSmartDashboard,
  queryFilteredDashboard,
  runPythonProfiling,
} from './server/analytics.ts';
import type {
  ChartConfigSpec,
  ColumnProfile,
  CommitTablesPayload,
  DashboardFilterState,
  FormalReportConfig,
  SupportedFileType,
} from './src/types/workspace.ts';

const execFileAsync = promisify(execFile);

const ALLOWED_EXTENSIONS = new Set<SupportedFileType>([
  'csv',
  'xlsx',
  'xls',
  'pdf',
  'docx',
  'png',
  'jpg',
  'jpeg',
]);

const FIXTURES_DIR = path.resolve(process.cwd(), 'fixtures');

const storage = multer.diskStorage({
  destination(_req, _file, cb) {
    cb(null, UPLOADS_DIR);
  },
  filename(_req, file, cb) {
    try {
      const target = sanitizeUploadPath(file.originalname || 'upload.bin');
      cb(null, path.basename(target));
    } catch (err) {
      cb(err instanceof Error ? err : new Error('Invalid filename'), '');
    }
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 250 * 1024 * 1024,
  },
  fileFilter(_req, file, cb) {
    const ext = path.extname(file.originalname || '').replace('.', '').toLowerCase() as SupportedFileType;
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      cb(
        new ExtractionError(
          `Unsupported file format ".${ext || 'unknown'}". Supported formats: CSV, XLSX, XLS, PDF, DOCX, PNG, JPG, JPEG.`
        )
      );
      return;
    }
    cb(null, true);
  },
});

async function commitWorkspaceTables(params: {
  workspaceId: string;
  body: CommitTablesPayload;
}) {
  const { workspaceId, body } = params;
  const existing = getWorkspaceDetail(workspaceId);
  const stored = getWorkspaceStoredFile(workspaceId);
  if (!existing || !stored) {
    throw new ExtractionError('Workspace not found.', 404);
  }

  if (!body || !Array.isArray(body.selectedTableIds) || body.selectedTableIds.length === 0) {
    throw new ExtractionError('Please select at least one extracted table to analyze.');
  }

  const editMap = new Map((body.editedTables ?? []).map((e) => [e.id, e]));
  const selectedTables = existing.tables.filter((t) => body.selectedTableIds.includes(t.id));
  if (selectedTables.length === 0) {
    throw new ExtractionError('Selected table(s) could not be found in this workspace.');
  }

  const updateStmt = db.prepare(
    'UPDATE extracted_tables SET headers_json = ?, rows_json = ? WHERE id = ? AND workspace_id = ?'
  );
  const persistEdits = db.transaction(() => {
    for (const tbl of selectedTables) {
      const edited = editMap.get(tbl.id);
      if (edited) {
        const cleanHeaders = deduplicateHeaders(edited.headers);
        updateStmt.run(
          JSON.stringify(cleanHeaders),
          JSON.stringify(edited.rows),
          tbl.id,
          workspaceId
        );
        tbl.headers = cleanHeaders;
        tbl.rows = edited.rows;
      }
    }
  });
  persistEdits();

  const combineMode = selectedTables.length === 1 ? 'single' : body.combineMode || 'append';

  if (combineMode === 'single') {
    const tbl = selectedTables[0];
    if (tbl.headers.length === 0 || tbl.rows.length === 0) {
      throw new ExtractionError('The selected table has no headers or rows after editing.');
    }

    if (stored.fileType === 'csv' && tbl.totalRowCount > tbl.rows.length) {
      const { getWorkspaceTableName } = await import('./server/db.ts');
      const tableName = getWorkspaceTableName(workspaceId);
      const colDefs = tbl.headers.map((_, i) => `c${i} TEXT`).join(', ');
      const placeholders = tbl.headers.map(() => '?').join(', ');
      const colList = tbl.headers.map((_, i) => `c${i}`).join(', ');

      db.exec(`DROP TABLE IF EXISTS ${tableName}`);
      db.exec(`CREATE TABLE ${tableName} (_row_id INTEGER PRIMARY KEY AUTOINCREMENT, ${colDefs})`);
      const insertStmt = db.prepare(`INSERT INTO ${tableName} (${colList}) VALUES (${placeholders})`);
      const insertBatch = db.transaction((batch: string[][]) => {
        for (const r of batch) {
          insertStmt.run(...r);
        }
      });

      const editedOverrides = new Map<number, string[]>();
      tbl.rows.forEach((r, idx) => editedOverrides.set(idx, r));

      const totalWritten = await streamAllCsvRows(
        stored.storedFilePath,
        tbl.hasInferredHeaders,
        editedOverrides,
        tbl.headers.length,
        (batch) => insertBatch(batch)
      );

      db.prepare(
        `UPDATE workspaces
         SET stage = 'profiled',
             total_rows = ?,
             total_columns = ?,
             combine_mode = 'single',
             committed_headers_json = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        totalWritten,
        tbl.headers.length,
        JSON.stringify(tbl.headers),
        new Date().toISOString(),
        workspaceId
      );
    } else if (
      (stored.fileType === 'xlsx' || stored.fileType === 'xls') &&
      tbl.totalRowCount > tbl.rows.length
    ) {
      const fullRows = readAllExcelSheetRows(
        stored.storedFilePath,
        tbl.name,
        tbl.hasInferredHeaders
      );
      const mergedRows = fullRows.map((r, idx) => tbl.rows[idx] ?? r);
      stageCommittedRows({
        workspaceId,
        headers: tbl.headers,
        rowsIterator: mergedRows,
        combineMode: 'single',
      });
    } else {
      stageCommittedRows({
        workspaceId,
        headers: tbl.headers,
        rowsIterator: tbl.rows,
        combineMode: 'single',
      });
    }
  } else if (combineMode === 'append') {
    const headerSet: string[] = ['Source Table'];
    for (const tbl of selectedTables) {
      for (const h of tbl.headers) {
        if (!headerSet.includes(h)) {
          headerSet.push(h);
        }
      }
    }
    const combinedRows: string[][] = [];
    for (const tbl of selectedTables) {
      const allRowsForTbl =
        (stored.fileType === 'xlsx' || stored.fileType === 'xls') &&
        tbl.totalRowCount > tbl.rows.length
          ? readAllExcelSheetRows(stored.storedFilePath, tbl.name, tbl.hasInferredHeaders).map(
              (r, idx) => tbl.rows[idx] ?? r
            )
          : tbl.rows;

      const idxMap = tbl.headers.map((h) => headerSet.indexOf(h));
      for (const row of allRowsForTbl) {
        const out = new Array<string>(headerSet.length).fill('');
        out[0] = tbl.name;
        row.forEach((val, cIdx) => {
          const targetIdx = idxMap[cIdx];
          if (targetIdx >= 0) out[targetIdx] = val ?? '';
        });
        combinedRows.push(out);
      }
    }

    stageCommittedRows({
      workspaceId,
      headers: headerSet,
      rowsIterator: combinedRows,
      combineMode: 'append',
    });
  } else if (combineMode === 'join') {
    const joinKey = body.joinKeyColumn?.trim();
    if (!joinKey) {
      throw new ExtractionError('Please choose a shared join key column to merge tables.');
    }

    const primary = selectedTables[0];
    const primaryKeyIdx = primary.headers.findIndex(
      (h) => h.toLowerCase() === joinKey.toLowerCase()
    );
    if (primaryKeyIdx < 0) {
      throw new ExtractionError(`Join key "${joinKey}" was not found in "${primary.name}".`);
    }

    let mergedHeaders = [...primary.headers];
    let mergedRows = primary.rows.map((r) => [...r]);

    for (let tIdx = 1; tIdx < selectedTables.length; tIdx++) {
      const right = selectedTables[tIdx];
      const rightKeyIdx = right.headers.findIndex(
        (h) => h.toLowerCase() === joinKey.toLowerCase()
      );
      if (rightKeyIdx < 0) {
        throw new ExtractionError(`Join key "${joinKey}" was not found in "${right.name}".`);
      }

      const rightValueIndices: number[] = [];
      const appendedHeaders: string[] = [];
      right.headers.forEach((h, idx) => {
        if (idx === rightKeyIdx) return;
        rightValueIndices.push(idx);
        appendedHeaders.push(mergedHeaders.includes(h) ? `${right.name}: ${h}` : h);
      });

      const lookup = new Map<string, string[]>();
      for (const rRow of right.rows) {
        const key = (rRow[rightKeyIdx] ?? '').trim().toLowerCase();
        if (key && !lookup.has(key)) {
          lookup.set(
            key,
            rightValueIndices.map((idx) => rRow[idx] ?? '')
          );
        }
      }

      mergedRows = mergedRows.map((lRow) => {
        const key = (lRow[primaryKeyIdx] ?? '').trim().toLowerCase();
        const match = lookup.get(key);
        return [...lRow, ...(match ?? new Array<string>(rightValueIndices.length).fill(''))];
      });
      mergedHeaders = deduplicateHeaders([...mergedHeaders, ...appendedHeaders]);
    }

    stageCommittedRows({
      workspaceId,
      headers: mergedHeaders,
      rowsIterator: mergedRows,
      combineMode: 'join',
    });
  }

  return getWorkspaceDetail(workspaceId);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  app.get('/api/health', async (_req: Request, res: Response) => {
    let pythonHealth: Record<string, unknown> = { ok: false };
    try {
      const workerPath = path.resolve(process.cwd(), 'python/worker.py');
      const { stdout } = await execFileAsync('python3', [workerPath, 'health'], {
        timeout: 5000,
      });
      pythonHealth = JSON.parse(stdout.trim()) as Record<string, unknown>;
    } catch (err) {
      pythonHealth = {
        ok: false,
        error: err instanceof Error ? err.message : 'Python worker check failed',
      };
    }

    res.json({
      ok: true,
      sqlite: true,
      python: pythonHealth,
      geminiConfigured: isGeminiConfigured(),
    });
  });

  app.get('/api/workspaces', (_req: Request, res: Response) => {
    res.json({ workspaces: listWorkspaces() });
  });

  app.get('/api/workspaces/:id', (req: Request, res: Response) => {
    const detail = getWorkspaceDetail(String(req.params.id));
    if (!detail) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }
    res.json({ workspace: detail });
  });

  app.delete('/api/workspaces/:id', (req: Request, res: Response) => {
    const deleted = deleteWorkspace(String(req.params.id));
    if (!deleted) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/upload', upload.single('file'), async (req: Request, res: Response, next: NextFunction) => {
    const uploadedFile = req.file;
    if (!uploadedFile) {
      res.status(400).json({ error: 'No file was uploaded. Please choose or drop a valid dataset file.' });
      return;
    }

    const ext = path
      .extname(uploadedFile.originalname || '')
      .replace('.', '')
      .toLowerCase() as SupportedFileType;

    try {
      const { tables, warnings } = await extractTablesFromFile(
        uploadedFile.path,
        uploadedFile.originalname,
        ext
      );

      const workspaceId = crypto.randomUUID();
      const baseName = path.parse(uploadedFile.originalname).name || 'Untitled Dataset';

      createWorkspaceRecord({
        id: workspaceId,
        name: baseName,
        originalFilename: uploadedFile.originalname,
        fileType: ext,
        fileSizeBytes: uploadedFile.size,
        storedFilePath: uploadedFile.path,
        warnings,
      });

      saveExtractedTables(workspaceId, tables);
      const workspace = getWorkspaceDetail(workspaceId);
      res.status(201).json({ workspace });
    } catch (err) {
      try {
        if (fs.existsSync(uploadedFile.path)) {
          fs.unlinkSync(uploadedFile.path);
        }
      } catch {
        // Ignore cleanup failure
      }
      next(err);
    }
  });

  // Load real sample test fixtures from /fixtures/ through the full extraction + profiling + dashboard pipeline
  app.post('/api/workspaces/load-fixture/:fixtureName', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const safeName = path.basename(String(req.params.fixtureName));
      const sourcePath = path.resolve(FIXTURES_DIR, safeName);
      if (!sourcePath.startsWith(FIXTURES_DIR + path.sep) || !fs.existsSync(sourcePath)) {
        res.status(404).json({ error: `Fixture "${safeName}" not found.` });
        return;
      }

      const ext = path.extname(safeName).replace('.', '').toLowerCase() as SupportedFileType;
      const destPath = sanitizeUploadPath(safeName);
      fs.copyFileSync(sourcePath, destPath);
      const stat = fs.statSync(destPath);

      const { tables, warnings } = await extractTablesFromFile(destPath, safeName, ext);
      const workspaceId = crypto.randomUUID();
      createWorkspaceRecord({
        id: workspaceId,
        name: path.parse(safeName).name,
        originalFilename: safeName,
        fileType: ext,
        fileSizeBytes: stat.size,
        storedFilePath: destPath,
        warnings,
      });
      saveExtractedTables(workspaceId, tables);

      // Auto-commit and profile + build dashboard when quick-launching a fixture
      const committed = await commitWorkspaceTables({
        workspaceId,
        body: {
          selectedTableIds: tables.map((t) => t.id),
          combineMode: tables.length > 1 ? 'append' : 'single',
          editedTables: tables.map((t) => ({ id: t.id, headers: t.headers, rows: t.rows })),
        },
      });

      if (committed) {
        const analysis = await runPythonProfiling(
          workspaceId,
          committed.name,
          committed.committedHeaders
        );
        saveAnalysisResults({
          workspaceId,
          profiles: analysis.profiles,
          relationships: analysis.relationships,
          quality: analysis.quality,
          stage: 'reviewed',
        });

        const dashboard = buildSmartDashboard({
          profiles: analysis.profiles,
          relationships: analysis.relationships,
          quality: analysis.quality,
          insights: analysis.insights,
          workspaceId,
        });
        saveDashboardState(workspaceId, dashboard);

        const report = await generateFormalReportDraft({
          datasetName: committed.name,
          originalFilename: committed.originalFilename,
          profiles: analysis.profiles,
          relationships: analysis.relationships,
          quality: analysis.quality,
          insights: analysis.insights,
          charts: dashboard.charts,
        });
        saveReportConfig(workspaceId, report);
      }

      const readyWorkspace = getWorkspaceDetail(workspaceId);
      res.status(201).json({ workspace: readyWorkspace });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/workspaces/:id/reextract-vision', async (req: Request, res: Response, next: NextFunction) => {
    const workspaceId = String(req.params.id);
    const stored = getWorkspaceStoredFile(workspaceId);
    if (!stored) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }
    if (!['png', 'jpg', 'jpeg', 'pdf'].includes(stored.fileType)) {
      res.status(400).json({ error: 'AI Vision re-extraction is available for PDF and image files only.' });
      return;
    }
    if (!isGeminiConfigured()) {
      res.status(400).json({ error: 'Gemini API key is not configured on the server.' });
      return;
    }

    try {
      const { tables } = await extractTablesFromFile(
        stored.storedFilePath,
        stored.originalFilename,
        stored.fileType,
        { preferVision: true }
      );
      saveExtractedTables(workspaceId, tables);
      const workspace = getWorkspaceDetail(workspaceId);
      res.json({ workspace });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/workspaces/:id/commit-tables', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = String(req.params.id);
      const updated = await commitWorkspaceTables({
        workspaceId,
        body: req.body as CommitTablesPayload,
      });
      res.json({ workspace: updated });
    } catch (err) {
      next(err);
    }
  });

  // Phase 2: Deep Analysis (Python Profiling + Relationship Discovery + Masked Gemini Reasoning)
  app.post('/api/workspaces/:id/profile', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = String(req.params.id);
      const ws = getWorkspaceDetail(workspaceId);
      if (!ws) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }

      // Auto-commit first table if user jumped straight from Upload extraction
      let activeWs = ws;
      if (ws.committedHeaders.length === 0 && ws.tables.length > 0) {
        const committed = await commitWorkspaceTables({
          workspaceId,
          body: {
            selectedTableIds: [ws.tables[0].id],
            combineMode: 'single',
            editedTables: [{ id: ws.tables[0].id, headers: ws.tables[0].headers, rows: ws.tables[0].rows }],
          },
        });
        if (committed) activeWs = committed;
      }

      const result = await runPythonProfiling(
        workspaceId,
        activeWs.name,
        activeWs.committedHeaders
      );

      saveAnalysisResults({
        workspaceId,
        profiles: result.profiles,
        relationships: result.relationships,
        quality: result.quality,
        stage: 'reviewed',
      });

      // Also pre-build smart dashboard & report draft so Dashboard / Report tabs work immediately
      const dashboard = buildSmartDashboard({
        profiles: result.profiles,
        relationships: result.relationships,
        quality: result.quality,
        insights: result.insights,
        workspaceId,
      });
      saveDashboardState(workspaceId, dashboard);

      const report = await generateFormalReportDraft({
        datasetName: activeWs.name,
        originalFilename: activeWs.originalFilename,
        profiles: result.profiles,
        relationships: result.relationships,
        quality: result.quality,
        insights: result.insights,
        charts: dashboard.charts,
      });
      saveReportConfig(workspaceId, report);

      const updated = getWorkspaceDetail(workspaceId);
      res.json({ workspace: updated, insights: result.insights });
    } catch (err) {
      next(err);
    }
  });

  // Phase 2 -> Phase 3: Save user column renames/type overrides and rebuild Dashboard + Report
  app.post('/api/workspaces/:id/review-columns', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = String(req.params.id);
      const ws = getWorkspaceDetail(workspaceId);
      if (!ws || !ws.profiles || !ws.quality) {
        res.status(404).json({ error: 'Profiled workspace not found.' });
        return;
      }

      const body = req.body as { profiles: ColumnProfile[] };
      if (!Array.isArray(body.profiles) || body.profiles.length === 0) {
        throw new ExtractionError('No column profiles submitted.');
      }

      const updatedProfiles = body.profiles;
      const relationships = ws.relationships ?? [];
      saveAnalysisResults({
        workspaceId,
        profiles: updatedProfiles,
        relationships,
        quality: ws.quality,
        stage: 'reviewed',
      });

      const insights =
        ws.dashboard?.insights ??
        buildDeterministicInsights(ws.name, updatedProfiles, relationships, ws.quality);

      const dashboard = buildSmartDashboard({
        profiles: updatedProfiles,
        relationships,
        quality: ws.quality,
        insights,
        workspaceId,
      });
      saveDashboardState(workspaceId, dashboard);

      const report = await generateFormalReportDraft({
        datasetName: ws.name,
        originalFilename: ws.originalFilename,
        profiles: updatedProfiles,
        relationships,
        quality: ws.quality,
        insights,
        charts: dashboard.charts,
      });
      saveReportConfig(workspaceId, report);

      const updated = getWorkspaceDetail(workspaceId);
      res.json({ workspace: updated });
    } catch (err) {
      next(err);
    }
  });

  // Phase 3: Filtered dashboard aggregation query (supports 500k+ rows via SQLite)
  app.post('/api/workspaces/:id/dashboard/query', (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = String(req.params.id);
      const ws = getWorkspaceDetail(workspaceId);
      if (!ws || !ws.profiles || !ws.dashboard) {
        res.status(404).json({ error: 'Dashboard not initialized for this workspace.' });
        return;
      }

      const body = req.body as {
        filters?: DashboardFilterState;
        charts?: ChartConfigSpec[];
      };

      const filters: DashboardFilterState = body.filters ?? {
        search: '',
        categoryFilters: {},
      };
      const charts = Array.isArray(body.charts) ? body.charts : ws.dashboard.charts;

      const result = queryFilteredDashboard({
        workspaceId,
        profiles: ws.profiles,
        charts,
        filters,
        baseKpis: ws.dashboard.kpis,
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Persist user chart edits (drag/reorder, resize, add, remove, chart type switch)
  app.put('/api/workspaces/:id/dashboard', (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = String(req.params.id);
      const ws = getWorkspaceDetail(workspaceId);
      if (!ws || !ws.dashboard) {
        res.status(404).json({ error: 'Dashboard not found.' });
        return;
      }
      const body = req.body as { charts: ChartConfigSpec[] };
      const updatedDash = {
        ...ws.dashboard,
        charts: body.charts,
      };
      saveDashboardState(workspaceId, updatedDash);
      res.json({ dashboard: updatedDash });
    } catch (err) {
      next(err);
    }
  });

  // Phase 5: Save edited Formal A4 Report configuration
  app.put('/api/workspaces/:id/report', (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = String(req.params.id);
      const ws = getWorkspaceDetail(workspaceId);
      if (!ws) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }
      const report = req.body as FormalReportConfig;
      saveReportConfig(workspaceId, report);
      res.json({ report });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/workspaces/:id/preview', (req: Request, res: Response) => {
    const workspaceId = String(req.params.id);
    const detail = getWorkspaceDetail(workspaceId);
    if (!detail) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50)));
    const offset = Math.max(0, Number(req.query.offset ?? 0));
    const rows = getCommittedPreviewRows(workspaceId, detail.committedHeaders, limit, offset);
    res.json({
      headers: detail.committedHeaders,
      rows,
      totalRows: detail.totalRows,
      limit,
      offset,
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ExtractionError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'File exceeds the 250 MB upload limit.'
          : `Upload failed: ${err.message}`;
      res.status(400).json({ error: message });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    console.error('[InsightForge Server Error]', err);
    res.status(500).json({ error: message });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`InsightForge server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
