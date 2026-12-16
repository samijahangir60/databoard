import { GoogleGenAI } from '@google/genai';
import type {
  AIInsightsBundle,
  ChartConfigSpec,
  ColumnProfile,
  DatasetQualitySummary,
  FormalReportConfig,
  RelationshipFinding,
} from '../src/types/workspace.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function isGeminiConfigured(): boolean {
  const apiKey = process.env.GEMINI_API_KEY;
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

export interface VisionExtractedTable {
  tableName: string;
  hasHeaders: boolean;
  headers: string[];
  rows: string[][];
  notes: string;
}

export async function extractTablesWithGeminiVision(params: {
  base64Data: string;
  mimeType: string;
  filename: string;
  isPdfDocument?: boolean;
}): Promise<VisionExtractedTable[]> {
  const ai = getGeminiClient();

  const contentBlock = params.isPdfDocument
    ? ({
        type: 'document',
        mime_type: params.mimeType,
        data: params.base64Data,
      } as const)
    : ({
        type: 'image',
        mime_type: params.mimeType,
        data: params.base64Data,
      } as const);

  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    system_instruction:
      'You are a precision tabular data extractor. Inspect the provided image or scanned PDF and extract all visible structured data tables verbatim. Never invent, extrapolate, or synthesize rows that are not visibly present. If no tabular data exists, return an empty tables array.',
    input: [
      contentBlock,
      {
        type: 'text',
        text: `Extract every structured table visible in "${params.filename}". Preserve exact cell values, numbers, dates, and currency symbols. Set hasHeaders=true only if the table visibly includes column header labels; otherwise set hasHeaders=false and generate clean placeholder names like Column 1, Column 2.`,
      },
    ],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          tables: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                tableName: { type: 'string' },
                hasHeaders: { type: 'boolean' },
                headers: {
                  type: 'array',
                  items: { type: 'string' },
                },
                rows: {
                  type: 'array',
                  items: {
                    type: 'array',
                    items: { type: 'string' },
                  },
                },
                notes: { type: 'string' },
              },
              required: ['tableName', 'hasHeaders', 'headers', 'rows', 'notes'],
            },
          },
        },
        required: ['tables'],
      },
    },
    store: false,
  });

  const raw = interaction.output_text?.trim();
  if (!raw) {
    return [];
  }
  const parsed = JSON.parse(raw) as { tables?: VisionExtractedTable[] };
  return Array.isArray(parsed.tables) ? parsed.tables : [];
}

