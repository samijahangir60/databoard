export type SupportedFileType =
  | 'csv'
  | 'xlsx'
  | 'xls'
  | 'pdf'
  | 'docx'
  | 'png'
  | 'jpg'
  | 'jpeg';

export type ExtractionMethod =
  | 'csv_stream'
  | 'spreadsheet'
  | 'pdf_text_layout'
  | 'docx_xml'
  | 'tesseract_ocr'
  | 'gemini_vision';

export type WorkspaceStage = 'extracted' | 'profiled' | 'reviewed' | 'ready';

export type SemanticType =
  | 'numeric'
  | 'category'
  | 'date/time'
  | 'currency'
  | 'percentage'
  | 'ID'
  | 'text'
  | 'boolean'
  | 'latitude'
  | 'longitude'
  | 'country'
  | 'city';

export const SEMANTIC_TYPES: SemanticType[] = [
  'numeric',
  'category',
  'date/time',
  'currency',
  'percentage',
  'ID',
  'text',
  'boolean',
  'latitude',
  'longitude',
  'country',
  'city',
];

export interface ExtractedTable {
  id: string;
  workspaceId: string;
  name: string;
  sourceLabel: string;
  extractionMethod: ExtractionMethod;
  confidence: number;
  hasInferredHeaders: boolean;
  headers: string[];
  rows: string[][];
  totalRowCount: number;
  warnings: string[];
  editable: boolean;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  originalFilename: string;
  fileType: SupportedFileType;
  fileSizeBytes: number;
  stage: WorkspaceStage;
  totalRows: number;
  totalColumns: number;
  tableCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DistributionBin {
  label: string;
  count: number;
}

export interface ColumnProfile {
  columnKey: string; // c0, c1, ...
  index: number;
  originalName: string;
  suggestedName: string;
  finalName: string;
  detectedType: SemanticType;
  finalType: SemanticType;
  confidence: number; // 0..100
  evidence: string;
  purpose: string;
  predictionAccepted: boolean;
  isNameVagueOrMissing: boolean;
  missingCount: number;
  missingPct: number;
  duplicateCount: number;
  uniqueCount: number;
  min: number | string | null;
  max: number | string | null;
  mean: number | null;
  median: number | null;
  stdDev: number | null;
  q1: number | null;
  q3: number | null;
  outlierCount: number;
  outlierNotes: string;
  distribution: DistributionBin[];
  sampleValues: string[];
}

export interface RelationshipFinding {
  id: string;
  type:
    | 'correlation'
    | 'category_metric'
    | 'time_trend'
    | 'hierarchy'
    | 'derived'
    | 'likely_key';
  title: string;
  columns: string[];
  statisticLabel: string;
  strength: number; // 0..1
  explanation: string;
}

export interface DatasetQualitySummary {
  totalRows: number;
  totalColumns: number;
  duplicateRows: number;
  missingCells: number;
  completenessPct: number;
  qualityScore: number;
  notes: string[];
}

export interface AIInsightsBundle {
  executiveSummary: string;
  keyFindings: string[];
  anomalies: string[];
  recommendedActions: string[];
  aiPowered: boolean;
  aiNotice?: string;
}

export type ChartType =
  | 'line'
  | 'area'
  | 'bar'
  | 'hbar'
  | 'donut'
  | 'histogram'
  | 'boxplot'
  | 'scatter'
  | 'heatmap'
  | 'treemap'
  | 'map';

export interface ChartConfigSpec {
  id: string;
  title: string;
  chartType: ChartType;
  supportedTypes: ChartType[];
  whyThisChart: string;
  xColumn?: string;
  yColumn?: string;
  groupColumn?: string;
  latColumn?: string;
  lonColumn?: string;
  colSpan: 1 | 2;
  heightPx: number;
  order: number;
}

export interface KpiCardSpec {
  id: string;
  label: string;
  columnKey: string;
  formattedValue: string;
  numericValue: number;
  subtext: string;
  sparkline: number[];
  deltaLabel?: string;
}

export interface DashboardFilterState {
  search: string;
  dateColumn?: string;
  dateStart?: string;
  dateEnd?: string;
  categoryFilters: Record<string, string[]>;
}

export interface ChartDataPayload {
  chartId: string;
  kind: ChartType;
  categories?: string[];
  series?: Array<{ name: string; data: number[] }>;
  points?: Array<[number, number, string?]>;
  boxplotData?: Array<{ name: string; stats: [number, number, number, number, number] }>;
  heatmapLabels?: string[];
  heatmapMatrix?: Array<[number, number, number]>;
  treemapNodes?: Array<{ name: string; value: number; children?: Array<{ name: string; value: number }> }>;
  mapPoints?: Array<{ lat: number; lon: number; label: string; value: number; props: Record<string, string> }>;
  totalMatchedRows: number;
}

export interface DashboardState {
  kpis: KpiCardSpec[];
  charts: ChartConfigSpec[];
  insights: AIInsightsBundle;
  filterFacets: Array<{
    columnKey: string;
    label: string;
    values: string[];
  }>;
  dateRangeBounds?: {
    columnKey: string;
    label: string;
    minDate: string;
    maxDate: string;
  };
}

export interface FormalReportConfig {
  title: string;
  subtitle: string;
  organizationName: string;
  logoDataUrl: string;
  reportDate: string;
  referenceNumber: string;
  classificationLabel: string;
  executiveSummary: string;
  methodologyText: string;
  qualityAssessmentText: string;
  findingsText: string;
  risksText: string;
  recommendationsText: string;
  conclusionText: string;
  preparedByName: string;
  preparedByTitle: string;
  reviewedByName: string;
  reviewedByTitle: string;
  approvedByName: string;
  approvedByTitle: string;
  chartInterpretations: Record<string, string>;
}

export interface WorkspaceDetail extends WorkspaceSummary {
  tables: ExtractedTable[];
  committedHeaders: string[];
  committedPreviewRows: string[][];
  combineMode: 'single' | 'append' | 'join';
  warnings: string[];
  profiles?: ColumnProfile[];
  relationships?: RelationshipFinding[];
  quality?: DatasetQualitySummary;
  dashboard?: DashboardState;
  report?: FormalReportConfig;
}

export interface UploadResponse {
  workspace: WorkspaceDetail;
}

export interface CommitTablesPayload {
  selectedTableIds: string[];
  combineMode: 'single' | 'append' | 'join';
  joinKeyColumn?: string;
  editedTables: Array<{
    id: string;
    headers: string[];
    rows: string[][];
  }>;
}
