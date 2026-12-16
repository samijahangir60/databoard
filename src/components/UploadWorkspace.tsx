import React, { useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  FileText,
  Globe2,
  Image as ImageIcon,
  Layers,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { BubbleButton } from './BubbleButton';
import { HeroKid3D } from './HeroKid3D';
import { playPopSound, playSuccessChime } from '../utils/sound';
import type {
  CommitTablesPayload,
  ExtractedTable,
  WorkspaceDetail,
  WorkspaceSummary,
} from '../types/workspace';

interface UploadWorkspaceProps {
  workspaces: WorkspaceSummary[];
  activeWorkspace: WorkspaceDetail | null;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onWorkspaceLoaded: (ws: WorkspaceDetail) => void;
  onWorkspaceDeleted: (id: string) => void;
  onRefreshWorkspaces: () => Promise<void>;
  onProceedToUnderstand: (ws: WorkspaceDetail) => Promise<void>;
  onProceedToDashboard: (ws: WorkspaceDetail) => Promise<void>;
  onProceedToReport: (ws: WorkspaceDetail) => Promise<void>;
  onQuickLaunchFixture: (
    fixtureName: string,
    target: 'understand' | 'dashboard' | 'report'
  ) => Promise<void>;
  isQuickLaunching: boolean;
}

interface EditableTableState {
  id: string;
  headers: string[];
  rows: string[][];
}

const SAMPLE_FIXTURES: Array<{
  filename: string;
  label: string;
  subtitle: string;
  target: 'understand' | 'dashboard';
}> = [
  {
    filename: 'regional_sales_2026.csv',
    label: 'Regional Sales 2026',
    subtitle: 'CSV · Time trends, currency & correlations',
    target: 'dashboard',
  },
  {
    filename: 'global_infrastructure_geo.csv',
    label: 'Global Geo Map',
    subtitle: 'CSV · Lat/Lon interactive MapLibre clusters',
    target: 'dashboard',
  },
  {
    filename: 'headerless_field_logs.csv',
    label: 'Headerless Field Logs',
    subtitle: 'CSV · AI column name inference demo',
    target: 'understand',
  },
  {
    filename: 'ministry_health_budget.docx',
    label: 'Ministry Health Budget',
    subtitle: 'DOCX · Word table extraction',
    target: 'dashboard',
  },
  {
    filename: 'quarterly_grants_table.pdf',
    label: 'Quarterly Grants PDF',
    subtitle: 'PDF · Multi-page table extraction',
    target: 'dashboard',
  },
  {
    filename: 'scanned_region_table.png',
    label: 'Scanned Sheet OCR',
    subtitle: 'PNG · OCR + editable review grid',
    target: 'understand',
  },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isNumericCell(value: string): boolean {
  const v = value.trim();
  return /^[$€£¥₹]?\s*-?\d[\d,]*(\.\d+)?%?$/.test(v);
}

function getFileIcon(fileType: string) {
  if (fileType === 'csv' || fileType === 'xlsx' || fileType === 'xls') {
    return <FileSpreadsheet className="h-4 w-4 text-[#065F46]" />;
  }
  if (fileType === 'png' || fileType === 'jpg' || fileType === 'jpeg') {
    return <ImageIcon className="h-4 w-4 text-[#F97316]" />;
  }
  return <FileText className="h-4 w-4 text-[#065F46]" />;
}

export function UploadWorkspace({
  workspaces,
  activeWorkspace,
  fileInputRef,
  onWorkspaceLoaded,
  onWorkspaceDeleted,
  onRefreshWorkspaces,
  onProceedToUnderstand,
  onProceedToDashboard,
  onProceedToReport,
  onQuickLaunchFixture,
  isQuickLaunching,
}: UploadWorkspaceProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadFilename, setUploadFilename] = useState('');
  const [isReextracting, setIsReextracting] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [activeTableId, setActiveTableId] = useState<string | null>(null);
  const [selectedTableIds, setSelectedTableIds] = useState<string[]>([]);
  const [combineMode, setCombineMode] = useState<'single' | 'append' | 'join'>('single');
  const [joinKeyColumn, setJoinKeyColumn] = useState<string>('');
  const [editsByTableId, setEditsByTableId] = useState<Record<string, EditableTableState>>({});
  const [selectedRowIndices, setSelectedRowIndices] = useState<Set<number>>(new Set());

  const dropCounter = useRef(0);

  const syncLocalEditorFromWorkspace = (ws: WorkspaceDetail) => {
    const initialEdits: Record<string, EditableTableState> = {};
    ws.tables.forEach((t) => {
      initialEdits[t.id] = {
        id: t.id,
        headers: [...t.headers],
        rows: t.rows.map((r) => [...r]),
      };
    });
    setEditsByTableId(initialEdits);
    const firstId = ws.tables[0]?.id ?? null;
    setActiveTableId(firstId);
    setSelectedTableIds(firstId ? [firstId] : []);
    setCombineMode(ws.combineMode || 'single');
    setSelectedRowIndices(new Set());
  };

  const handleUploadFile = async (file: File) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsUploading(true);
    setUploadFilename(file.name);

    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });
      const data = (await res.json()) as { workspace?: WorkspaceDetail; error?: string };

      if (!res.ok || !data.workspace) {
        throw new Error(data.error || 'Could not extract tabular data from this file.');
      }

      playSuccessChime();
      syncLocalEditorFromWorkspace(data.workspace);
      onWorkspaceLoaded(data.workspace);
      await onRefreshWorkspaces();
      setStatusMessage(
        `Extracted ${data.workspace.tables.length} ${
          data.workspace.tables.length === 1 ? 'table' : 'tables'
        } from "${file.name}". Review cells below or launch Deep Analysis & Dashboard directly.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setIsUploading(false);
      setUploadFilename('');
    }
  };

  const handleLoadWorkspace = async (id: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    playPopSound();
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(id)}`);
      const data = (await res.json()) as { workspace?: WorkspaceDetail; error?: string };
      if (!res.ok || !data.workspace) {
        throw new Error(data.error || 'Could not load workspace.');
      }
      syncLocalEditorFromWorkspace(data.workspace);
      onWorkspaceLoaded(data.workspace);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load saved workspace.');
    }
  };

  const handleDeleteWorkspace = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    playPopSound();
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error('Failed to delete workspace.');
      onWorkspaceDeleted(id);
      await onRefreshWorkspaces();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const activeTableMeta: ExtractedTable | null = useMemo(() => {
    if (!activeWorkspace) return null;
    return (
      activeWorkspace.tables.find((t) => t.id === activeTableId) ??
      activeWorkspace.tables[0] ??
      null
    );
  }, [activeWorkspace, activeTableId]);

  const activeEditable: EditableTableState | null = useMemo(() => {
    if (!activeTableMeta) return null;
    return (
      editsByTableId[activeTableMeta.id] ?? {
        id: activeTableMeta.id,
        headers: activeTableMeta.headers,
        rows: activeTableMeta.rows,
      }
    );
  }, [activeTableMeta, editsByTableId]);

  const getTableState = (tbl: ExtractedTable): EditableTableState => {
    return (
      editsByTableId[tbl.id] ?? {
        id: tbl.id,
        headers: [...tbl.headers],
        rows: tbl.rows.map((r) => [...r]),
      }
    );
  };

  const updateActiveTable = (updater: (prev: EditableTableState) => EditableTableState) => {
    if (!activeTableMeta) return;
    setEditsByTableId((prev) => {
      const current = prev[activeTableMeta.id] ?? {
        id: activeTableMeta.id,
        headers: [...activeTableMeta.headers],
        rows: activeTableMeta.rows.map((r) => [...r]),
      };
      return {
        ...prev,
        [activeTableMeta.id]: updater(current),
      };
    });
  };

  const handleHeaderEdit = (colIdx: number, value: string) => {
    updateActiveTable((prev) => {
      const nextHeaders = [...prev.headers];
      nextHeaders[colIdx] = value;
      return { ...prev, headers: nextHeaders };
    });
  };

  const handleCellEdit = (rowIdx: number, colIdx: number, value: string) => {
    updateActiveTable((prev) => {
      const nextRows = prev.rows.map((r, rIdx) => {
        if (rIdx !== rowIdx) return r;
        const copy = [...r];
        copy[colIdx] = value;
        return copy;
      });
      return { ...prev, rows: nextRows };
    });
  };

  const handlePromoteFirstRowToHeaders = () => {
    if (!activeEditable || activeEditable.rows.length < 2) return;
    updateActiveTable((prev) => ({
      ...prev,
      headers: prev.rows[0].map((v, i) => v.trim() || `Column ${i + 1}`),
      rows: prev.rows.slice(1),
    }));
    setSelectedRowIndices(new Set());
  };

  const handleDemoteHeadersToRow = () => {
    if (!activeEditable) return;
    updateActiveTable((prev) => ({
      ...prev,
      headers: prev.headers.map((_, i) => `Column ${i + 1}`),
      rows: [prev.headers, ...prev.rows],
    }));
    setSelectedRowIndices(new Set());
  };

  const handleDeleteSelectedRows = () => {
    if (selectedRowIndices.size === 0) return;
    updateActiveTable((prev) => ({
      ...prev,
      rows: prev.rows.filter((_, idx) => !selectedRowIndices.has(idx)),
    }));
    setSelectedRowIndices(new Set());
  };

  const handleAddRow = () => {
    if (!activeEditable) return;
    updateActiveTable((prev) => ({
      ...prev,
      rows: [...prev.rows, new Array<string>(prev.headers.length).fill('')],
    }));
  };

  const handleResetEdits = () => {
    if (!activeTableMeta) return;
    setEditsByTableId((prev) => ({
      ...prev,
      [activeTableMeta.id]: {
        id: activeTableMeta.id,
        headers: [...activeTableMeta.headers],
        rows: activeTableMeta.rows.map((r) => [...r]),
      },
    }));
    setSelectedRowIndices(new Set());
  };

  const handleReextractWithVision = async () => {
    if (!activeWorkspace) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setIsReextracting(true);
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(activeWorkspace.id)}/reextract-vision`,
        { method: 'POST' }
      );
      const data = (await res.json()) as { workspace?: WorkspaceDetail; error?: string };
      if (!res.ok || !data.workspace) {
        throw new Error(data.error || 'AI Vision extraction failed.');
      }
      playSuccessChime();
      syncLocalEditorFromWorkspace(data.workspace);
      onWorkspaceLoaded(data.workspace);
      setStatusMessage('Re-extracted table structure using Gemini Vision OCR.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Vision re-extraction failed.');
    } finally {
      setIsReextracting(false);
    }
  };

  const effectiveSelectedIds = useMemo(() => {
    if (!activeWorkspace) return [];
    const valid = selectedTableIds.filter((id) =>
      activeWorkspace.tables.some((t) => t.id === id)
    );
    if (valid.length > 0) return valid;
    return activeWorkspace.tables[0] ? [activeWorkspace.tables[0].id] : [];
  }, [activeWorkspace, selectedTableIds]);

  const sharedJoinKeys = useMemo(() => {
    if (!activeWorkspace || effectiveSelectedIds.length < 2) return [];
    const selected = activeWorkspace.tables.filter((t) => effectiveSelectedIds.includes(t.id));
    if (selected.length < 2) return [];
    const firstHeaders = getTableState(selected[0]).headers.map((h) => h.trim());
    return firstHeaders.filter((h) =>
      selected.slice(1).every((other) =>
        getTableState(other).headers.some((oh) => oh.trim().toLowerCase() === h.toLowerCase())
      )
    );
  }, [activeWorkspace, effectiveSelectedIds, editsByTableId]);

  const toggleTableSelection = (tableId: string) => {
    playPopSound();
    setSelectedTableIds((prev) => {
      const exists = prev.includes(tableId);
      const next = exists ? prev.filter((id) => id !== tableId) : [...prev, tableId];
      if (next.length <= 1) {
        setCombineMode('single');
      } else if (combineMode === 'single') {
        setCombineMode('append');
      }
      return next;
    });
  };

  const commitTablesToStorage = async (): Promise<WorkspaceDetail | null> => {
    if (!activeWorkspace) return null;
    const idsToCommit = effectiveSelectedIds;
    const modeToCommit = idsToCommit.length <= 1 ? 'single' : combineMode;
    const editedTables = idsToCommit.map((id) => {
      const tbl = activeWorkspace.tables.find((t) => t.id === id)!;
      return getTableState(tbl);
    });

    const payload: CommitTablesPayload = {
      selectedTableIds: idsToCommit,
      combineMode: modeToCommit,
      joinKeyColumn:
        modeToCommit === 'join' ? joinKeyColumn || sharedJoinKeys[0] || '' : undefined,
      editedTables,
    };

    const res = await fetch(
      `/api/workspaces/${encodeURIComponent(activeWorkspace.id)}/commit-tables`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );
    const data = (await res.json()) as { workspace?: WorkspaceDetail; error?: string };
    if (!res.ok || !data.workspace) {
      throw new Error(data.error || 'Failed to stage dataset.');
    }

    onWorkspaceLoaded(data.workspace);
    await onRefreshWorkspaces();
    return data.workspace;
  };

  const handleCommitAndProceed = async (destination: 'understand' | 'dashboard' | 'report') => {
    if (!activeWorkspace) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setIsCommitting(true);

    try {
      const staged = await commitTablesToStorage();
      if (!staged) return;
      if (destination === 'understand') {
        await onProceedToUnderstand(staged);
      } else if (destination === 'dashboard') {
        await onProceedToDashboard(staged);
      } else {
        await onProceedToReport(staged);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Staging & analysis failed.');
    } finally {
      setIsCommitting(false);
    }
  };

  const handleHeroBubbleAction = async (
    action: 'upload' | 'sample-geo' | 'sample-sales' | 'dashboard'
  ) => {
    if (action === 'upload') {
      fileInputRef.current?.click();
    } else if (action === 'sample-geo') {
      await onQuickLaunchFixture('global_infrastructure_geo.csv', 'dashboard');
    } else if (action === 'sample-sales') {
      await onQuickLaunchFixture('regional_sales_2026.csv', 'understand');
    } else if (action === 'dashboard') {
      if (activeWorkspace) {
        await handleCommitAndProceed('dashboard');
      } else {
        await onQuickLaunchFixture('regional_sales_2026.csv', 'dashboard');
      }
    }
  };

  const canUseVision =
    activeWorkspace && ['pdf', 'png', 'jpg', 'jpeg'].includes(activeWorkspace.fileType);

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-8 space-y-8">
      {/* Hidden input controlled by dropzone & header Upload button */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.xlsx,.xls,.pdf,.docx,.png,.jpg,.jpeg"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            handleUploadFile(file);
            e.target.value = '';
          }
        }}
      />

      {/* Cinematic Orange & White Bubble Hero with 3D Interactive Analyst */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <section className="lg:col-span-7 bubble-panel-orange rounded-[32px] p-7 md:p-8 flex flex-col justify-between space-y-6">
          <div className="space-y-3">
            <p className="text-xs font-semibold tracking-wide text-[#F97316]">
              InsightForge Studio · Deterministic Analytics &amp; Ministry Report Builder
            </p>
            <h1 className="font-display text-3xl xl:text-4xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
              Drop raw spreadsheets, scans, or reports. Watch data turn into live intelligence.
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
              Multi-table Excel &amp; PDF extraction, editable OCR grid, Python statistical
              profiling, smart ECharts + MapLibre dashboards, and government-grade A4 PDF/DOCX
              reports.
            </p>
          </div>

          {/* Drag & Drop Bubble Zone */}
          <div
            onDragEnter={(e) => {
              e.preventDefault();
              dropCounter.current += 1;
              setIsDragging(true);
            }}
            onDragOver={(e) => {
              e.preventDefault();
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              dropCounter.current -= 1;
              if (dropCounter.current <= 0) {
                dropCounter.current = 0;
                setIsDragging(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              dropCounter.current = 0;
              setIsDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) handleUploadFile(file);
            }}
            className={`rounded-[24px] border-2 border-dashed p-7 text-center transition-all ${
              isDragging
                ? 'border-[#F97316] bg-orange-50/90 scale-[1.005]'
                : 'border-orange-300/80 bg-white/80 hover:border-[#F97316] hover:bg-white'
            }`}
          >
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-[#F97316] to-[#FB923C] text-white shadow-md shadow-orange-500/25">
              <UploadCloud className="h-6 w-6" />
            </div>

            {isUploading || isQuickLaunching ? (
              <div className="mt-4 space-y-2">
                <p className="text-sm font-semibold text-slate-900">
                  {isQuickLaunching
                    ? 'Running Python profiling & generating interactive dashboard...'
                    : `Extracting tabular structure from ${uploadFilename}...`}
                </p>
                <div className="mx-auto h-2 w-64 overflow-hidden rounded-full bg-orange-100">
                  <motion.div
                    className="h-full bg-gradient-to-r from-[#F97316] to-[#065F46]"
                    initial={{ x: '-100%' }}
                    animate={{ x: '100%' }}
                    transition={{ repeat: Infinity, duration: 1.0, ease: 'easeInOut' }}
                  />
                </div>
              </div>
            ) : (
              <>
                <p className="mt-4 text-sm font-semibold text-slate-900">
                  Drag and drop your dataset here, or browse from disk
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  CSV · XLSX · XLS · PDF · DOCX · PNG · JPG · JPEG — up to 250 MB (500,000+ rows)
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <BubbleButton
                    variant="accent"
                    size="md"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <UploadCloud className="h-4 w-4" />
                    <span>Choose File</span>
                  </BubbleButton>

                  {activeWorkspace && (
                    <BubbleButton
                      variant="primary"
                      size="md"
                      disabled={isCommitting}
                      onClick={() => handleCommitAndProceed('dashboard')}
                    >
                      <BarChart3 className="h-4 w-4" />
                      <span>Open Dashboard</span>
                    </BubbleButton>
                  )}
                </div>
              </>
            )}
          </div>
        </section>

        {/* Interactive 3D Kid Analyst Scene */}
        <div className="lg:col-span-5 flex flex-col">
          <HeroKid3D onBubbleAction={handleHeroBubbleAction} />
        </div>
      </div>

      {/* Interactive Orange & White Bubble Sample Launchers + Saved Workspaces */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-8 glass-surface rounded-[28px] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                1-Click Live Dataset Showcase
              </h2>
              <p className="text-xs text-slate-500">
                Launch real multi-format test files through full Python profiling &amp; smart chart
                generation
              </p>
            </div>
            <span className="text-xs font-mono text-[#F97316] font-semibold">
              6 Real Formats Ready
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
            {SAMPLE_FIXTURES.map((item) => (
              <motion.button
                key={item.filename}
                type="button"
                disabled={isQuickLaunching}
                whileHover={{ y: -2, scale: 1.01 }}
                whileTap={{ scale: 0.97 }}
                onClick={() => {
                  playPopSound();
                  onQuickLaunchFixture(item.filename, item.target);
                }}
                className="group rounded-[22px] border border-orange-200/80 bg-gradient-to-br from-white to-orange-50/75 p-4 text-left shadow-xs hover:border-[#F97316] hover:shadow-md transition-all cursor-pointer disabled:opacity-50"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-orange-100 text-[#F97316] group-hover:bg-[#F97316] group-hover:text-white transition-colors">
                    {item.filename.includes('geo') ? (
                      <Globe2 className="h-4 w-4" />
                    ) : (
                      <BarChart3 className="h-4 w-4" />
                    )}
                  </span>
                  <ArrowRight className="h-4 w-4 text-slate-400 group-hover:text-[#065F46] group-hover:translate-x-0.5 transition-all" />
                </div>
                <p className="mt-3 font-display text-sm font-bold text-slate-900">{item.label}</p>
                <p className="mt-0.5 text-[11px] text-slate-500">{item.subtitle}</p>
              </motion.button>
            ))}
          </div>
        </section>

        {/* Saved Workspaces Card */}
        <aside className="lg:col-span-4 glass-surface rounded-[28px] p-6 flex flex-col">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-orange-200/50">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">Saved Workspaces</h2>
              <p className="text-xs text-slate-500">Persisted in server SQLite storage</p>
            </div>
            <span className="font-mono text-xs tabular-nums text-[#065F46] font-semibold">
              {workspaces.length} total
            </span>
          </div>

          <div className="mt-4 flex-1 space-y-2.5 overflow-y-auto max-h-[260px] pr-1">
            {workspaces.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-orange-200 bg-orange-50/30 p-6 text-center">
                <Database className="mx-auto h-5 w-5 text-[#F97316]" />
                <p className="mt-2 text-xs font-medium text-slate-700">No saved datasets yet</p>
                <p className="mt-0.5 text-xs text-slate-400">
                  Upload a file or click a sample bubble on the left.
                </p>
              </div>
            ) : (
              workspaces.map((ws) => {
                const isSelected = activeWorkspace?.id === ws.id;
                return (
                  <div
                    key={ws.id}
                    onClick={() => handleLoadWorkspace(ws.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') handleLoadWorkspace(ws.id);
                    }}
                    className={`group flex items-center justify-between gap-3 rounded-2xl border p-3 text-left transition-all cursor-pointer ${
                      isSelected
                        ? 'border-[#065F46]/45 bg-emerald-50/75'
                        : 'border-orange-100 bg-white/80 hover:bg-white hover:border-orange-300'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-50">
                        {getFileIcon(ws.fileType)}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">{ws.name}</p>
                        <p className="text-xs text-slate-500 font-mono tabular-nums truncate">
                          {ws.fileType.toUpperCase()} · {formatBytes(ws.fileSizeBytes)} ·{' '}
                          {ws.totalRows > 0
                            ? `${ws.totalRows.toLocaleString()} rows`
                            : `${ws.tableCount} ${ws.tableCount === 1 ? 'table' : 'tables'}`}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      aria-label={`Delete ${ws.name}`}
                      onClick={(e) => handleDeleteWorkspace(e, ws.id)}
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      </div>

      {/* Diagnostic Error / Status Feedback */}
      <AnimatePresence mode="wait">
        {errorMessage && (
          <motion.div
            key="error-banner"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            role="alert"
            className="glass-surface rounded-2xl border border-red-200 bg-red-50/90 p-5 flex items-start gap-3"
          >
            <AlertTriangle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-red-900">
                Could not extract usable tabular data
              </p>
              <p className="text-sm text-red-800">{errorMessage}</p>
            </div>
          </motion.div>
        )}

        {statusMessage && !errorMessage && (
          <motion.div
            key="status-banner"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="glass-surface rounded-2xl border border-emerald-200 bg-emerald-50/85 p-4 flex items-center justify-between gap-4 flex-wrap"
          >
            <div className="flex items-center gap-3">
              <CheckCircle2 className="h-5 w-5 text-[#065F46] shrink-0" />
              <p className="text-sm font-medium text-emerald-950">{statusMessage}</p>
            </div>
            {activeWorkspace && (
              <div className="flex flex-wrap items-center gap-2">
                <BubbleButton
                  variant="secondary"
                  size="sm"
                  disabled={isCommitting}
                  onClick={() => handleCommitAndProceed('understand')}
                >
                  <span>Data Understanding</span>
                </BubbleButton>
                <BubbleButton
                  variant="primary"
                  size="sm"
                  disabled={isCommitting}
                  onClick={() => handleCommitAndProceed('dashboard')}
                >
                  <span>Open Dashboard</span>
                </BubbleButton>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Extracted Tables Selector & Editable Preview */}
      {activeWorkspace && activeTableMeta && activeEditable && (
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="glass-surface-elevated rounded-[28px] p-6 md:p-7 space-y-6"
        >
          {/* Multi-Sheet / Multi-Table Selector */}
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 pb-5 border-b border-orange-200/50">
            <div className="space-y-1">
              <h2 className="font-display text-xl font-bold text-slate-900">
                Extraction Review · {activeWorkspace.originalFilename}
              </h2>
              <p className="text-xs text-slate-600 font-mono tabular-nums">
                {activeWorkspace.tables.length}{' '}
                {activeWorkspace.tables.length === 1 ? 'table detected' : 'tables detected'} ·{' '}
                {formatBytes(activeWorkspace.fileSizeBytes)} · Workspace ID{' '}
                {activeWorkspace.id.slice(0, 8)}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {canUseVision && (
                <BubbleButton
                  variant="secondary"
                  size="sm"
                  disabled={isReextracting}
                  onClick={handleReextractWithVision}
                >
                  <Sparkles className="h-4 w-4 text-[#F97316]" />
                  <span>
                    {isReextracting ? 'Running AI Vision...' : 'Enhance with AI Vision'}
                  </span>
                </BubbleButton>
              )}

              <BubbleButton
                variant="secondary"
                size="md"
                disabled={isCommitting}
                onClick={() => handleCommitAndProceed('understand')}
              >
                <Sparkles className="h-4 w-4 text-[#065F46]" />
                <span>
                  {isCommitting ? 'Staging & Profiling...' : 'Deep Analysis & Review'}
                </span>
              </BubbleButton>

              <BubbleButton
                variant="primary"
                size="md"
                disabled={isCommitting}
                onClick={() => handleCommitAndProceed('dashboard')}
              >
                <BarChart3 className="h-4 w-4" />
                <span>
                  {isCommitting
                    ? 'Building Dashboard...'
                    : effectiveSelectedIds.length > 1
                      ? `Combine (${effectiveSelectedIds.length}) & Open Dashboard`
                      : 'Build Interactive Dashboard'}
                </span>
              </BubbleButton>

              <BubbleButton
                variant="accent"
                size="md"
                disabled={isCommitting}
                onClick={() => handleCommitAndProceed('report')}
              >
                <FileText className="h-4 w-4" />
                <span>Formal Report</span>
              </BubbleButton>
            </div>
          </div>

          {/* Multi-table selection + combine controls */}
          {activeWorkspace.tables.length > 1 && (
            <div className="rounded-2xl border border-orange-200/70 bg-orange-50/40 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Layers className="h-4 w-4 text-[#065F46]" />
                  <span>Choose or Combine Detected Sheets &amp; Tables</span>
                </div>

                {effectiveSelectedIds.length > 1 && (
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="inline-flex rounded-xl bg-white p-1 border border-orange-200/70">
                      <button
                        type="button"
                        onClick={() => {
                          playPopSound();
                          setCombineMode('append');
                        }}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer transition-colors ${
                          combineMode === 'append'
                            ? 'bg-[#065F46] text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Stack / Append Rows
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          playPopSound();
                          setCombineMode('join');
                        }}
                        disabled={sharedJoinKeys.length === 0}
                        title={
                          sharedJoinKeys.length === 0
                            ? 'Tables must share a column name to join'
                            : 'Left join on shared column'
                        }
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                          combineMode === 'join'
                            ? 'bg-[#F97316] text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Join on Shared Key
                      </button>
                    </div>

                    {combineMode === 'join' && sharedJoinKeys.length > 0 && (
                      <select
                        aria-label="Join key column"
                        value={joinKeyColumn || sharedJoinKeys[0]}
                        onChange={(e) => setJoinKeyColumn(e.target.value)}
                        className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-700"
                      >
                        {sharedJoinKeys.map((k) => (
                          <option key={k} value={k}>
                            Key: {k}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-2.5">
                {activeWorkspace.tables.map((t) => {
                  const isChecked = effectiveSelectedIds.includes(t.id);
                  const isViewing = activeTableMeta.id === t.id;
                  return (
                    <div
                      key={t.id}
                      className={`flex items-center gap-2 rounded-2xl border px-3 py-2 text-xs transition-colors ${
                        isViewing
                          ? 'border-[#065F46] bg-emerald-50/80 text-slate-900'
                          : 'border-orange-200/80 bg-white text-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleTableSelection(t.id)}
                        aria-label={`Include ${t.name}`}
                        className="h-4 w-4 rounded accent-[#065F46] cursor-pointer"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          playPopSound();
                          setActiveTableId(t.id);
                          setSelectedRowIndices(new Set());
                        }}
                        className="font-medium whitespace-nowrap cursor-pointer hover:text-[#065F46]"
                      >
                        {t.name} ({t.totalRowCount.toLocaleString()} × {t.headers.length})
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Active Table Metadata & Warnings */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 font-mono tabular-nums">
              <span className="font-semibold text-slate-900 font-sans">
                {activeTableMeta.name}
              </span>
              <span aria-hidden="true">·</span>
              <span>{activeTableMeta.sourceLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{Math.round(activeTableMeta.confidence * 100)}% extraction confidence</span>
              <span aria-hidden="true">·</span>
              <span>{activeTableMeta.totalRowCount.toLocaleString()} rows</span>
              <span aria-hidden="true">·</span>
              <span>{activeEditable.headers.length} columns</span>
            </div>

            {/* Inline Table Editing Toolbar */}
            <div className="flex flex-wrap items-center gap-2">
              <BubbleButton
                variant="secondary"
                size="sm"
                onClick={handlePromoteFirstRowToHeaders}
                disabled={activeEditable.rows.length < 2}
              >
                <ArrowDownUp className="h-3.5 w-3.5" />
                <span>Use Row 1 as Headers</span>
              </BubbleButton>

              <BubbleButton variant="secondary" size="sm" onClick={handleDemoteHeadersToRow}>
                <span>Demote Headers to Row 1</span>
              </BubbleButton>

              <BubbleButton variant="secondary" size="sm" onClick={handleAddRow}>
                <Plus className="h-3.5 w-3.5" />
                <span>Add Row</span>
              </BubbleButton>

              {selectedRowIndices.size > 0 && (
                <BubbleButton variant="danger" size="sm" onClick={handleDeleteSelectedRows}>
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete ({selectedRowIndices.size})</span>
                </BubbleButton>
              )}

              <BubbleButton variant="ghost" size="sm" onClick={handleResetEdits}>
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset</span>
              </BubbleButton>
            </div>
          </div>

          {activeTableMeta.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/75 px-4 py-3 text-xs text-amber-900 space-y-1">
              {activeTableMeta.warnings.map((w, idx) => (
                <p key={idx}>{w}</p>
              ))}
            </div>
          )}

          {/* Editable Data Preview Grid */}
          <div className="overflow-x-auto rounded-2xl border border-orange-200/70 bg-white">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-orange-50/60 border-b border-orange-200/70">
                <tr>
                  <th className="w-10 px-3 py-2.5 text-center font-mono text-slate-400">#</th>
                  {activeEditable.headers.map((header, colIdx) => (
                    <th
                      key={colIdx}
                      className="min-w-[140px] px-2 py-2 border-l border-orange-100"
                    >
                      <input
                        type="text"
                        value={header}
                        aria-label={`Column ${colIdx + 1} header`}
                        onChange={(e) => handleHeaderEdit(colIdx, e.target.value)}
                        className="w-full rounded-lg bg-white px-2 py-1 font-display text-xs font-semibold text-slate-900 border border-transparent hover:border-orange-300 focus:border-[#065F46] focus:outline-none"
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeEditable.rows.slice(0, 50).map((row, rowIdx) => {
                  const isRowSelected = selectedRowIndices.has(rowIdx);
                  return (
                    <tr
                      key={rowIdx}
                      className={isRowSelected ? 'bg-orange-50/75' : 'hover:bg-orange-50/35'}
                    >
                      <td className="px-3 py-1.5 text-center font-mono tabular-nums text-slate-400">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isRowSelected}
                            onChange={() => {
                              setSelectedRowIndices((prev) => {
                                const next = new Set(prev);
                                if (next.has(rowIdx)) next.delete(rowIdx);
                                else next.add(rowIdx);
                                return next;
                              });
                            }}
                            aria-label={`Select row ${rowIdx + 1}`}
                            className="h-3.5 w-3.5 rounded accent-[#065F46]"
                          />
                          <span>{rowIdx + 1}</span>
                        </label>
                      </td>
                      {activeEditable.headers.map((_, colIdx) => {
                        const cellVal = row[colIdx] ?? '';
                        const numeric = isNumericCell(cellVal);
                        return (
                          <td key={colIdx} className="px-1.5 py-1 border-l border-slate-100">
                            <input
                              type="text"
                              value={cellVal}
                              aria-label={`Row ${rowIdx + 1} Column ${colIdx + 1}`}
                              onChange={(e) => handleCellEdit(rowIdx, colIdx, e.target.value)}
                              className={`w-full rounded px-2 py-1 text-xs text-slate-800 bg-transparent hover:bg-white focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#065F46] ${
                                numeric ? 'text-right font-mono tabular-nums' : 'text-left'
                              }`}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {activeEditable.rows.length > 50 && (
            <p className="text-xs text-slate-500 font-mono tabular-nums">
              Showing first 50 editable rows in grid ({activeTableMeta.totalRowCount.toLocaleString()}{' '}
              total rows staged on confirmation).
            </p>
          )}
        </motion.section>
      )}
    </div>
  );
}
