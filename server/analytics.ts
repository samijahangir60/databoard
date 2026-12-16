import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DB_PATH, db, getWorkspaceTableName } from './db.ts';
import { enrichSemanticsWithGemini } from './gemini.ts';
import type {
  AIInsightsBundle,
  ChartConfigSpec,
  ChartDataPayload,
  ChartType,
  ColumnProfile,
  DashboardFilterState,
  DashboardState,
  DatasetQualitySummary,
  KpiCardSpec,
  RelationshipFinding,
} from '../src/types/workspace.ts';

function validateColKey(colKey: string, profiles: ColumnProfile[]): string {
  const found = profiles.find((p) => p.columnKey === colKey);
  if (!found || !/^c\d+$/.test(colKey)) {
    throw new Error(`Invalid column key: ${colKey}`);
  }
  return colKey;
}

function parseNum(raw: unknown): number | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const cleaned = s.replace(/[$€£¥₹,\s%]/g, '').replace(/^(USD|EUR|GBP|PKR|INR)/i, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function formatMetric(value: number, type: ColumnProfile['finalType']): string {
  if (type === 'currency') {
    if (Math.abs(value) >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
    if (Math.abs(value) >= 1_000) return `$${value.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
    return `$${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  }
  if (type === 'percentage') {
    return `${value.toFixed(1)}%`;
  }
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export async function runPythonProfiling(
  workspaceId: string,
  datasetName: string,
  headers: string[]
): Promise<{
  profiles: ColumnProfile[];
  relationships: RelationshipFinding[];
  quality: DatasetQualitySummary;
  insights: AIInsightsBundle;
}> {
  const tableName = getWorkspaceTableName(workspaceId);
  const workerPath = path.resolve(process.cwd(), 'python/worker.py');

  const rawResult = await new Promise<{
    ok: boolean;
    profiles: ColumnProfile[];
    relationships: RelationshipFinding[];
    quality: DatasetQualitySummary;
    error?: string;
  }>((resolve, reject) => {
    const child = spawn('python3', [workerPath, 'profile'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += String(d);
    });
    child.stderr.on('data', (d) => {
      stderr += String(d);
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr || `Python profiler exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(new Error(`Invalid Python profiler output: ${e instanceof Error ? e.message : 'parse error'}`));
      }
    });
    child.stdin.write(JSON.stringify({ dbPath: DB_PATH, tableName, headers }));
    child.stdin.end();
  });

  if (!rawResult.ok) {
    throw new Error(rawResult.error || 'Python profiling failed.');
  }

  const enriched = await enrichSemanticsWithGemini({
    datasetName,
    profiles: rawResult.profiles,
    relationships: rawResult.relationships,
    quality: rawResult.quality,
  });

  const colMap = new Map(enriched.columnUpdates.map((u) => [u.columnKey, u]));
  const relMap = new Map(enriched.relationshipUpdates.map((u) => [u.id, u.explanation]));

  const profiles = rawResult.profiles.map((p) => {
    const aiCol = colMap.get(p.columnKey);
    if (!aiCol) return p;
    const useSuggested = p.isNameVagueOrMissing && aiCol.suggestedName.trim().length > 0;
    return {
      ...p,
      suggestedName: aiCol.suggestedName || p.suggestedName,
      finalName: useSuggested ? aiCol.suggestedName : p.finalName,
      confidence: Math.round(Math.min(100, Math.max(10, aiCol.confidence || p.confidence))),
      evidence: aiCol.evidence || p.evidence,
      purpose: aiCol.purpose || p.purpose,
    };
  });

  const relationships = rawResult.relationships.map((r) => ({
    ...r,
    explanation: relMap.get(r.id) || r.explanation,
  }));

  return {
    profiles,
    relationships,
    quality: rawResult.quality,
    insights: enriched.insights,
  };
}

export function buildSmartDashboard(params: {
  profiles: ColumnProfile[];
  relationships: RelationshipFinding[];
  quality: DatasetQualitySummary;
  insights: AIInsightsBundle;
  workspaceId: string;
}): DashboardState {
  const { profiles, relationships, quality, insights, workspaceId } = params;

  const measures = profiles.filter((p) =>
    ['numeric', 'currency', 'percentage'].includes(p.finalType)
  );
  const categories = profiles.filter(
    (p) =>
      ['category', 'country', 'city', 'boolean'].includes(p.finalType) &&
      p.uniqueCount >= 2 &&
      p.uniqueCount <= 40
  );
  const dates = profiles.filter((p) => p.finalType === 'date/time');
  const latCol = profiles.find((p) => p.finalType === 'latitude');
  const lonCol = profiles.find((p) => p.finalType === 'longitude');

  // Build KPIs from SQLite aggregates
  const tableName = getWorkspaceTableName(workspaceId);
  const kpis: KpiCardSpec[] = [
    {
      id: 'kpi_total_rows',
      label: 'Total Records',
      columnKey: '_rows',
      formattedValue: quality.totalRows.toLocaleString(),
      numericValue: quality.totalRows,
      subtext: `${quality.completenessPct.toFixed(1)}% completeness`,
      sparkline: profiles[0]?.distribution.slice(0, 8).map((d) => d.count) ?? [quality.totalRows],
      deltaLabel: `${quality.totalColumns} profiled columns`,
    },
  ];

  for (const m of measures.slice(0, 3)) {
    const key = validateColKey(m.columnKey, profiles);
    const rows = db
      .prepare(`SELECT ${key} AS val FROM ${tableName} WHERE ${key} IS NOT NULL AND TRIM(${key}) != '' LIMIT 50000`)
      .all() as Array<{ val: string }>;
    let sum = 0;
    let count = 0;
    const chunkSums: number[] = [];
    const chunkSize = Math.max(1, Math.floor(rows.length / 8));
    let curChunk = 0;
    let curCount = 0;
    for (const r of rows) {
      const n = parseNum(r.val);
      if (n !== null) {
        sum += n;
        count += 1;
        curChunk += n;
        curCount += 1;
        if (curCount >= chunkSize && chunkSums.length < 8) {
          chunkSums.push(Number((curChunk / curCount).toFixed(2)));
          curChunk = 0;
          curCount = 0;
        }
      }
    }
    if (curCount > 0 && chunkSums.length < 8) {
      chunkSums.push(Number((curChunk / curCount).toFixed(2)));
    }
    const scale = count > 0 && quality.totalRows > rows.length ? quality.totalRows / rows.length : 1;
    const isRate = m.finalType === 'percentage';
    const primaryVal = isRate ? (count > 0 ? sum / count : 0) : sum * scale;

    kpis.push({
      id: `kpi_${m.columnKey}`,
      label: isRate ? `Avg ${m.finalName}` : `Total ${m.finalName}`,
      columnKey: m.columnKey,
      formattedValue: formatMetric(primaryVal, m.finalType),
      numericValue: primaryVal,
      subtext: `Median ${formatMetric(m.median ?? 0, m.finalType)} · Max ${formatMetric(Number(m.max ?? 0), m.finalType)}`,
      sparkline: chunkSums.length >= 2 ? chunkSums : [primaryVal * 0.9, primaryVal],
      deltaLabel: m.outlierCount > 0 ? `${m.outlierCount} IQR outliers` : 'Within normal bounds',
    });
  }

  // Rule-based Smart Chart Selection
  const charts: ChartConfigSpec[] = [];
  let order = 0;

  // 1. Geo Map when latitude and longitude exist
  if (latCol && lonCol) {
    order += 1;
    charts.push({
      id: `chart_${crypto.randomUUID().slice(0, 8)}`,
      title: `Spatial Distribution (${latCol.finalName} × ${lonCol.finalName})`,
      chartType: 'map',
      supportedTypes: ['map'],
      whyThisChart: `Detected geographic coordinates (${latCol.finalName} and ${lonCol.finalName}); an interactive OpenStreetMap layer with clustering, heatmap toggle, and record popups reveals regional spatial density.`,
      latColumn: latCol.columnKey,
      lonColumn: lonCol.columnKey,
      yColumn: measures[0]?.columnKey,
      groupColumn: categories[0]?.columnKey,
      colSpan: 2,
      heightPx: 420,
      order,
    });
  }

  // 2. Time + Number -> Line or Area
  if (dates.length > 0 && measures.length > 0) {
    order += 1;
    const dCol = dates[0];
    const mCol = measures[0];
    charts.push({
      id: `chart_${crypto.randomUUID().slice(0, 8)}`,
      title: `${mCol.finalName} Over Time (${dCol.finalName})`,
      chartType: 'area',
      supportedTypes: ['area', 'line', 'bar'],
      whyThisChart: `Paired temporal column "${dCol.finalName}" with quantitative measure "${mCol.finalName}"; an area/line chart highlights chronological trajectory and inflection points.`,
      xColumn: dCol.columnKey,
      yColumn: mCol.columnKey,
      colSpan: 2,
      heightPx: 340,
      order,
    });
  }

  // 3. Category comparison -> Bar or Horizontal Bar (long labels or >6 categories)
  if (categories.length > 0 && measures.length > 0) {
    order += 1;
    const cCol = categories[0];
    const mCol = measures[0];
    const avgLen =
      cCol.distribution.reduce((acc, d) => acc + d.label.length, 0) /
      Math.max(1, cCol.distribution.length);
    const useHorizontal = avgLen > 11 || cCol.uniqueCount > 6;

    charts.push({
      id: `chart_${crypto.randomUUID().slice(0, 8)}`,
      title: `${mCol.finalName} by ${cCol.finalName}`,
      chartType: useHorizontal ? 'hbar' : 'bar',
      supportedTypes: ['bar', 'hbar', 'donut', 'treemap'],
      whyThisChart: useHorizontal
        ? `Comparing "${mCol.finalName}" across ${cCol.uniqueCount} categories in "${cCol.finalName}" with longer labels; a horizontal bar chart keeps category names legible without truncation.`
        : `Comparing "${mCol.finalName}" across ${cCol.uniqueCount} discrete groups in "${cCol.finalName}"; a bar chart cleanly ranks category performance.`,
      xColumn: cCol.columnKey,
      yColumn: mCol.columnKey,
      colSpan: 1,
      heightPx: 340,
      order,
    });
  }

  // 4. Part of a whole (<= 6 categories) -> Donut
  const donutCandidate = categories.find((c) => c.uniqueCount >= 2 && c.uniqueCount <= 6);
  if (donutCandidate) {
    order += 1;
    const mCol = measures[0];
    charts.push({
      id: `chart_${crypto.randomUUID().slice(0, 8)}`,
      title: mCol
        ? `${mCol.finalName} Share by ${donutCandidate.finalName}`
        : `Record Share by ${donutCandidate.finalName}`,
      chartType: 'donut',
      supportedTypes: ['donut', 'bar', 'hbar'],
      whyThisChart: `"${donutCandidate.finalName}" has only ${donutCandidate.uniqueCount} distinct categories (<= 6), making a donut chart effective for part-to-whole composition.`,
      xColumn: donutCandidate.columnKey,
      yColumn: mCol?.columnKey,
      colSpan: 1,
      heightPx: 340,
      order,
    });
  }

  // 5. Hierarchy -> Treemap
  const hierRel = relationships.find((r) => r.type === 'hierarchy');
  const hierCats = categories.length >= 2 ? [categories[0], categories[1]] : null;
  if ((hierRel || hierCats) && measures.length > 0) {
    order += 1;
    const parentKey = hierRel?.columns[0] ?? hierCats![0].columnKey;
    const childKey = hierRel?.columns[1] ?? hierCats![1].columnKey;
    const parentName = profiles.find((p) => p.columnKey === parentKey)?.finalName ?? 'Group';
    const childName = profiles.find((p) => p.columnKey === childKey)?.finalName ?? 'Subgroup';
    const mCol = measures[0];
    charts.push({
      id: `chart_${crypto.randomUUID().slice(0, 8)}`,
      title: `${mCol.finalName} Hierarchy (${parentName} > ${childName})`,
      chartType: 'treemap',
      supportedTypes: ['treemap', 'bar', 'hbar'],
      whyThisChart: `Detected nested categorical structure (${parentName} > ${childName}) weighted by "${mCol.finalName}"; a treemap visualizes nested share proportionally.`,
      xColumn: parentKey,
      groupColumn: childKey,
      yColumn: mCol.columnKey,
      colSpan: 1,
      heightPx: 340,
      order,
    });
  }

  // 6. Two numbers -> Scatter
  if (measures.length >= 2) {
    order += 1;
    const corrRel = relationships.find((r) => r.type === 'correlation');
    const colA = corrRel
      ? profiles.find((p) => p.columnKey === corrRel.columns[0]) ?? measures[0]
      : measures[0];
    const colB = corrRel
      ? profiles.find((p) => p.columnKey === corrRel.columns[1]) ?? measures[1]
      : measures[1];

    charts.push({
      id: `chart_${crypto.randomUUID().slice(0, 8)}`,
      title: `${colA.finalName} vs. ${colB.finalName}`,
      chartType: 'scatter',
      supportedTypes: ['scatter', 'line'],
      whyThisChart: `Paired two continuous measures ("${colA.finalName}" and "${colB.finalName}"); a scatter plot reveals clustering, linear/non-linear spread, and joint outliers.`,
      xColumn: colA.columnKey,
      yColumn: colB.columnKey,
      groupColumn: categories[0]?.columnKey,
      colSpan: 1,
      heightPx: 340,
      order,
    });
  }

  // 7. Distribution -> Histogram or Boxplot
  if (measures.length >= 1) {
    order += 1;
    const mCol = measures[0];
    charts.push({
      id: `chart_${crypto.randomUUID().slice(0, 8)}`,
      title: `${mCol.finalName} Value Distribution`,
      chartType: categories.length > 0 && mCol.outlierCount > 0 ? 'boxplot' : 'histogram',
      supportedTypes: ['histogram', 'boxplot', 'bar'],
      whyThisChart:
        categories.length > 0 && mCol.outlierCount > 0
          ? `"${mCol.finalName}" contains ${mCol.outlierCount} statistical outliers across "${categories[0].finalName}"; a box plot surfaces median, quartiles, and outlier spreads.`
          : `Shows frequency density and skew across numeric bins of "${mCol.finalName}".`,
      xColumn: categories[0]?.columnKey,
      yColumn: mCol.columnKey,
      colSpan: 1,
      heightPx: 340,
      order,
    });
  }

  // 8. Many numbers (>= 3) -> Correlation Heatmap
  if (measures.length >= 3) {
    order += 1;
    charts.push({
      id: `chart_${crypto.randomUUID().slice(0, 8)}`,
      title: 'Numeric Measure Correlation Matrix',
      chartType: 'heatmap',
      supportedTypes: ['heatmap'],
      whyThisChart: `Dataset contains ${measures.length} numeric measures; a correlation heatmap summarizes all pairwise Pearson associations at a glance without implying causation.`,
      colSpan: 2,
      heightPx: 360,
      order,
    });
  }

  // Build filter facets & date bounds
  const filterFacets = categories.slice(0, 4).map((c) => ({
    columnKey: c.columnKey,
    label: c.finalName,
    values: c.distribution.map((d) => d.label).filter(Boolean).slice(0, 20),
  }));

  const dateRangeBounds = dates[0]
    ? {
        columnKey: dates[0].columnKey,
        label: dates[0].finalName,
        minDate: String(dates[0].min ?? ''),
        maxDate: String(dates[0].max ?? ''),
      }
    : undefined;

  return {
    kpis,
    charts,
    insights,
    filterFacets,
    dateRangeBounds,
  };
}

function buildWhereClause(
  filters: DashboardFilterState,
  profiles: ColumnProfile[]
): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.search && filters.search.trim() !== '') {
    const term = `%${filters.search.trim().toLowerCase()}%`;
    const searchCols = profiles.slice(0, 12).map((p) => `LOWER(COALESCE(${validateColKey(p.columnKey, profiles)}, '')) LIKE ?`);
    if (searchCols.length > 0) {
      clauses.push(`(${searchCols.join(' OR ')})`);
      searchCols.forEach(() => params.push(term));
    }
  }

  if (filters.dateColumn && (filters.dateStart || filters.dateEnd)) {
    const dk = validateColKey(filters.dateColumn, profiles);
    if (filters.dateStart) {
      clauses.push(`substr(${dk}, 1, 10) >= ?`);
      params.push(filters.dateStart);
    }
    if (filters.dateEnd) {
      clauses.push(`substr(${dk}, 1, 10) <= ?`);
      params.push(filters.dateEnd);
    }
  }

  for (const [colKey, values] of Object.entries(filters.categoryFilters ?? {})) {
    if (!Array.isArray(values) || values.length === 0) continue;
    const ck = validateColKey(colKey, profiles);
    const placeholders = values.map(() => '?').join(', ');
    clauses.push(`${ck} IN (${placeholders})`);
    values.forEach((v) => params.push(v));
  }

  return {
    sql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

export function queryFilteredDashboard(params: {
  workspaceId: string;
  profiles: ColumnProfile[];
  charts: ChartConfigSpec[];
  filters: DashboardFilterState;
  baseKpis: KpiCardSpec[];
}): {
  matchedRows: number;
  kpis: KpiCardSpec[];
  chartPayloads: Record<string, ChartDataPayload>;
} {
  const { workspaceId, profiles, charts, filters, baseKpis } = params;
  const tableName = getWorkspaceTableName(workspaceId);
  const where = buildWhereClause(filters, profiles);

  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM ${tableName} ${where.sql}`)
    .get(...where.params) as { cnt: number };
  const matchedRows = Number(countRow.cnt ?? 0);

  // Recompute KPIs under active filter
  const kpis: KpiCardSpec[] = baseKpis.map((kpi) => {
    if (kpi.columnKey === '_rows') {
      return {
        ...kpi,
        formattedValue: matchedRows.toLocaleString(),
        numericValue: matchedRows,
      };
    }
    const prof = profiles.find((p) => p.columnKey === kpi.columnKey);
    if (!prof) return kpi;
    const ck = validateColKey(kpi.columnKey, profiles);
    const rows = db
      .prepare(`SELECT ${ck} AS v FROM ${tableName} ${where.sql} LIMIT 50000`)
      .all(...where.params) as Array<{ v: string }>;
    let sum = 0;
    let cnt = 0;
    for (const r of rows) {
      const n = parseNum(r.v);
      if (n !== null) {
        sum += n;
        cnt += 1;
      }
    }
    const scale = cnt > 0 && matchedRows > rows.length ? matchedRows / rows.length : 1;
    const isRate = prof.finalType === 'percentage';
    const val = isRate ? (cnt > 0 ? sum / cnt : 0) : sum * scale;
    return {
      ...kpi,
      formattedValue: formatMetric(val, prof.finalType),
      numericValue: val,
    };
  });

  const chartPayloads: Record<string, ChartDataPayload> = {};
  for (const ch of charts) {
    chartPayloads[ch.id] = querySingleChartData(tableName, profiles, ch, where, matchedRows);
  }

  return { matchedRows, kpis, chartPayloads };
}

function querySingleChartData(
  tableName: string,
  profiles: ColumnProfile[],
  spec: ChartConfigSpec,
  where: { sql: string; params: unknown[] },
  totalMatchedRows: number
): ChartDataPayload {
  const type = spec.chartType;

  if (type === 'area' || type === 'line') {
    if (!spec.xColumn || !spec.yColumn) {
      return { chartId: spec.id, kind: type, categories: [], series: [], totalMatchedRows };
    }
    const xk = validateColKey(spec.xColumn, profiles);
    const yk = validateColKey(spec.yColumn, profiles);
    const yName = profiles.find((p) => p.columnKey === yk)?.finalName ?? 'Value';
    const rows = db
      .prepare(
        `SELECT substr(TRIM(${xk}), 1, 10) AS d, ${yk} AS v
         FROM ${tableName}
         ${where.sql ? `${where.sql} AND` : 'WHERE'} TRIM(COALESCE(${xk}, '')) != ''
         ORDER BY d ASC
         LIMIT 50000`
      )
      .all(...where.params) as Array<{ d: string; v: string }>;

    const buckets = new Map<string, number>();
    for (const r of rows) {
      const key = r.d.length >= 7 ? r.d.slice(0, 7) : r.d;
      const n = parseNum(r.v);
      if (n !== null) {
        buckets.set(key, (buckets.get(key) ?? 0) + n);
      }
    }
    const sortedKeys = [...buckets.keys()].sort();
    return {
      chartId: spec.id,
      kind: type,
      categories: sortedKeys,
      series: [{ name: yName, data: sortedKeys.map((k) => Number((buckets.get(k) ?? 0).toFixed(2))) }],
      totalMatchedRows,
    };
  }

  if (type === 'bar' || type === 'hbar' || type === 'donut') {
    const xk = spec.xColumn ? validateColKey(spec.xColumn, profiles) : null;
    if (!xk) return { chartId: spec.id, kind: type, categories: [], series: [], totalMatchedRows };
    const yk = spec.yColumn ? validateColKey(spec.yColumn, profiles) : null;
    const yName = yk ? profiles.find((p) => p.columnKey === yk)?.finalName ?? 'Sum' : 'Count';

    const selectFields = yk ? `${xk} AS cat, ${yk} AS val` : `${xk} AS cat`;
    const rows = db
      .prepare(
        `SELECT ${selectFields}
         FROM ${tableName}
         ${where.sql ? `${where.sql} AND` : 'WHERE'} TRIM(COALESCE(${xk}, '')) != ''
         LIMIT 100000`
      )
      .all(...where.params) as Array<{ cat: string; val?: string }>;

    const agg = new Map<string, number>();
    for (const r of rows) {
      const cat = String(r.cat).trim();
      const inc = yk ? parseNum(r.val) ?? 0 : 1;
      agg.set(cat, (agg.get(cat) ?? 0) + inc);
    }

    const sorted = [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    return {
      chartId: spec.id,
      kind: type,
      categories: sorted.map((s) => s[0]),
      series: [{ name: yName, data: sorted.map((s) => Number(s[1].toFixed(2))) }],
      totalMatchedRows,
    };
  }

  if (type === 'histogram') {
    const yk = spec.yColumn ? validateColKey(spec.yColumn, profiles) : null;
    if (!yk) return { chartId: spec.id, kind: type, categories: [], series: [], totalMatchedRows };
    const yName = profiles.find((p) => p.columnKey === yk)?.finalName ?? 'Value';
    const rows = db
      .prepare(`SELECT ${yk} AS val FROM ${tableName} ${where.sql} LIMIT 50000`)
      .all(...where.params) as Array<{ val: string }>;
    const nums = rows.map((r) => parseNum(r.val)).filter((n): n is number => n !== null);
    if (nums.length === 0) {
      return { chartId: spec.id, kind: type, categories: [], series: [], totalMatchedRows };
    }
    const mn = Math.min(...nums);
    const mx = Math.max(...nums);
    const bins = 10;
    const step = mx > mn ? (mx - mn) / bins : 1;
    const counts = new Array<number>(bins).fill(0);
    for (const v of nums) {
      const idx = mx > mn ? Math.min(bins - 1, Math.max(0, Math.floor((v - mn) / step))) : 0;
      counts[idx] += 1;
    }
    const labels = counts.map((_, i) => `${(mn + i * step).toFixed(1)}–${(mn + (i + 1) * step).toFixed(1)}`);
    return {
      chartId: spec.id,
      kind: type,
      categories: labels,
      series: [{ name: yName, data: counts }],
      totalMatchedRows,
    };
  }

  if (type === 'boxplot') {
    const yk = spec.yColumn ? validateColKey(spec.yColumn, profiles) : null;
    if (!yk) return { chartId: spec.id, kind: type, boxplotData: [], totalMatchedRows };
    const xk = spec.xColumn ? validateColKey(spec.xColumn, profiles) : null;
    const rows = db
      .prepare(
        `SELECT ${xk ? `${xk} AS cat,` : ''} ${yk} AS val FROM ${tableName} ${where.sql} LIMIT 50000`
      )
      .all(...where.params) as Array<{ cat?: string; val: string }>;
    const groups = new Map<string, number[]>();
    for (const r of rows) {
      const n = parseNum(r.val);
      if (n === null) continue;
      const g = (r.cat ?? 'All Records').trim() || 'All Records';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(n);
    }
    const boxplotData = [...groups.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 8)
      .map(([name, arr]) => {
        const s = [...arr].sort((a, b) => a - b);
        const q = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
        return {
          name,
          stats: [s[0], q(0.25), q(0.5), q(0.75), s[s.length - 1]] as [number, number, number, number, number],
        };
      });
    return {
      chartId: spec.id,
      kind: type,
      boxplotData,
      totalMatchedRows,
    };
  }

  if (type === 'scatter') {
    if (!spec.xColumn || !spec.yColumn) {
      return { chartId: spec.id, kind: type, points: [], totalMatchedRows };
    }
    const xk = validateColKey(spec.xColumn, profiles);
    const yk = validateColKey(spec.yColumn, profiles);
    const gk = spec.groupColumn ? validateColKey(spec.groupColumn, profiles) : null;
    const rows = db
      .prepare(
        `SELECT ${xk} AS x, ${yk} AS y ${gk ? `, ${gk} AS g` : ''} FROM ${tableName} ${where.sql} LIMIT 1200`
      )
      .all(...where.params) as Array<{ x: string; y: string; g?: string }>;
    const points: Array<[number, number, string?]> = [];
    for (const r of rows) {
      const nx = parseNum(r.x);
      const ny = parseNum(r.y);
      if (nx !== null && ny !== null) {
        points.push([nx, ny, r.g ? String(r.g) : undefined]);
      }
    }
    return { chartId: spec.id, kind: type, points, totalMatchedRows };
  }

  if (type === 'heatmap') {
    const measures = profiles
      .filter((p) => ['numeric', 'currency', 'percentage'].includes(p.finalType))
      .slice(0, 7);
    if (measures.length < 2) {
      return { chartId: spec.id, kind: type, heatmapLabels: [], heatmapMatrix: [], totalMatchedRows };
    }
    const colSelect = measures.map((m) => validateColKey(m.columnKey, profiles)).join(', ');
    const rows = db
      .prepare(`SELECT ${colSelect} FROM ${tableName} ${where.sql} LIMIT 6000`)
      .all(...where.params) as Array<Record<string, string>>;

    const vecs = measures.map((m) => rows.map((r) => parseNum(r[m.columnKey])));
    const matrix: Array<[number, number, number]> = [];
    for (let i = 0; i < measures.length; i++) {
      for (let j = 0; j < measures.length; j++) {
        if (i === j) {
          matrix.push([i, j, 1]);
          continue;
        }
        const xs: number[] = [];
        const ys: number[] = [];
        for (let k = 0; k < rows.length; k++) {
          const a = vecs[i][k];
          const b = vecs[j][k];
          if (a !== null && b !== null) {
            xs.push(a);
            ys.push(b);
          }
        }
        let rVal = 0;
        if (xs.length >= 4) {
          const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
          const my = ys.reduce((a, b) => a + b, 0) / ys.length;
          let num = 0;
          let dx2 = 0;
          let dy2 = 0;
          for (let k = 0; k < xs.length; k++) {
            const dx = xs[k] - mx;
            const dy = ys[k] - my;
            num += dx * dy;
            dx2 += dx * dx;
            dy2 += dy * dy;
          }
          const denom = Math.sqrt(dx2 * dy2);
          rVal = denom > 1e-9 ? Number((num / denom).toFixed(2)) : 0;
        }
        matrix.push([i, j, rVal]);
      }
    }
    return {
      chartId: spec.id,
      kind: type,
      heatmapLabels: measures.map((m) => m.finalName),
      heatmapMatrix: matrix,
      totalMatchedRows,
    };
  }

  if (type === 'treemap') {
    const pk = spec.xColumn ? validateColKey(spec.xColumn, profiles) : null;
    const ck = spec.groupColumn ? validateColKey(spec.groupColumn, profiles) : null;
    const yk = spec.yColumn ? validateColKey(spec.yColumn, profiles) : null;
    if (!pk) return { chartId: spec.id, kind: type, treemapNodes: [], totalMatchedRows };

    const rows = db
      .prepare(
        `SELECT ${pk} AS p ${ck ? `, ${ck} AS c` : ''} ${yk ? `, ${yk} AS v` : ''} FROM ${tableName} ${where.sql} LIMIT 50000`
      )
      .all(...where.params) as Array<{ p: string; c?: string; v?: string }>;

    const tree = new Map<string, Map<string, number>>();
    for (const r of rows) {
      const parent = String(r.p ?? '').trim() || 'Other';
      const child = ck ? String(r.c ?? '').trim() || 'Other' : parent;
      const val = yk ? parseNum(r.v) ?? 1 : 1;
      if (!tree.has(parent)) tree.set(parent, new Map());
      const sub = tree.get(parent)!;
      sub.set(child, (sub.get(child) ?? 0) + val);
    }

    const treemapNodes = [...tree.entries()]
      .map(([name, childrenMap]) => {
        const children = [...childrenMap.entries()]
          .map(([cName, val]) => ({ name: cName, value: Number(val.toFixed(2)) }))
          .sort((a, b) => b.value - a.value)
          .slice(0, 10);
        const total = children.reduce((acc, c) => acc + c.value, 0);
        return {
          name,
          value: Number(total.toFixed(2)),
          children: ck ? children : undefined,
        };
      })
      .sort((a, b) => b.value - a.value)
      .slice(0, 10);

    return { chartId: spec.id, kind: type, treemapNodes, totalMatchedRows };
  }

  if (type === 'map') {
    const latK = spec.latColumn ? validateColKey(spec.latColumn, profiles) : null;
    const lonK = spec.lonColumn ? validateColKey(spec.lonColumn, profiles) : null;
    if (!latK || !lonK) return { chartId: spec.id, kind: type, mapPoints: [], totalMatchedRows };

    const labelCol = profiles.find((p) => ['city', 'country', 'category', 'text'].includes(p.finalType));
    const yk = spec.yColumn ? validateColKey(spec.yColumn, profiles) : null;
    const lk = labelCol ? validateColKey(labelCol.columnKey, profiles) : null;

    const rows = db
      .prepare(
        `SELECT ${latK} AS lat, ${lonK} AS lon ${yk ? `, ${yk} AS val` : ''} ${lk ? `, ${lk} AS lbl` : ''}
         FROM ${tableName} ${where.sql} LIMIT 2500`
      )
      .all(...where.params) as Array<{ lat: string; lon: string; val?: string; lbl?: string }>;

    const mapPoints: ChartDataPayload['mapPoints'] = [];
    for (const r of rows) {
      const lat = parseNum(r.lat);
      const lon = parseNum(r.lon);
      if (lat !== null && lon !== null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        const val = yk ? parseNum(r.val) ?? 1 : 1;
        const labelName = labelCol?.finalName ?? 'Location';
        const valName = yk ? profiles.find((p) => p.columnKey === yk)?.finalName ?? 'Value' : 'Count';
        mapPoints.push({
          lat,
          lon,
          label: r.lbl ? String(r.lbl) : `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
          value: val,
          props: {
            [labelName]: r.lbl ? String(r.lbl) : `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
            [valName]: String(val),
            Latitude: lat.toFixed(4),
            Longitude: lon.toFixed(4),
          },
        });
      }
    }
    return { chartId: spec.id, kind: type, mapPoints, totalMatchedRows };
  }

  return { chartId: spec.id, kind: type, totalMatchedRows };
}