export async function enrichSemanticsWithGemini(params: {
  datasetName: string;
  profiles: ColumnProfile[];
  relationships: RelationshipFinding[];
  quality: DatasetQualitySummary;
}): Promise<{
  columnUpdates: Array<{
    columnKey: string;
    suggestedName: string;
    confidence: number;
    evidence: string;
    purpose: string;
  }>;
  relationshipUpdates: Array<{ id: string; explanation: string }>;
  insights: AIInsightsBundle;
}> {
  if (!isGeminiConfigured()) {
    return {
      columnUpdates: [],
      relationshipUpdates: [],
      insights: buildDeterministicInsights(params.datasetName, params.profiles, params.relationships, params.quality),
    };
  }

  try {
    const ai = getGeminiClient();
    const maskedSummary = {
      datasetName: params.datasetName,
      quality: params.quality,
      columns: params.profiles.map((p) => ({
        columnKey: p.columnKey,
        originalName: p.originalName,
        isNameVagueOrMissing: p.isNameVagueOrMissing,
        detectedType: p.detectedType,
        min: p.min,
        max: p.max,
        mean: p.mean,
        median: p.median,
        uniqueCount: p.uniqueCount,
        missingPct: p.missingPct,
        outlierCount: p.outlierCount,
        maskedSampleValues: p.sampleValues.slice(0, 5),
      })),
      relationships: params.relationships.slice(0, 12).map((r) => ({
        id: r.id,
        type: r.type,
        title: r.title,
        statisticLabel: r.statisticLabel,
        explanation: r.explanation,
      })),
    };

    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction:
        'You are a principal data scientist. You receive ONLY verified statistical summaries and PII-masked sample values. Never invent or alter numerical statistics. For columns with missing, generic, or vague names (like Column 1, col_a, val), infer a clear human name using value ranges, patterns, and neighboring columns, and provide confidence (0-100) and concrete evidence. Explain every column purpose in plain English. Never describe correlation as causation.',
      input: [
        {
          type: 'text',
          text: `Analyze this dataset summary and return semantic column names, purposes, non-causal relationship explanations, and executive insights:\n${JSON.stringify(maskedSummary)}`,
        },
      ],
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            columns: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  columnKey: { type: 'string' },
                  suggestedName: { type: 'string' },
                  confidence: { type: 'number' },
                  evidence: { type: 'string' },
                  purpose: { type: 'string' },
                },
                required: ['columnKey', 'suggestedName', 'confidence', 'evidence', 'purpose'],
              },
            },
            relationships: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  explanation: { type: 'string' },
                },
                required: ['id', 'explanation'],
              },
            },
            insights: {
              type: 'object',
              properties: {
                executiveSummary: { type: 'string' },
                keyFindings: { type: 'array', items: { type: 'string' } },
                anomalies: { type: 'array', items: { type: 'string' } },
                recommendedActions: { type: 'array', items: { type: 'string' } },
              },
              required: ['executiveSummary', 'keyFindings', 'anomalies', 'recommendedActions'],
            },
          },
          required: ['columns', 'relationships', 'insights'],
        },
      },
      store: false,
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      throw new Error('Empty response from Gemini.');
    }
    const parsed = JSON.parse(raw) as {
      columns?: Array<{
        columnKey: string;
        suggestedName: string;
        confidence: number;
        evidence: string;
        purpose: string;
      }>;
      relationships?: Array<{ id: string; explanation: string }>;
      insights?: {
        executiveSummary: string;
        keyFindings: string[];
        anomalies: string[];
        recommendedActions: string[];
      };
    };

    return {
      columnUpdates: parsed.columns ?? [],
      relationshipUpdates: parsed.relationships ?? [],
      insights: {
        executiveSummary:
          parsed.insights?.executiveSummary ||
          buildDeterministicInsights(params.datasetName, params.profiles, params.relationships, params.quality).executiveSummary,
        keyFindings: parsed.insights?.keyFindings ?? [],
        anomalies: parsed.insights?.anomalies ?? [],
        recommendedActions: parsed.insights?.recommendedActions ?? [],
        aiPowered: true,
      },
    };
  } catch (err) {
    const fallback = buildDeterministicInsights(
      params.datasetName,
      params.profiles,
      params.relationships,
      params.quality
    );
    fallback.aiNotice = `Gemini enrichment could not complete (${err instanceof Error ? err.message : 'API error'}); displaying deterministic statistical profiling.`;
    return {
      columnUpdates: [],
      relationshipUpdates: [],
      insights: fallback,
    };
  }
}

