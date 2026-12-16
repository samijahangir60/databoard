import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  GitBranch,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { BubbleButton } from './BubbleButton';
import { playPopSound, playSuccessChime } from '../utils/sound';
import {
  SEMANTIC_TYPES,
  type ColumnProfile,
  type SemanticType,
  type WorkspaceDetail,
} from '../types/workspace';

interface DataUnderstandingViewProps {
  workspace: WorkspaceDetail;
  isProfiling: boolean;
  onRunProfiling: () => Promise<void>;
  onWorkspaceUpdated: (ws: WorkspaceDetail) => void;
  onOpenDashboard: () => void;
}

const ANALYSIS_STAGES = [
  'Streaming staged records from SQLite storage',
  'Detecting 12 semantic column types, distributions & IQR outliers',
  'Computing Pearson correlations, hierarchies & derived columns',
  'Masking PII and generating AI semantic names & explanations',
];

export function DataUnderstandingView({
  workspace,
  isProfiling,
  onRunProfiling,
  onWorkspaceUpdated,
  onOpenDashboard,
}: DataUnderstandingViewProps) {
  const [stageIdx, setStageIdx] = useState(0);
  const [localProfiles, setLocalProfiles] = useState<ColumnProfile[]>(workspace.profiles ?? []);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (workspace.profiles) {
      setLocalProfiles(workspace.profiles);
    }
  }, [workspace.profiles]);

  useEffect(() => {
    if (!isProfiling) {
      setStageIdx(0);
      return;
    }
    const timer = window.setInterval(() => {
      setStageIdx((prev) => (prev < ANALYSIS_STAGES.length - 1 ? prev + 1 : prev));
    }, 950);
    return () => window.clearInterval(timer);
  }, [isProfiling]);

  const updateProfile = (colKey: string, patch: Partial<ColumnProfile>) => {
    setLocalProfiles((prev) =>
      prev.map((p) => (p.columnKey === colKey ? { ...p, ...patch } : p))
    );
  };

  const handleToggleAccept = (col: ColumnProfile) => {
    playPopSound();
    if (col.predictionAccepted) {
      updateProfile(col.columnKey, {
        predictionAccepted: false,
        finalName: col.originalName,
        finalType: col.detectedType,
      });
    } else {
      updateProfile(col.columnKey, {
        predictionAccepted: true,
        finalName: col.suggestedName,
      });
    }
  };

  const handleBuildDashboard = async () => {
    setErrorMsg(null);
    setIsSaving(true);
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspace.id)}/review-columns`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profiles: localProfiles }),
        }
      );
      const data = (await res.json()) as { workspace?: WorkspaceDetail; error?: string };
      if (!res.ok || !data.workspace) {
        throw new Error(data.error || 'Failed to save column review.');
      }
      playSuccessChime();
      onWorkspaceUpdated(data.workspace);
      onOpenDashboard();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to build dashboard.');
    } finally {
      setIsSaving(false);
    }
  };

  if (isProfiling || !workspace.profiles || workspace.profiles.length === 0) {
    return (
      <div className="mx-auto max-w-[1000px] px-6 py-12">
        <div className="bubble-panel-orange rounded-[28px] p-8 md:p-10 space-y-8">
          <div className="space-y-2">
            <p className="text-xs font-semibold tracking-wide text-[#F97316]">
              Stage 2 · Deep Statistical &amp; Semantic Profiling
            </p>
            <h1 className="font-display text-2xl md:text-3xl font-bold text-slate-900">
              {isProfiling
                ? `Analyzing "${workspace.name}"...`
                : `Ready to profile "${workspace.name}"`}
            </h1>
            <p className="text-sm text-slate-600">
              All numbers are computed deterministically by Python statistical routines. Only
              masked summaries and ranges are shared with Gemini for semantic interpretation.
            </p>
          </div>

          {isProfiling ? (
            <div className="space-y-4">
              {ANALYSIS_STAGES.map((label, idx) => {
                const done = idx < stageIdx;
                const active = idx === stageIdx;
                return (
                  <motion.div
                    key={label}
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: idx * 0.08 }}
                    className={`flex items-center gap-4 rounded-2xl border p-4 transition-colors ${
                      active
                        ? 'border-orange-300 bg-white shadow-sm'
                        : done
                          ? 'border-emerald-200 bg-emerald-50/70'
                          : 'border-slate-200/70 bg-white/50 opacity-60'
                    }`}
                  >
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-mono text-xs font-semibold ${
                        done
                          ? 'bg-[#065F46] text-white'
                          : active
                            ? 'bg-[#F97316] text-white'
                            : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {done ? <Check className="h-4 w-4" /> : idx + 1}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-900">{label}</p>
                      {active && (
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-orange-100">
                          <motion.div
                            className="h-full bg-[#F97316]"
                            initial={{ x: '-100%' }}
                            animate={{ x: '100%' }}
                            transition={{ repeat: Infinity, duration: 1.0, ease: 'easeInOut' }}
                          />
                        </div>
                      )}
                    </div>
                  </motion.div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-4">
              <BubbleButton variant="accent" size="lg" onClick={onRunProfiling}>
                <Sparkles className="h-4 w-4" />
                <span>Run Deep Analysis Now</span>
              </BubbleButton>
            </div>
          )}
        </div>
      </div>
    );
  }

  const quality = workspace.quality;
  const relationships = workspace.relationships ?? [];
  const aiNotice = workspace.dashboard?.insights?.aiNotice;

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-8 space-y-8">
      {/* Header Banner */}
      <section className="bubble-panel-orange rounded-[28px] p-6 md:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="space-y-2 max-w-3xl">
          <p className="text-xs font-semibold tracking-wide text-[#F97316]">
            Stage 2 · Data Understanding &amp; Schema Verification
          </p>
          <h1 className="font-display text-2xl md:text-3xl font-bold text-slate-900 [text-wrap:balance]">
            Review inferred column meanings, statistical distributions &amp; relationships
          </h1>
          <p className="text-sm text-slate-600">
            Rename any column, override its semantic type, or reject AI suggestions before building
            your interactive dashboard.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <BubbleButton variant="secondary" size="md" onClick={onRunProfiling}>
            <RotateCcw className="h-4 w-4" />
            <span>Re-Profile</span>
          </BubbleButton>

          <BubbleButton
            variant="primary"
            size="lg"
            disabled={isSaving}
            onClick={handleBuildDashboard}
          >
            <span>{isSaving ? 'Building Dashboard...' : 'Approve & Build Dashboard'}</span>
            <ArrowRight className="h-4 w-4" />
          </BubbleButton>
        </div>
      </section>

      {errorMsg && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {aiNotice && (
        <div className="rounded-2xl border border-orange-200 bg-orange-50/80 p-4 text-xs text-orange-950 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[#F97316]" />
          <span>{aiNotice}</span>
        </div>
      )}

      {/* Dataset Quality Strip */}
      {quality && (
        <section className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            { label: 'Verified Rows', value: quality.totalRows.toLocaleString() },
            { label: 'Profiled Columns', value: String(quality.totalColumns) },
            { label: 'Cell Completeness', value: `${quality.completenessPct.toFixed(1)}%` },
            { label: 'Duplicate Rows', value: quality.duplicateRows.toLocaleString() },
            { label: 'Quality Score', value: `${quality.qualityScore}/100` },
          ].map((stat) => (
            <div key={stat.label} className="glass-surface rounded-2xl p-4">
              <p className="text-xs text-slate-500">{stat.label}</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {stat.value}
              </p>
            </div>
          ))}
        </section>
      )}

      {/* Column Profiles Review Cards */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-bold text-slate-900">
            Column Dictionary &amp; Statistical Profiles ({localProfiles.length})
          </h2>
          <span className="text-xs text-slate-500 font-mono">
            Edit names or semantic types inline
          </span>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {localProfiles.map((col) => {
            const maxDist = Math.max(1, ...col.distribution.map((d) => d.count));
            return (
              <div
                key={col.columnKey}
                className="glass-surface rounded-[24px] p-5 space-y-4 flex flex-col justify-between"
              >
                <div className="space-y-3">
                  {/* Top Edit Row */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex-1 min-w-[200px]">
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Column Name (Original: {col.originalName})
                      </label>
                      <input
                        type="text"
                        value={col.finalName}
                        onChange={(e) =>
                          updateProfile(col.columnKey, { finalName: e.target.value })
                        }
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-display text-sm font-semibold text-slate-900 focus:border-[#065F46] focus:outline-none"
                      />
                    </div>

                    <div className="w-40">
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Semantic Type
                      </label>
                      <select
                        value={col.finalType}
                        onChange={(e) =>
                          updateProfile(col.columnKey, {
                            finalType: e.target.value as SemanticType,
                          })
                        }
                        className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-[#065F46] focus:outline-none"
                      >
                        {SEMANTIC_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Prediction Confidence & Reject/Accept */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <div className="font-mono tabular-nums">
                      Suggested: <span className="font-semibold text-slate-900">{col.suggestedName}</span>
                      {' · '}
                      <span>{col.confidence}% confidence</span>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleToggleAccept(col)}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
                        col.predictionAccepted
                          ? 'bg-emerald-50 text-[#065F46] hover:bg-emerald-100'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {col.predictionAccepted ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Accepted (Click to Reject)</span>
                        </>
                      ) : (
                        <>
                          <X className="h-3.5 w-3.5" />
                          <span>Rejected (Reverted)</span>
                        </>
                      )}
                    </button>
                  </div>

                  <p className="text-xs text-slate-700 leading-relaxed">{col.purpose}</p>
                  <p className="text-[11px] text-slate-500">
                    <span className="font-semibold text-slate-700">Evidence:</span> {col.evidence}
                  </p>
                </div>

                {/* Stats + Mini Histogram */}
                <div className="space-y-3 pt-3 border-t border-slate-900/8">
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-xs">
                    <div>
                      <span className="block text-[10px] text-slate-400">Missing</span>
                      <span className="font-mono tabular-nums font-medium text-slate-800">
                        {col.missingCount.toLocaleString()} ({col.missingPct}%)
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-400">Unique</span>
                      <span className="font-mono tabular-nums font-medium text-slate-800">
                        {col.uniqueCount.toLocaleString()}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-400">Duplicates</span>
                      <span className="font-mono tabular-nums font-medium text-slate-800">
                        {col.duplicateCount.toLocaleString()}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-400">Min</span>
                      <span className="font-mono tabular-nums font-medium text-slate-800 truncate block">
                        {col.min ?? '—'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-400">Mean / Med</span>
                      <span className="font-mono tabular-nums font-medium text-slate-800 truncate block">
                        {col.mean !== null
                          ? `${col.mean.toLocaleString()} / ${col.median?.toLocaleString() ?? '—'}`
                          : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-400">Outliers</span>
                      <span
                        className={`font-mono tabular-nums font-medium ${
                          col.outlierCount > 0 ? 'text-[#F97316]' : 'text-slate-800'
                        }`}
                      >
                        {col.outlierCount.toLocaleString()}
                      </span>
                    </div>
                  </div>

                  {col.distribution.length > 0 && (
                    <div className="flex items-end gap-1 h-10 pt-1">
                      {col.distribution.slice(0, 12).map((bin, bIdx) => (
                        <div
                          key={bIdx}
                          title={`${bin.label}: ${bin.count.toLocaleString()}`}
                          style={{
                            height: `${Math.max(12, Math.round((bin.count / maxDist) * 100))}%`,
                          }}
                          className="flex-1 rounded-t bg-[#F97316]/75 hover:bg-[#065F46] transition-colors"
                        />
                      ))}
                    </div>
                  )}

                  {col.sampleValues.length > 0 && (
                    <p className="text-[11px] text-slate-500 font-mono truncate">
                      Masked samples: {col.sampleValues.join(' · ')}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Discovered Relationships */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <GitBranch className="h-4 w-4 text-[#065F46]" />
          <h2 className="font-display text-lg font-bold text-slate-900">
            Discovered Column Relationships ({relationships.length})
          </h2>
        </div>

        {relationships.length === 0 ? (
          <div className="glass-surface rounded-2xl p-6 text-sm text-slate-600">
            No strong pairwise correlations or structural hierarchies exceeded statistical
            thresholds.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {relationships.map((rel) => (
              <div key={rel.id} className="glass-surface rounded-2xl p-5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs font-mono text-[#F97316]">
                  <span className="uppercase tracking-wide font-semibold">
                    {rel.type.replace('_', ' ')}
                  </span>
                  <span className="tabular-nums font-semibold text-[#065F46]">
                    {rel.statisticLabel}
                  </span>
                </div>
                <h3 className="font-display text-sm font-bold text-slate-900">{rel.title}</h3>
                <p className="text-xs text-slate-600 leading-relaxed">{rel.explanation}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
