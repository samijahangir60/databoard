import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import Papa from 'papaparse';
import JSZip from 'jszip';
import Tesseract from 'tesseract.js';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractTablesWithGeminiVision, isGeminiConfigured } from './gemini.ts';
import type { ExtractedTable, SupportedFileType } from '../src/types/workspace.ts';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx') as typeof import('xlsx');

const pdfWorkerPath = path.resolve(
  process.cwd(),
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'
);
if (fs.existsSync(pdfWorkerPath)) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(pdfWorkerPath).href;
}

export class ExtractionError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ExtractionError';
    this.statusCode = statusCode;
  }
}

const PREVIEW_ROW_LIMIT = 200;

function isNumericOrFormattedValue(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (/^[$€£¥₹]?\s*-?\d[\d,]*(\.\d+)?%?$/.test(trimmed)) return true;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return true;
  if (/^(true|false|yes|no)$/i.test(trimmed)) return true;
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed)) return true;
  if (/^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(trimmed)) return true;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return true;
  return false;
}

export function normalizeGridWidth(rows: string[][]): string[][] {
  const maxCols = rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (maxCols === 0) return [];
  return rows
    .filter((r) => r.some((cell) => String(cell ?? '').trim() !== ''))
    .map((r) => {
      const padded = new Array<string>(maxCols);
      for (let i = 0; i < maxCols; i++) {
        padded[i] = r[i] == null ? '' : String(r[i]).trim();
      }
      return padded;
    });
}

export function deduplicateHeaders(rawHeaders: string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((h, idx) => {
    const clean = String(h ?? '').trim() || `Column ${idx + 1}`;
    const count = seen.get(clean) ?? 0;
    seen.set(clean, count + 1);
    return count === 0 ? clean : `${clean} (${count + 1})`;
  });
}

export function detectHeaderRow(grid: string[][]): {
  hasInferredHeaders: boolean;
  headers: string[];
  dataRows: string[][];
} {
  if (grid.length === 0) {
    return { hasInferredHeaders: false, headers: [], dataRows: [] };
  }
  const firstRow = grid[0];
  if (grid.length === 1) {
    return {
      hasInferredHeaders: true,
      headers: firstRow.map((_, idx) => `Column ${idx + 1}`),
      dataRows: grid,
    };
  }

  const nonEmptyFirst = firstRow.filter((c) => c.trim() !== '');
  const numericLikeCount = nonEmptyFirst.filter((c) => isNumericOrFormattedValue(c)).length;
  const numericRatio = nonEmptyFirst.length > 0 ? numericLikeCount / nonEmptyFirst.length : 0;

  const uniqueFirst = new Set(nonEmptyFirst.map((c) => c.toLowerCase()));
  const hasDuplicatesInFirst = uniqueFirst.size < nonEmptyFirst.length;

  // Check if first row looks like pure data (numbers, dates, booleans, coordinates)
  const looksLikeData = numericRatio >= 0.35 || (nonEmptyFirst.length === 0) || hasDuplicatesInFirst && numericRatio > 0;

  if (looksLikeData) {
    return {
      hasInferredHeaders: true,
      headers: firstRow.map((_, idx) => `Column ${idx + 1}`),
      dataRows: grid,
    };
  }

  return {
    hasInferredHeaders: false,
    headers: deduplicateHeaders(firstRow),
    dataRows: grid.slice(1),
  };
}

