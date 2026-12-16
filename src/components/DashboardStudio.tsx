import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { jsPDF } from 'jspdf';
import {
  Download,
  FileText,
  Filter,
  GripVertical,
  HelpCircle,
  Maximize2,
  Minimize2,
  Plus,
  Presentation,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { BubbleButton } from './BubbleButton';
import { EChartPanel } from './EChartPanel';
import { MapLibrePanel } from './MapLibrePanel';
import { playPopSound, playSuccessChime } from '../utils/sound';
import type {
  ChartConfigSpec,
  ChartDataPayload,
  ChartType,
  DashboardFilterState,
  KpiCardSpec,
  WorkspaceDetail,
} from '../types/workspace';

interface DashboardStudioProps {
  workspace: WorkspaceDetail;
  onChartsSaved: (charts: ChartConfigSpec[]) => void;
  onOpenReport: (captures: Record<string, string>) => void;
}

function AnimatedCounter({ value, formatted }: { value: number; formatted: string }) {
  const [display, setDisplay] = useState(formatted);

  useEffect(() => {
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || !Number.isFinite(value)) {
      setDisplay(formatted);
      return;
    }

    const prefix = formatted.match(/^[^\d-]*/)?.[0] ?? '';
    const suffix = formatted.match(/[^\d.]*$/)?.[0] ?? '';
    const hasDecimal = formatted.includes('.');
    const isShortM = formatted.endsWith('M');
    const target = isShortM ? value / 1_000_000 : value;

    const start = performance.now();
    const duration = 550;
    let raf = 0;

    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const cur = target * eased;
      if (t >= 1) {
        setDisplay(formatted);
        return;
      }
      const numStr = isShortM
        ? cur.toFixed(2)
        : hasDecimal
          ? cur.toLocaleString(undefined, { maximumFractionDigits: 2 })
          : Math.round(cur).toLocaleString();
      setDisplay(`${prefix}${numStr}${suffix}`);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, formatted]);

  return <span className="font-mono text-2xl font-bold tabular-nums text-slate-900">{display}</span>;
}