export function buildDeterministicInsights(
  datasetName: string,
  profiles: ColumnProfile[],
  relationships: RelationshipFinding[],
  quality: DatasetQualitySummary
): AIInsightsBundle {
  const measures = profiles.filter((p) =>
    ['numeric', 'currency', 'percentage'].includes(p.finalType)
  );
  const categories = profiles.filter((p) =>
    ['category', 'country', 'city'].includes(p.finalType)
  );
  const outlierCols = profiles.filter((p) => p.outlierCount > 0);
  const missingCols = profiles.filter((p) => p.missingPct > 0);

  const keyFindings: string[] = [
    `Dataset "${datasetName}" contains ${quality.totalRows.toLocaleString()} verified records across ${quality.totalColumns} profiled columns with ${quality.completenessPct.toFixed(1)}% cell completeness.`,
  ];

  for (const rel of relationships.slice(0, 3)) {
    keyFindings.push(`${rel.title} (${rel.statisticLabel}): ${rel.explanation}`);
  }
  if (measures[0] && measures[0].mean !== null) {
    keyFindings.push(
      `Primary measure "${measures[0].finalName}" averages ${measures[0].mean.toLocaleString()} (median ${measures[0].median?.toLocaleString() ?? 'N/A'}, range ${measures[0].min} to ${measures[0].max}).`
    );
  }

  const anomalies: string[] = [];
  for (const oc of outlierCols.slice(0, 3)) {
    anomalies.push(`${oc.finalName}: ${oc.outlierNotes}`);
  }
  for (const mc of missingCols.slice(0, 2)) {
    anomalies.push(`${mc.finalName} has ${mc.missingCount.toLocaleString()} missing entries (${mc.missingPct}%).`);
  }
  if (anomalies.length === 0) {
    anomalies.push('No major IQR statistical outliers or high-missingness columns were detected.');
  }

  const recommendedActions: string[] = [];
  if (missingCols.length > 0) {
    recommendedActions.push(
      `Audit data collection for ${missingCols.map((m) => m.finalName).slice(0, 3).join(', ')} to close missing-value gaps.`
    );
  }
  if (outlierCols.length > 0) {
    recommendedActions.push(
      `Review extreme outlier observations in ${outlierCols[0].finalName} to confirm whether they represent real high-value events or entry errors.`
    );
  }
  if (categories.length > 0 && measures.length > 0) {
    recommendedActions.push(
      `Segment operational reviews by ${categories[0].finalName} to benchmark performance variance on ${measures[0].finalName}.`
    );
  }
  if (recommendedActions.length === 0) {
    recommendedActions.push('Export the formal A4 report and schedule periodic refreshes as new records arrive.');
  }

  return {
    executiveSummary: `Statistical analysis of "${datasetName}" (${quality.totalRows.toLocaleString()} records, ${quality.totalColumns} columns) indicates ${quality.completenessPct.toFixed(1)}% completeness and ${relationships.length} verified structural relationships across key measures and dimensions.`,
    keyFindings,
    anomalies,
    recommendedActions,
    aiPowered: false,
    aiNotice: isGeminiConfigured()
      ? undefined
      : 'Deterministic statistical mode active (configure GEMINI_API_KEY for narrative enrichment).',
  };
}