function buildExtractedTable(params: {
  name: string;
  sourceLabel: string;
  extractionMethod: ExtractedTable['extractionMethod'];
  confidence: number;
  rawGrid: string[][];
  editable: boolean;
  warnings?: string[];
  forceHasHeaders?: boolean;
}): Omit<ExtractedTable, 'workspaceId'> | null {
  const normalized = normalizeGridWidth(params.rawGrid);
  if (normalized.length === 0 || normalized[0].length === 0) {
    return null;
  }

  let hasInferredHeaders: boolean;
  let headers: string[];
  let dataRows: string[][];

  if (params.forceHasHeaders === true && normalized.length >= 2) {
    hasInferredHeaders = false;
    headers = deduplicateHeaders(normalized[0]);
    dataRows = normalized.slice(1);
  } else if (params.forceHasHeaders === false) {
    hasInferredHeaders = true;
    headers = normalized[0].map((_, idx) => `Column ${idx + 1}`);
    dataRows = normalized;
  } else {
    const detected = detectHeaderRow(normalized);
    hasInferredHeaders = detected.hasInferredHeaders;
    headers = detected.headers;
    dataRows = detected.dataRows;
  }

  if (dataRows.length === 0) {
    return null;
  }

  const warnings = [...(params.warnings ?? [])];
  if (hasInferredHeaders) {
    warnings.push('No header row was detected; generated placeholder names (Column 1, Column 2, ...) for AI semantic prediction.');
  }

  return {
    id: crypto.randomUUID(),
    name: params.name,
    sourceLabel: params.sourceLabel,
    extractionMethod: params.extractionMethod,
    confidence: params.confidence,
    hasInferredHeaders,
    headers,
    rows: dataRows.slice(0, PREVIEW_ROW_LIMIT),
    totalRowCount: dataRows.length,
    warnings,
    editable: params.editable,
  };
}

async function extractCsv(
  filePath: string,
  originalFilename: string
): Promise<{ tables: Omit<ExtractedTable, 'workspaceId'>[]; warnings: string[] }> {
  const stat = fs.statSync(filePath);
  if (stat.size === 0) {
    throw new ExtractionError('The uploaded CSV file is empty (0 bytes). Please upload a file containing tabular rows.');
  }

  // Quick binary check on first 4KB
  const fd = fs.openSync(filePath, 'r');
  const probe = Buffer.alloc(Math.min(4096, stat.size));
  fs.readSync(fd, probe, 0, probe.length, 0);
  fs.closeSync(fd);
  if (probe.includes(0)) {
    throw new ExtractionError('This file contains binary null bytes and does not appear to be a valid text CSV file.');
  }

  return new Promise((resolve, reject) => {
    const previewRows: string[][] = [];
    let firstRow: string[] | null = null;
    let totalDataRows = 0;
    let maxCols = 0;
    let headerChecked = false;
    let hasInferredHeaders = false;
    let headers: string[] = [];
    let parseErrors = 0;

    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    Papa.parse<string[]>(stream, {
      skipEmptyLines: 'greedy',
      step(results) {
        if (results.errors?.length) {
          parseErrors += results.errors.length;
        }
        const row = (results.data ?? []).map((cell) => String(cell ?? '').trim());
        if (!row.some((c) => c !== '')) return;

        if (!firstRow) {
          firstRow = row;
          maxCols = Math.max(maxCols, row.length);
          return;
        }

        if (!headerChecked) {
          headerChecked = true;
          const probeGrid = normalizeGridWidth([firstRow, row]);
          const detected = detectHeaderRow(probeGrid);
          hasInferredHeaders = detected.hasInferredHeaders;
          headers = detected.headers;
          if (hasInferredHeaders) {
            previewRows.push(probeGrid[0]);
            previewRows.push(probeGrid[1]);
            totalDataRows = 2;
          } else {
            previewRows.push(probeGrid[1]);
            totalDataRows = 1;
          }
          maxCols = Math.max(maxCols, headers.length);
          return;
        }

        totalDataRows += 1;
        maxCols = Math.max(maxCols, row.length);
        if (previewRows.length < PREVIEW_ROW_LIMIT) {
          previewRows.push(row);
        }
      },
      complete() {
        if (!firstRow || totalDataRows === 0) {
          reject(new ExtractionError('No usable data rows were found in this CSV file.'));
          return;
        }

        while (headers.length < maxCols) {
          headers.push(`Column ${headers.length + 1}`);
        }
        const paddedPreview = previewRows.map((r) => {
          const out = new Array<string>(headers.length);
          for (let i = 0; i < headers.length; i++) {
            out[i] = r[i] ?? '';
          }
          return out;
        });

        const warnings: string[] = [];
        if (hasInferredHeaders) {
          warnings.push('No header row was detected; generated placeholder column names.');
        }
        if (parseErrors > 0) {
          warnings.push(`Recovered from ${parseErrors} minor CSV formatting irregularities.`);
        }
        if (totalDataRows > PREVIEW_ROW_LIMIT) {
          warnings.push(`Showing first ${PREVIEW_ROW_LIMIT.toLocaleString()} of ${totalDataRows.toLocaleString()} rows in preview; all rows stream into backend storage on confirmation.`);
        }

        resolve({
          tables: [
            {
              id: crypto.randomUUID(),
              name: path.parse(originalFilename).name,
              sourceLabel: 'CSV Stream',
              extractionMethod: 'csv_stream',
              confidence: 0.99,
              hasInferredHeaders,
              headers,
              rows: paddedPreview,
              totalRowCount: totalDataRows,
              warnings,
              editable: true,
            },
          ],
          warnings,
        });
      },
      error(err) {
        reject(new ExtractionError(`Could not parse CSV file: ${err.message}`));
      },
    });
  });
}