function MiniSparkline({ points }: { points: number[] }) {
  if (!points || points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = max - min || 1;
  const w = 96;
  const h = 28;
  const pts = points
    .map((v, i) => {
      const x = (i / (points.length - 1)) * w;
      const y = h - 4 - ((v - min) / range) * (h - 8);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" className="shrink-0">
      <polyline
        fill="none"
        stroke="#F97316"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  );
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function DashboardStudio({
  workspace,
  onChartsSaved,
  onOpenReport,
}: DashboardStudioProps) {
  const dash = workspace.dashboard!;
  const profiles = workspace.profiles ?? [];

  const [charts, setCharts] = useState<ChartConfigSpec[]>(dash.charts);
  const [kpis, setKpis] = useState<KpiCardSpec[]>(dash.kpis);
  const [chartPayloads, setChartPayloads] = useState<Record<string, ChartDataPayload>>({});
  const [matchedRows, setMatchedRows] = useState<number>(workspace.totalRows);
  const [isQuerying, setIsQuerying] = useState(false);

  const [filters, setFilters] = useState<DashboardFilterState>({
    search: '',
    dateColumn: dash.dateRangeBounds?.columnKey,
    dateStart: '',
    dateEnd: '',
    categoryFilters: {},
  });

  const [whyOpenId, setWhyOpenId] = useState<string | null>(null);
  const [showInsights, setShowInsights] = useState(true);
  const [presentationMode, setPresentationMode] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [draggedId, setDraggedId] = useState<string | null>(null);

  // Add chart modal state
  const [newChartType, setNewChartType] = useState<ChartType>('bar');
  const [newChartTitle, setNewChartTitle] = useState('');
  const [newXCol, setNewXCol] = useState(profiles[0]?.columnKey ?? '');
  const [newYCol, setNewYCol] = useState(
    profiles.find((p) => ['numeric', 'currency', 'percentage'].includes(p.finalType))?.columnKey ??
      ''
  );

  const captureCallbacks = useRef<Record<string, () => string | null>>({});
  const registerCapture = (chartId: string, fn: (() => string | null) | null) => {
    if (fn) captureCallbacks.current[chartId] = fn;
    else delete captureCallbacks.current[chartId];
  };

  const dashboardRootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCharts(dash.charts);
    setKpis(dash.kpis);
  }, [workspace.id, dash.charts, dash.kpis]);

  const runFilteredQuery = async (
    nextFilters: DashboardFilterState,
    nextCharts: ChartConfigSpec[]
  ) => {
    setIsQuerying(true);
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspace.id)}/dashboard/query`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filters: nextFilters, charts: nextCharts }),
        }
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        matchedRows: number;
        kpis: KpiCardSpec[];
        chartPayloads: Record<string, ChartDataPayload>;
      };
      setMatchedRows(data.matchedRows);
      setKpis(data.kpis);
      setChartPayloads(data.chartPayloads);
    } finally {
      setIsQuerying(false);
    }
  };

  useEffect(() => {
    runFilteredQuery(filters, charts);
  }, [workspace.id, filters, charts.length, charts.map((c) => `${c.id}:${c.chartType}:${c.xColumn}:${c.yColumn}`).join('|')]);

  const persistCharts = async (nextCharts: ChartConfigSpec[]) => {
    setCharts(nextCharts);
    onChartsSaved(nextCharts);
    await fetch(`/api/workspaces/${encodeURIComponent(workspace.id)}/dashboard`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ charts: nextCharts }),
    });
  };

  const handleCrossFilter = (colKey: string, value: string) => {
    playPopSound();
    setFilters((prev) => {
      const current = prev.categoryFilters[colKey] ?? [];
      const exists = current.includes(value);
      const updated = exists ? current.filter((v) => v !== value) : [value];
      const nextCatFilters = { ...prev.categoryFilters };
      if (updated.length === 0) delete nextCatFilters[colKey];
      else nextCatFilters[colKey] = updated;
      return { ...prev, categoryFilters: nextCatFilters };
    });
  };

  const activeFilterCount = useMemo(() => {
    let n = filters.search ? 1 : 0;
    if (filters.dateStart || filters.dateEnd) n += 1;
    Object.values(filters.categoryFilters).forEach((arr) => {
      if (arr.length > 0) n += 1;
    });
    return n;
  }, [filters]);

  const clearAllFilters = () => {
    playPopSound();
    setFilters({
      search: '',
      dateColumn: dash.dateRangeBounds?.columnKey,
      dateStart: '',
      dateEnd: '',
      categoryFilters: {},
    });
  };

  const handleDropReorder = (targetId: string) => {
    if (!draggedId || draggedId === targetId) return;
    playPopSound();
    const list = [...charts];
    const fromIdx = list.findIndex((c) => c.id === draggedId);
    const toIdx = list.findIndex((c) => c.id === targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    persistCharts(list.map((c, idx) => ({ ...c, order: idx + 1 })));
    setDraggedId(null);
  };

  const handleAddChart = () => {
    playSuccessChime();
    const xName = profiles.find((p) => p.columnKey === newXCol)?.finalName ?? 'Dimension';
    const yName = profiles.find((p) => p.columnKey === newYCol)?.finalName ?? 'Measure';
    const newSpec: ChartConfigSpec = {
      id: `chart_${Date.now()}`,
      title: newChartTitle.trim() || `${yName} by ${xName}`,
      chartType: newChartType,
      supportedTypes: ['bar', 'hbar', 'line', 'area', 'donut', 'scatter', 'histogram'],
      whyThisChart: `User-added ${newChartType} visualization comparing ${yName} across ${xName}.`,
      xColumn: newXCol || undefined,
      yColumn: newYCol || undefined,
      colSpan: 1,
      heightPx: 340,
      order: charts.length + 1,
    };
    persistCharts([...charts, newSpec]);
    setShowAddModal(false);
    setNewChartTitle('');
  };

  const captureAllFigures = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const ch of charts) {
      const fn = captureCallbacks.current[ch.id];
      const url = fn?.();
      if (url) out[ch.id] = url;
    }
    return out;
  };

  const handleExportPNG = async () => {
    playPopSound();
    const captures = captureAllFigures();
    const entries = charts.filter((c) => captures[c.id]);

    const canvas = document.createElement('canvas');
    const W = 1600;
    const rowH = 520;
    const headerH = 220;
    const rowsNeeded = Math.max(1, Math.ceil(entries.length / 2));
    canvas.width = W;
    canvas.height = headerH + rowsNeeded * rowH + 60;

    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#FFFAF5';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Header
    ctx.fillStyle = '#065F46';
    ctx.fillRect(0, 0, W, 16);
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText(`InsightForge Dashboard · ${workspace.name}`, 48, 72);
    ctx.fillStyle = '#475569';
    ctx.font = '18px sans-serif';
    ctx.fillText(
      `${matchedRows.toLocaleString()} records · Generated ${new Date().toLocaleDateString()}`,
      48,
      104
    );

    // KPI boxes
    kpis.slice(0, 4).forEach((k, idx) => {
      const kx = 48 + idx * 380;
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#FED7AA';
      ctx.lineWidth = 2;
      ctx.fillRect(kx, 128, 360, 78);
      ctx.strokeRect(kx, 128, 360, 78);
      ctx.fillStyle = '#64748B';
      ctx.font = '14px sans-serif';
      ctx.fillText(k.label, kx + 16, 152);
      ctx.fillStyle = '#0F172A';
      ctx.font = 'bold 26px monospace';
      ctx.fillText(k.formattedValue, kx + 16, 186);
    });

    await Promise.all(
      entries.map(
        (ch, idx) =>
          new Promise<void>((resolve) => {
            const img = new Image();
            img.onload = () => {
              const col = idx % 2;
              const row = Math.floor(idx / 2);
              const x = 48 + col * 764;
              const y = headerH + row * rowH;
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(x, y, 740, 490);
              ctx.strokeStyle = '#E2E8F0';
              ctx.strokeRect(x, y, 740, 490);
              ctx.fillStyle = '#0F172A';
              ctx.font = 'bold 18px sans-serif';
              ctx.fillText(ch.title, x + 20, y + 34);
              ctx.drawImage(img, x + 16, y + 52, 708, 420);
              resolve();
            };
            img.onerror = () => resolve();
            img.src = captures[ch.id];
          })
      )
    );

    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `${workspace.name.replace(/\s+/g, '_')}_dashboard.png`;
    a.click();
    playSuccessChime();
  };

  const handleExportPDF = () => {
    playPopSound();
    const captures = captureAllFigures();
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pw = doc.internal.pageSize.getWidth();

    doc.setFillColor(6, 95, 70);
    doc.rect(0, 0, pw, 6, 'F');
    doc.setFontSize(18);
    doc.setTextColor(15, 23, 42);
    doc.text(`InsightForge Dashboard — ${workspace.name}`, 14, 18);
    doc.setFontSize(10);
    doc.setTextColor(71, 85, 105);
    doc.text(`${matchedRows.toLocaleString()} records · ${new Date().toLocaleDateString()}`, 14, 24);

    // KPI row
    kpis.slice(0, 4).forEach((k, idx) => {
      const kx = 14 + idx * 68;
      doc.setDrawColor(253, 186, 116);
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(kx, 29, 64, 20, 2, 2, 'FD');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(k.label, kx + 4, 35);
      doc.setFontSize(13);
      doc.setTextColor(15, 23, 42);
      doc.text(k.formattedValue, kx + 4, 44);
    });

    let x = 14;
    let y = 56;
    const cardW = 132;
    const cardH = 68;

    charts.forEach((ch, idx) => {
      const imgUrl = captures[ch.id];
      if (!imgUrl) return;
      if (idx > 0 && idx % 4 === 0) {
        doc.addPage();
        x = 14;
        y = 18;
      }
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(x, y, cardW, cardH, 2, 2, 'S');
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      doc.text(ch.title.slice(0, 56), x + 4, y + 6);
      doc.addImage(imgUrl, 'PNG', x + 3, y + 9, cardW - 6, cardH - 12);

      if (x === 14) {
        x = 152;
      } else {
        x = 14;
        y += cardH + 6;
      }
    });

    doc.save(`${workspace.name.replace(/\s+/g, '_')}_dashboard.pdf`);
    playSuccessChime();
  };

  const handleExportStandaloneHtml = () => {
    playPopSound();
    const captures = captureAllFigures();
    const kpiHtml = kpis
      .map(
        (k) =>
          `<div class="kpi"><div class="kpi-l">${escapeHtml(k.label)}</div><div class="kpi-v">${escapeHtml(k.formattedValue)}</div><div class="kpi-s">${escapeHtml(k.subtext)}</div></div>`
      )
      .join('');
    const chartHtml = charts
      .map((c) => {
        const img = captures[c.id];
        return `<div class="card"><h3>${escapeHtml(c.title)}</h3><p class="why">${escapeHtml(c.whyThisChart)}</p>${
          img ? `<img src="${img}" alt="${escapeHtml(c.title)}"/>` : '<p>Interactive layer</p>'
        }</div>`;
      })
      .join('');
    const insightsHtml = `<ul>${dash.insights.keyFindings
      .map((f) => `<li>${escapeHtml(f)}</li>`)
      .join('')}</ul>`;

    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(workspace.name)} — InsightForge Snapshot</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;background:#fffaf5;color:#0f172a;margin:0;padding:32px;}
.wrap{max-width:1280px;margin:0 auto;}
h1{margin:0 0 6px;font-size:28px;} .meta{color:#475569;font-size:13px;margin-bottom:24px;}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin-bottom:24px;}
.kpi{background:#fff;border:1px solid #fed7aa;border-radius:16px;padding:16px;}
.kpi-l{font-size:12px;color:#64748b;} .kpi-v{font-size:26px;font-weight:700;margin:6px 0;} .kpi-s{font-size:12px;color:#065f46;}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(480px,1fr));gap:20px;}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:20px;padding:20px;}
.card h3{margin:0 0 6px;font-size:16px;} .why{font-size:12px;color:#64748b;margin:0 0 12px;}
.card img{width:100%;height:auto;border-radius:10px;}
.insights{background:#fff;border:1px solid #d1fae5;border-radius:20px;padding:20px;margin-top:24px;}
</style></head><body><div class="wrap">
<h1>InsightForge · ${escapeHtml(workspace.name)}</h1>
<div class="meta">${matchedRows.toLocaleString()} records · Exported ${escapeHtml(new Date().toLocaleString())}</div>
<div class="kpis">${kpiHtml}</div>
<div class="grid">${chartHtml}</div>
<div class="insights"><h3>Key Findings</h3>${insightsHtml}</div>
</div></body></html>`;

    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${workspace.name.replace(/\s+/g, '_')}_snapshot.html`;
    a.click();
    URL.revokeObjectURL(url);
    playSuccessChime();
  };

  const toggleFullscreen = async () => {
    playPopSound();
    if (!document.fullscreenElement && dashboardRootRef.current) {
      await dashboardRootRef.current.requestFullscreen().catch(() => {});
      setPresentationMode(true);
    } else if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      setPresentationMode(false);
    } else {
      setPresentationMode(!presentationMode);
    }
  };

  return (
    <div
      ref={dashboardRootRef}
      className={`${
        presentationMode
          ? 'fixed inset-0 z-50 overflow-y-auto bg-[#FFFAF5] px-8 py-6'
          : 'mx-auto max-w-[1440px] px-6 py-8'
      } space-y-6`}
    >
      {/* Top Studio Header & Exports */}
      <div className="bubble-panel-orange rounded-[28px] p-5 md:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold tracking-wide text-[#F97316]">
            Stage 3 · Interactive Analytics Dashboard
          </p>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            {workspace.name}
          </h1>
          <p className="text-xs text-slate-600 font-mono tabular-nums">
            Showing {matchedRows.toLocaleString()} of {workspace.totalRows.toLocaleString()} verified
            rows · {charts.length} smart visualizations
            {isQuerying ? ' · Updating...' : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <BubbleButton
            variant="secondary"
            size="sm"
            onClick={() => setShowAddModal(true)}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Chart</span>
          </BubbleButton>

          <BubbleButton
            variant="secondary"
            size="sm"
            onClick={() => setShowInsights((v) => !v)}
          >
            <Sparkles className="h-3.5 w-3.5 text-[#F97316]" />
            <span>{showInsights ? 'Hide AI Insights' : 'AI Insights'}</span>
          </BubbleButton>

          <BubbleButton variant="secondary" size="sm" onClick={handleExportPNG}>
            <Download className="h-3.5 w-3.5" />
            <span>PNG</span>
          </BubbleButton>

          <BubbleButton variant="secondary" size="sm" onClick={handleExportPDF}>
            <Download className="h-3.5 w-3.5" />
            <span>PDF</span>
          </BubbleButton>

          <BubbleButton variant="secondary" size="sm" onClick={handleExportStandaloneHtml}>
            <Download className="h-3.5 w-3.5" />
            <span>HTML</span>
          </BubbleButton>

          <BubbleButton variant="secondary" size="sm" onClick={toggleFullscreen}>
            {presentationMode ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" />
                <span>Exit Present</span>
              </>
            ) : (
              <>
                <Presentation className="h-3.5 w-3.5" />
                <span>Present</span>
              </>
            )}
          </BubbleButton>

          <BubbleButton
            variant="primary"
            size="md"
            onClick={() => onOpenReport(captureAllFigures())}
          >
            <FileText className="h-4 w-4" />
            <span>Generate Formal Report</span>
          </BubbleButton>
        </div>
      </div>

      {/* Global Filter Bar */}
      {!presentationMode && (
        <div className="glass-surface rounded-2xl p-4 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={filters.search}
              onChange={(e) => setFilters((p) => ({ ...p, search: e.target.value }))}
              placeholder="Search across dataset records..."
              className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-[#065F46] focus:outline-none"
            />
          </div>

          {dash.dateRangeBounds && (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500 whitespace-nowrap">{dash.dateRangeBounds.label}:</span>
              <input
                type="date"
                value={filters.dateStart || ''}
                onChange={(e) => setFilters((p) => ({ ...p, dateStart: e.target.value }))}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                value={filters.dateEnd || ''}
                onChange={(e) => setFilters((p) => ({ ...p, dateEnd: e.target.value }))}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
          )}

          {dash.filterFacets.map((facet) => {
            const activeVals = filters.categoryFilters[facet.columnKey] ?? [];
            return (
              <select
                key={facet.columnKey}
                aria-label={`Filter by ${facet.label}`}
                value={activeVals[0] ?? ''}
                onChange={(e) => {
                  const v = e.target.value;
                  setFilters((prev) => {
                    const nextCats = { ...prev.categoryFilters };
                    if (!v) delete nextCats[facet.columnKey];
                    else nextCats[facet.columnKey] = [v];
                    return { ...prev, categoryFilters: nextCats };
                  });
                }}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-[#065F46] focus:outline-none"
              >
                <option value="">All {facet.label}</option>
                {facet.values.map((val) => (
                  <option key={val} value={val}>
                    {val}
                  </option>
                ))}
              </select>
            );
          })}

          {activeFilterCount > 0 && (
            <BubbleButton variant="accent" size="sm" onClick={clearAllFilters}>
              <Filter className="h-3.5 w-3.5" />
              <span>Clear Filters ({activeFilterCount})</span>
            </BubbleButton>
          )}
        </div>
      )}

      {/* KPI Cards Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((kpi, idx) => (
          <motion.div
            key={kpi.id}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: idx * 0.05 }}
            className="glass-surface rounded-[22px] p-5 flex items-center justify-between gap-3"
          >
            <div className="min-w-0 space-y-1">
              <p className="text-xs font-medium text-slate-500 truncate">{kpi.label}</p>
              <AnimatedCounter value={kpi.numericValue} formatted={kpi.formattedValue} />
              <p className="text-[11px] text-[#065F46] font-mono tabular-nums truncate">
                {kpi.subtext}
              </p>
            </div>
            <MiniSparkline points={kpi.sparkline} />
          </motion.div>
        ))}
      </section>

      {/* Main Dashboard Grid + Optional AI Insights Panel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div
          className={`${
            showInsights && !presentationMode ? 'xl:col-span-9' : 'xl:col-span-12'
          } grid grid-cols-1 lg:grid-cols-2 gap-6`}
        >
          {charts.map((spec, idx) => {
            const payload = chartPayloads[spec.id];
            const isWhyOpen = whyOpenId === spec.id;
            return (
              <motion.article
                key={spec.id}
                layout
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: idx * 0.05 }}
                draggable={!presentationMode}
                onDragStart={() => setDraggedId(spec.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => handleDropReorder(spec.id)}
                className={`glass-surface-elevated rounded-[24px] p-5 space-y-3 ${
                  spec.colSpan === 2 ? 'lg:col-span-2' : 'lg:col-span-1'
                }`}
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-900/8">
                  <div className="flex items-center gap-2 min-w-0">
                    {!presentationMode && (
                      <span
                        title="Drag card to reorder"
                        className="text-slate-400 hover:text-slate-700 cursor-grab active:cursor-grabbing"
                      >
                        <GripVertical className="h-4 w-4" />
                      </span>
                    )}
                    <h3 className="font-display text-sm font-bold text-slate-900 truncate">
                      {spec.title}
                    </h3>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!presentationMode && spec.supportedTypes.length > 1 && (
                      <select
                        aria-label="Change chart type"
                        value={spec.chartType}
                        onChange={(e) => {
                          playPopSound();
                          const nextType = e.target.value as ChartType;
                          persistCharts(
                            charts.map((c) =>
                              c.id === spec.id ? { ...c, chartType: nextType } : c
                            )
                          );
                        }}
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 focus:outline-none"
                      >
                        {spec.supportedTypes.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    )}

                    {!presentationMode && (
                      <button
                        type="button"
                        title={spec.colSpan === 2 ? 'Resize to half width' : 'Expand to full width'}
                        onClick={() => {
                          playPopSound();
                          persistCharts(
                            charts.map((c) =>
                              c.id === spec.id
                                ? { ...c, colSpan: c.colSpan === 2 ? 1 : 2 }
                                : c
                            )
                          );
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                      >
                        {spec.colSpan === 2 ? (
                          <Minimize2 className="h-3.5 w-3.5" />
                        ) : (
                          <Maximize2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      title="Why this chart?"
                      onClick={() => {
                        playPopSound();
                        setWhyOpenId(isWhyOpen ? null : spec.id);
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
                        isWhyOpen
                          ? 'bg-[#065F46] text-white'
                          : 'bg-orange-50 text-[#EA580C] hover:bg-orange-100'
                      }`}
                    >
                      <HelpCircle className="h-3 w-3" />
                      <span>Why?</span>
                    </button>

                    {!presentationMode && charts.length > 1 && (
                      <button
                        type="button"
                        title="Remove chart"
                        onClick={() => {
                          playPopSound();
                          persistCharts(charts.filter((c) => c.id !== spec.id));
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Why This Chart Explanation */}
                <AnimatePresence>
                  {isWhyOpen && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="rounded-xl bg-emerald-50/80 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-950"
                    >
                      <span className="font-semibold">Why this chart: </span>
                      {spec.whyThisChart}
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Visualization Body */}
                {spec.chartType === 'map' ? (
                  <MapLibrePanel
                    spec={spec}
                    data={payload}
                    onRegisterCapture={registerCapture}
                  />
                ) : (
                  <EChartPanel
                    spec={spec}
                    data={payload}
                    onCrossFilter={handleCrossFilter}
                    onRegisterCapture={registerCapture}
                  />
                )}
              </motion.article>
            );
          })}
        </div>

        {/* AI Insights Side Panel */}
        {showInsights && !presentationMode && (
          <aside className="xl:col-span-3 bubble-panel-orange rounded-[24px] p-5 space-y-5">
            <div className="space-y-1 pb-3 border-b border-orange-200/70">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F97316]">
                <Sparkles className="h-4 w-4" />
                <span>AI Insights &amp; Actions</span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                {dash.insights.executiveSummary}
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="font-display text-xs font-bold uppercase tracking-wide text-[#065F46]">
                Key Findings
              </h3>
              <ul className="space-y-2 text-xs text-slate-700 leading-relaxed">
                {dash.insights.keyFindings.map((f, i) => (
                  <li key={i} className="rounded-xl bg-white/80 p-2.5 border border-orange-100">
                    {f}
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2">
              <h3 className="font-display text-xs font-bold uppercase tracking-wide text-[#EA580C]">
                Detected Anomalies
              </h3>
              <ul className="space-y-2 text-xs text-slate-700 leading-relaxed">
                {dash.insights.anomalies.map((a, i) => (
                  <li key={i} className="rounded-xl bg-white/80 p-2.5 border border-orange-100">
                    {a}
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2">
              <h3 className="font-display text-xs font-bold uppercase tracking-wide text-slate-900">
                Recommended Actions
              </h3>
              <ul className="space-y-2 text-xs text-slate-700 leading-relaxed">
                {dash.insights.recommendedActions.map((r, i) => (
                  <li key={i} className="rounded-xl bg-emerald-50/75 p-2.5 border border-emerald-200/70">
                    {r}
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        )}
      </div>

      {/* Add Chart Modal */}
      <AnimatePresence>
        {showAddModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-md rounded-[24px] bg-white p-6 shadow-2xl border border-orange-200 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-bold text-slate-900">Add Custom Chart</h3>
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Chart Title</label>
                  <input
                    type="text"
                    value={newChartTitle}
                    onChange={(e) => setNewChartTitle(e.target.value)}
                    placeholder="e.g. Revenue Breakdown"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">Chart Type</label>
                  <select
                    value={newChartType}
                    onChange={(e) => setNewChartType(e.target.value as ChartType)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2"
                  >
                    <option value="bar">Bar Chart</option>
                    <option value="hbar">Horizontal Bar Chart</option>
                    <option value="line">Line Chart</option>
                    <option value="area">Area Chart</option>
                    <option value="donut">Donut Chart</option>
                    <option value="histogram">Histogram</option>
                    <option value="scatter">Scatter Plot</option>
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">Dimension / X Column</label>
                  <select
                    value={newXCol}
                    onChange={(e) => setNewXCol(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2"
                  >
                    {profiles.map((p) => (
                      <option key={p.columnKey} value={p.columnKey}>
                        {p.finalName} ({p.finalType})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">Measure / Y Column</label>
                  <select
                    value={newYCol}
                    onChange={(e) => setNewYCol(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2"
                  >
                    <option value="">Record Count</option>
                    {profiles
                      .filter((p) => p.finalType !== 'ID')
                      .map((p) => (
                        <option key={p.columnKey} value={p.columnKey}>
                          {p.finalName} ({p.finalType})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <BubbleButton variant="secondary" size="sm" onClick={() => setShowAddModal(false)}>
                  <span>Cancel</span>
                </BubbleButton>
                <BubbleButton variant="primary" size="sm" onClick={handleAddChart}>
                  <span>Add to Dashboard</span>
                </BubbleButton>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