export async function generateFormalReportDraft(params: {
  datasetName: string;
  originalFilename: string;
  profiles: ColumnProfile[];
  relationships: RelationshipFinding[];
  quality: DatasetQualitySummary;
  insights: AIInsightsBundle;
  charts: ChartConfigSpec[];
}): Promise<FormalReportConfig> {
  const today = new Date().toISOString().slice(0, 10);
  const refNum = `IF-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

  const defaultInterpretations: Record<string, string> = {};
  for (const ch of params.charts) {
    defaultInterpretations[ch.id] = `${ch.title}: ${ch.whyThisChart}`;
  }

  const baseDraft: FormalReportConfig = {
    title: `${params.datasetName} — Analytical Assessment & Statistical Report`,
    subtitle: 'Comprehensive Data Quality, Structural Relationships & Visual Intelligence Briefing',
    organizationName: 'Department of Analytics & Strategic Planning',
    logoDataUrl: '',
    reportDate: today,
    referenceNumber: refNum,
    classificationLabel: 'OFFICIAL — INTERNAL BRIEFING',
    executiveSummary: params.insights.executiveSummary,
    methodologyText: `Source records were ingested from "${params.originalFilename}" (${params.quality.totalRows.toLocaleString()} records, ${params.quality.totalColumns} columns) into an indexed SQLite analytical store. Deterministic Python statistical routines calculated completeness, central tendency, interquartile outlier fences, pairwise Pearson correlations, variance ratios, and structural hierarchies prior to visualization selection.`,
    qualityAssessmentText: `Overall dataset quality scored ${params.quality.qualityScore}/100 with ${params.quality.completenessPct.toFixed(1)}% cell completeness and ${params.quality.duplicateRows.toLocaleString()} duplicate rows. ${params.insights.anomalies.join(' ')}`,
    findingsText: params.insights.keyFindings.map((f, i) => `${i + 1}. ${f}`).join('\n'),
    risksText: params.insights.anomalies.map((a, i) => `${i + 1}. ${a}`).join('\n'),
    recommendationsText: params.insights.recommendedActions.map((r, i) => `${i + 1}. ${r}`).join('\n'),
    conclusionText: `Based on ${params.quality.totalRows.toLocaleString()} verified observations, the dataset provides a dependable empirical baseline for executive decision-making, subject to targeted remediation of the identified data anomalies and ongoing periodic monitoring.`,
    preparedByName: 'Lead Data Analyst',
    preparedByTitle: 'Quantitative Intelligence Unit',
    reviewedByName: 'Senior Statistician',
    reviewedByTitle: 'Data Governance & Quality Assurance',
    approvedByName: 'Director of Operations',
    approvedByTitle: 'Executive Oversight Office',
    chartInterpretations: defaultInterpretations,
  };

  if (!isGeminiConfigured()) {
    return baseDraft;
  }

  try {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      system_instruction:
        'You are drafting a formal government/ministry-style analytical report based strictly on verified statistics. Write formal, objective, non-causal prose. Preserve exact numbers provided.',
      input: [
        {
          type: 'text',
          text: JSON.stringify({
            datasetName: params.datasetName,
            quality: params.quality,
            insights: params.insights,
            charts: params.charts.map((c) => ({ id: c.id, title: c.title, chartType: c.chartType, why: c.whyThisChart })),
          }),
        },
      ],
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            executiveSummary: { type: 'string' },
            methodologyText: { type: 'string' },
            qualityAssessmentText: { type: 'string' },
            findingsText: { type: 'string' },
            risksText: { type: 'string' },
            recommendationsText: { type: 'string' },
            conclusionText: { type: 'string' },
            chartInterpretations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  chartId: { type: 'string' },
                  interpretation: { type: 'string' },
                },
                required: ['chartId', 'interpretation'],
              },
            },
          },
          required: [
            'executiveSummary',
            'methodologyText',
            'qualityAssessmentText',
            'findingsText',
            'risksText',
            'recommendationsText',
            'conclusionText',
            'chartInterpretations',
          ],
        },
      },
      store: false,
    });

    const raw = interaction.output_text?.trim();
    if (raw) {
      const parsed = JSON.parse(raw) as {
        executiveSummary?: string;
        methodologyText?: string;
        qualityAssessmentText?: string;
        findingsText?: string;
        risksText?: string;
        recommendationsText?: string;
        conclusionText?: string;
        chartInterpretations?: Array<{ chartId: string; interpretation: string }>;
      };
      baseDraft.executiveSummary = parsed.executiveSummary || baseDraft.executiveSummary;
      baseDraft.methodologyText = parsed.methodologyText || baseDraft.methodologyText;
      baseDraft.qualityAssessmentText = parsed.qualityAssessmentText || baseDraft.qualityAssessmentText;
      baseDraft.findingsText = parsed.findingsText || baseDraft.findingsText;
      baseDraft.risksText = parsed.risksText || baseDraft.risksText;
      baseDraft.recommendationsText = parsed.recommendationsText || baseDraft.recommendationsText;
      baseDraft.conclusionText = parsed.conclusionText || baseDraft.conclusionText;
      for (const item of parsed.chartInterpretations ?? []) {
        if (item.chartId && item.interpretation) {
          baseDraft.chartInterpretations[item.chartId] = item.interpretation;
        }
      }
    }
  } catch {
    // Keep deterministic report draft if Gemini fails
  }

  return baseDraft;
}