export async function streamAllCsvRows(
  filePath: string,
  hasInferredHeaders: boolean,
  editedPreviewRows: Map<number, string[]>,
  colCount: number,
  onBatch: (batch: string[][]) => void
): Promise<number> {
  return new Promise((resolve, reject) => {
    let skippedHeader = false;
    let rowIndex = 0;
    let totalWritten = 0;
    let batch: string[][] = [];
    const BATCH_SIZE = 2000;

    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    Papa.parse<string[]>(stream, {
      skipEmptyLines: 'greedy',
      step(results) {
        const raw = (results.data ?? []).map((c) => String(c ?? '').trim());
        if (!raw.some((c) => c !== '')) return;

        if (!hasInferredHeaders && !skippedHeader) {
          skippedHeader = true;
          return;
        }

        const override = editedPreviewRows.get(rowIndex);
        const sourceRow = override ?? raw;
        const normalized = new Array<string>(colCount);
        for (let i = 0; i < colCount; i++) {
          normalized[i] = sourceRow[i] ?? '';
        }

        batch.push(normalized);
        rowIndex += 1;
        totalWritten += 1;

        if (batch.length >= BATCH_SIZE) {
          onBatch(batch);
          batch = [];
        }
      },
      complete() {
        if (batch.length > 0) {
          onBatch(batch);
        }
        resolve(totalWritten);
      },
      error(err) {
        reject(new ExtractionError(`Failed while streaming CSV rows: ${err.message}`));
      },
    });
  });
}

function splitSheetIntoTables(grid: string[][], sheetName: string): Array<{ label: string; rows: string[][] }> {
  // Split only if there are >= 2 consecutive blank rows separating non-empty blocks with >= 2 rows each
  const blocks: string[][][] = [];
  let current: string[][] = [];
  let consecutiveBlank = 0;

  for (const row of grid) {
    const hasContent = row.some((c) => String(c ?? '').trim() !== '');
    if (hasContent) {
      if (consecutiveBlank >= 2 && current.length >= 2) {
        blocks.push(current);
        current = [];
      }
      consecutiveBlank = 0;
      current.push(row.map((c) => String(c ?? '').trim()));
    } else {
      consecutiveBlank += 1;
    }
  }
  if (current.length > 0) {
    blocks.push(current);
  }

  if (blocks.length <= 1) {
    return [{ label: sheetName, rows: blocks[0] ?? [] }];
  }
  return blocks.map((b, idx) => ({ label: `${sheetName} (Table ${idx + 1})`, rows: b }));
}

function extractExcel(
  filePath: string
): { tables: Omit<ExtractedTable, 'workspaceId'>[]; warnings: string[] } {
  let workbook: import('xlsx').WorkBook;
  try {
    workbook = XLSX.readFile(filePath, { cellDates: true });
  } catch (err) {
    throw new ExtractionError(
      `Could not open Excel workbook. The file may be corrupt or password-protected (${err instanceof Error ? err.message : 'parse error'}).`
    );
  }

  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new ExtractionError('This Excel workbook contains no sheets.');
  }

  const tables: Omit<ExtractedTable, 'workspaceId'>[] = [];
  const warnings: string[] = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const rawGrid = XLSX.utils.sheet_to_json<string[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: true,
    });

    const segments = splitSheetIntoTables(rawGrid, sheetName);
    for (const seg of segments) {
      const built = buildExtractedTable({
        name: seg.label,
        sourceLabel: `Sheet: ${sheetName}`,
        extractionMethod: 'spreadsheet',
        confidence: 0.99,
        rawGrid: seg.rows,
        editable: true,
      });
      if (built) {
        tables.push(built);
      }
    }
  }

  if (tables.length === 0) {
    throw new ExtractionError('No usable tabular data was found across any sheet in this Excel workbook.');
  }

  return { tables, warnings };
}

export function readAllExcelSheetRows(
  filePath: string,
  tableName: string,
  hasInferredHeaders: boolean
): string[][] {
  const workbook = XLSX.readFile(filePath, { cellDates: true });
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rawGrid = XLSX.utils.sheet_to_json<string[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: true,
    });
    const segments = splitSheetIntoTables(rawGrid, sheetName);
    for (const seg of segments) {
      if (seg.label === tableName) {
        const normalized = normalizeGridWidth(seg.rows);
        return hasInferredHeaders ? normalized : normalized.slice(1);
      }
    }
  }
  return [];
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

async function extractDocx(
  filePath: string
): Promise<{ tables: Omit<ExtractedTable, 'workspaceId'>[]; warnings: string[] }> {
  const buffer = fs.readFileSync(filePath);
  if (buffer.length === 0) {
    throw new ExtractionError('The uploaded Word document is empty.');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new ExtractionError('This file is not a valid .docx archive (it may be corrupt or an unsupported legacy .doc binary).');
  }

  const docEntry = zip.file('word/document.xml');
  if (!docEntry) {
    throw new ExtractionError('Could not locate document content inside this .docx file.');
  }

  const xml = await docEntry.async('text');
  const tables: Omit<ExtractedTable, 'workspaceId'>[] = [];
  const warnings: string[] = [];

  const tblRegex = /<w:tbl\b[^>]*>([\s\S]*?)<\/w:tbl>/g;
  let tblMatch: RegExpExecArray | null;
  let tableIdx = 0;

  while ((tblMatch = tblRegex.exec(xml)) !== null) {
    tableIdx += 1;
    const tblXml = tblMatch[1];
    const rawGrid: string[][] = [];

    const trRegex = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
    let trMatch: RegExpExecArray | null;
    while ((trMatch = trRegex.exec(tblXml)) !== null) {
      const trXml = trMatch[1];
      const rowCells: string[] = [];
      const tcRegex = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
      let tcMatch: RegExpExecArray | null;
      while ((tcMatch = tcRegex.exec(trXml)) !== null) {
        const tcXml = tcMatch[1];
        const paragraphs: string[] = [];
        const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
        let pMatch: RegExpExecArray | null;
        while ((pMatch = pRegex.exec(tcXml)) !== null) {
          const textPieces: string[] = [];
          const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
          let tMatch: RegExpExecArray | null;
          while ((tMatch = tRegex.exec(pMatch[1])) !== null) {
            textPieces.push(decodeXmlEntities(tMatch[1]));
          }
          const line = textPieces.join('').trim();
          if (line) paragraphs.push(line);
        }
        rowCells.push(paragraphs.join(' ').trim());
      }
      if (rowCells.some((c) => c !== '')) {
        rawGrid.push(rowCells);
      }
    }

    const built = buildExtractedTable({
      name: `Word Table ${tableIdx}`,
      sourceLabel: `DOCX Table #${tableIdx}`,
      extractionMethod: 'docx_xml',
      confidence: 0.95,
      rawGrid,
      editable: true,
    });
    if (built) {
      tables.push(built);
    }
  }

  // Fallback: check delimited paragraphs if no XML tables found
  if (tables.length === 0) {
    const paragraphs: string[] = [];
    const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
    let pMatch: RegExpExecArray | null;
    while ((pMatch = pRegex.exec(xml)) !== null) {
      const pieces: string[] = [];
      const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tRegex.exec(pMatch[1])) !== null) {
        pieces.push(decodeXmlEntities(tMatch[1]));
      }
      const line = pieces.join('').trim();
      if (line) paragraphs.push(line);
    }

    const tabOrPipeLines = paragraphs.filter((l) => l.includes('\t') || (l.split('|').length >= 3));
    if (tabOrPipeLines.length >= 3) {
      const delimiter = tabOrPipeLines[0].includes('\t') ? '\t' : '|';
      const grid = tabOrPipeLines.map((l) =>
        l
          .split(delimiter)
          .map((c) => c.trim())
          .filter((_, idx, arr) => !(delimiter === '|' && (idx === 0 || idx === arr.length - 1) && arr[idx] === ''))
      );
      const built = buildExtractedTable({
        name: 'Delimited Text Table',
        sourceLabel: 'DOCX Structured Text',
        extractionMethod: 'docx_xml',
        confidence: 0.82,
        rawGrid: grid,
        editable: true,
        warnings: ['Extracted from delimiter-separated paragraphs; please review cell boundaries.'],
      });
      if (built) tables.push(built);
    }
  }

  if (tables.length === 0) {
    throw new ExtractionError(
      'No usable tabular data was found in this Word document. InsightForge detected narrative prose only and never invents data.'
    );
  }

  return { tables, warnings };
}

interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
}

function reconstructTableFromPositionedItems(items: PdfTextItem[]): string[][] {
  if (items.length === 0) return [];
  // Group into rows by Y coordinate (PDF Y grows upwards, so sort descending Y)
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: PdfTextItem[][] = [];
  const Y_TOLERANCE = 4.5;

  for (const item of sorted) {
    const lastRow = rows[rows.length - 1];
    if (!lastRow || Math.abs(lastRow[0].y - item.y) > Y_TOLERANCE) {
      rows.push([item]);
    } else {
      lastRow.push(item);
    }
  }

  // Sort each row left-to-right and merge tight adjacent fragments into single cells
  const cellRows: Array<Array<{ x: number; text: string }>> = rows.map((row) => {
    const ordered = [...row].sort((a, b) => a.x - b.x);
    const cells: Array<{ x: number; endX: number; text: string }> = [];
    for (const token of ordered) {
      const prev = cells[cells.length - 1];
      if (prev && token.x - prev.endX < 9) {
        prev.text = `${prev.text} ${token.str}`.trim();
        prev.endX = Math.max(prev.endX, token.x + token.width);
      } else {
        cells.push({ x: token.x, endX: token.x + token.width, text: token.str.trim() });
      }
    }
    return cells.map((c) => ({ x: c.x, text: c.text }));
  });

  // Filter rows that look like multi-column table lines (>= 2 cells)
  const multiCellRows = cellRows.filter((r) => r.length >= 2);
  if (multiCellRows.length < 2) {
    return [];
  }

  // Cluster column X anchors across multi-cell rows
  const allXs = multiCellRows.flatMap((r) => r.map((c) => c.x)).sort((a, b) => a - b);
  const colAnchors: number[] = [];
  for (const x of allXs) {
    if (colAnchors.length === 0 || x - colAnchors[colAnchors.length - 1] > 26) {
      colAnchors.push(x);
    }
  }

  if (colAnchors.length < 2) return [];

  return multiCellRows.map((row) => {
    const out = new Array<string>(colAnchors.length).fill('');
    for (const cell of row) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < colAnchors.length; i++) {
        const dist = Math.abs(cell.x - colAnchors[i]);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      out[bestIdx] = out[bestIdx] ? `${out[bestIdx]} ${cell.text}` : cell.text;
    }
    return out;
  });
}

async function extractPdf(
  filePath: string,
  originalFilename: string
): Promise<{ tables: Omit<ExtractedTable, 'workspaceId'>[]; warnings: string[] }> {
  const buffer = fs.readFileSync(filePath);
  if (buffer.length === 0) {
    throw new ExtractionError('The uploaded PDF file is empty.');
  }

  let pdfDoc: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      verbosity: 0,
      useSystemFonts: true,
    });
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    throw new ExtractionError(
      `Could not open PDF document. It may be corrupt or encrypted (${err instanceof Error ? err.message : 'PDF error'}).`
    );
  }

  const tables: Omit<ExtractedTable, 'workspaceId'>[] = [];
  const warnings: string[] = [];
  let totalTextItems = 0;

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const content = await page.getTextContent();
    const items: PdfTextItem[] = [];
    for (const rawItem of content.items) {
      if ('str' in rawItem && rawItem.str.trim()) {
        items.push({
          str: rawItem.str.trim(),
          x: Number(rawItem.transform?.[4] ?? 0),
          y: Number(rawItem.transform?.[5] ?? 0),
          width: Number(rawItem.width ?? 0),
        });
      }
    }
    totalTextItems += items.length;
    const grid = reconstructTableFromPositionedItems(items);
    if (grid.length >= 2) {
      const built = buildExtractedTable({
        name: `PDF Page ${p} Table`,
        sourceLabel: `PDF Page ${p} of ${pdfDoc.numPages}`,
        extractionMethod: 'pdf_text_layout',
        confidence: 0.88,
        rawGrid: grid,
        editable: true,
        warnings: ['Extracted from PDF text coordinates. Review cells and headers before analysis.'],
      });
      if (built) tables.push(built);
    }
  }

  // If scanned PDF (no/minimal text layer) or layout heuristic found nothing, try Gemini Vision document extraction
  if (tables.length === 0 && isGeminiConfigured()) {
    try {
      const visionTables = await extractTablesWithGeminiVision({
        base64Data: buffer.toString('base64'),
        mimeType: 'application/pdf',
        filename: originalFilename,
        isPdfDocument: true,
      });

      for (const vt of visionTables) {
        const rawGrid = vt.hasHeaders ? [vt.headers, ...vt.rows] : vt.rows;
        const built = buildExtractedTable({
          name: vt.tableName || 'Scanned PDF Table',
          sourceLabel: totalTextItems < 10 ? 'Scanned PDF (AI Vision OCR)' : 'PDF Layout (AI Vision)',
          extractionMethod: 'gemini_vision',
          confidence: 0.9,
          rawGrid,
          editable: true,
          forceHasHeaders: vt.hasHeaders,
          warnings: [
            vt.notes || 'Extracted via Gemini Vision OCR. Verify all numbers and headings in the editable grid.',
          ],
        });
        if (built) tables.push(built);
      }
    } catch (err) {
      warnings.push(
        `Scanned PDF fallback encountered an issue: ${err instanceof Error ? err.message : 'Vision error'}`
      );
    }
  }

  if (tables.length === 0) {
    throw new ExtractionError(
      totalTextItems < 10
        ? 'This PDF appears to be a scanned image with no embedded text layer and no extractable table could be verified.'
        : 'No structured tabular data could be detected in this PDF. InsightForge detected unstructured prose only and never invents data.'
    );
  }

  return { tables, warnings };
}

function parseOcrTextToGrid(text: string): string[][] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) return [];

  // Try pipe or tab delimiters first, then 2+ space columns
  const pipeLines = lines.filter((l) => l.includes('|')).length;
  if (pipeLines >= lines.length * 0.5) {
    return lines.map((l) =>
      l
        .split('|')
        .map((c) => c.trim())
        .filter((c, i, arr) => !((i === 0 || i === arr.length - 1) && c === ''))
    );
  }

  const multiSpaceGrid = lines.map((l) => l.split(/\t|\s{2,}/).map((c) => c.trim()).filter(Boolean));
  const multiColCount = multiSpaceGrid.filter((r) => r.length >= 2).length;
  if (multiColCount >= 2) {
    return multiSpaceGrid.filter((r) => r.length >= 2);
  }

  // Last resort: single-space split if rows share identical token count >= 2
  const spaceGrid = lines.map((l) => l.split(/\s+/).filter(Boolean));
  const counts = spaceGrid.map((r) => r.length);
  const modeCount = counts.sort((a, b) => a - b)[Math.floor(counts.length / 2)] ?? 0;
  if (modeCount >= 2) {
    return spaceGrid.filter((r) => r.length >= 2);
  }
  return [];
}

async function extractImageOcr(
  filePath: string,
  originalFilename: string,
  fileType: SupportedFileType,
  preferVision = false
): Promise<{ tables: Omit<ExtractedTable, 'workspaceId'>[]; warnings: string[] }> {
  const buffer = fs.readFileSync(filePath);
  if (buffer.length === 0) {
    throw new ExtractionError('The uploaded image file is empty.');
  }

  const mimeMap: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
  };
  const mimeType = mimeMap[fileType] ?? 'image/png';

  const tables: Omit<ExtractedTable, 'workspaceId'>[] = [];
  const warnings: string[] = [];

  if (!preferVision) {
    try {
      const result = await Tesseract.recognize(filePath, 'eng');
      const ocrConf = Number(result.data.confidence ?? 0) / 100;
      const grid = parseOcrTextToGrid(result.data.text || '');

      if (grid.length >= 2 && ocrConf >= 0.48) {
        const built = buildExtractedTable({
          name: `${path.parse(originalFilename).name} (OCR)`,
          sourceLabel: `Tesseract OCR (${Math.round(ocrConf * 100)}% confidence)`,
          extractionMethod: 'tesseract_ocr',
          confidence: Number(ocrConf.toFixed(2)),
          rawGrid: grid,
          editable: true,
          warnings: [
            `Extracted via Tesseract.js OCR (${Math.round(ocrConf * 100)}% confidence). Review cells or click "Enhance with AI Vision" if columns shifted.`,
          ],
        });
        if (built) tables.push(built);
      }
    } catch (err) {
      warnings.push(`Local OCR warning: ${err instanceof Error ? err.message : 'OCR error'}`);
    }
  }

  // Fallback to Gemini Vision when Tesseract yields weak/no table or user explicitly requested Vision
  if ((tables.length === 0 || preferVision) && isGeminiConfigured()) {
    try {
      const visionTables = await extractTablesWithGeminiVision({
        base64Data: buffer.toString('base64'),
        mimeType,
        filename: originalFilename,
        isPdfDocument: false,
      });

      if (visionTables.length > 0) {
        // Prefer Vision output if we had no tables or user explicitly asked for AI Vision
        if (preferVision) tables.length = 0;
        for (const vt of visionTables) {
          const rawGrid = vt.hasHeaders ? [vt.headers, ...vt.rows] : vt.rows;
          const built = buildExtractedTable({
            name: vt.tableName || `${path.parse(originalFilename).name} (AI Vision)`,
            sourceLabel: 'Gemini Vision Table OCR',
            extractionMethod: 'gemini_vision',
            confidence: 0.93,
            rawGrid,
            editable: true,
            forceHasHeaders: vt.hasHeaders,
            warnings: [
              vt.notes || 'Extracted with Gemini Vision table reconstruction. Please review every cell before running analysis.',
            ],
          });
          if (built) tables.push(built);
        }
      }
    } catch (err) {
      if (tables.length === 0) {
        throw new ExtractionError(
          `OCR and AI Vision extraction could not find a structured table (${err instanceof Error ? err.message : 'Vision unavailable'}).`
        );
      }
      warnings.push(`AI Vision enhancement failed: ${err instanceof Error ? err.message : 'error'}`);
    }
  }

  if (tables.length === 0) {
    throw new ExtractionError(
      'No usable tabular data could be read from this image. Please upload a clearer table image or spreadsheet.'
    );
  }

  return { tables, warnings };
}

export async function extractTablesFromFile(
  filePath: string,
  originalFilename: string,
  fileType: SupportedFileType,
  options?: { preferVision?: boolean }
): Promise<{ tables: Omit<ExtractedTable, 'workspaceId'>[]; warnings: string[] }> {
  switch (fileType) {
    case 'csv':
      return extractCsv(filePath, originalFilename);
    case 'xlsx':
    case 'xls':
      return extractExcel(filePath);
    case 'docx':
      return extractDocx(filePath);
    case 'pdf':
      return extractPdf(filePath, originalFilename);
    case 'png':
    case 'jpg':
    case 'jpeg':
      return extractImageOcr(filePath, originalFilename, fileType, options?.preferVision);
    default:
      throw new ExtractionError(`Unsupported file extension: .${fileType}`);
  }
}
