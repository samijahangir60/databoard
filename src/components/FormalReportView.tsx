import { useEffect, useMemo, useState } from 'react';
import * as echarts from 'echarts';
import { jsPDF } from 'jspdf';
import {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import {
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileText,
  ImagePlus,
  Save,
  Trash2,
} from 'lucide-react';
import { BubbleButton } from './BubbleButton';
import { playPopSound, playSuccessChime } from '../utils/sound';
import type {
  ChartConfigSpec,
  ChartDataPayload,
  FormalReportConfig,
  WorkspaceDetail,
} from '../types/workspace';

interface FormalReportViewProps {
  workspace: WorkspaceDetail;
  initialCaptures: Record<string, string>;
  onReportSaved: (report: FormalReportConfig) => void;
}

function buildOffscreenChartPng(
  spec: ChartConfigSpec,
  data: ChartDataPayload
): string | null {
  if (spec.chartType === 'map') return null;
  const host = document.createElement('div');
  host.style.width = '900px';
  host.style.height = '440px';
  host.style.position = 'fixed';
  host.style.left = '-9999px';
  host.style.top = '-9999px';
  document.body.appendChild(host);

  try {
    const chart = echarts.init(host, undefined, { renderer: 'canvas', devicePixelRatio: 2 });
    const PALETTE = ['#065F46', '#F97316', '#047857', '#FB923C', '#0D9488', '#F59E0B'];
    let option: echarts.EChartsOption = { animation: false };

    if (spec.chartType === 'line' || spec.chartType === 'area') {
      option = {
        animation: false,
        grid: { left: 55, right: 24, top: 24, bottom: 40, containLabel: true },
        xAxis: { type: 'category', data: data.categories ?? [] },
        yAxis: { type: 'value' },
        series: [
          {
            type: 'line',
            smooth: 0.3,
            data: data.series?.[0]?.data ?? [],
            lineStyle: { width: 3, color: '#065F46' },
            areaStyle: spec.chartType === 'area' ? { color: 'rgba(6,95,70,0.2)' } : undefined,
          },
        ],
      };
    } else if (spec.chartType === 'bar' || spec.chartType === 'histogram') {
      option = {
        animation: false,
        color: PALETTE,
        grid: { left: 55, right: 24, top: 24, bottom: 44, containLabel: true },
        xAxis: { type: 'category', data: data.categories ?? [] },
        yAxis: { type: 'value' },
        series: [
          {
            type: 'bar',
            data: data.series?.[0]?.data ?? [],
            itemStyle: { color: spec.chartType === 'histogram' ? '#F97316' : '#065F46' },
          },
        ],
      };
    } else if (spec.chartType === 'hbar') {
      option = {
        animation: false,
        grid: { left: 20, right: 28, top: 20, bottom: 28, containLabel: true },
        xAxis: { type: 'value' },
        yAxis: { type: 'category', data: [...(data.categories ?? [])].reverse() },
        series: [
          {
            type: 'bar',
            data: [...(data.series?.[0]?.data ?? [])].reverse(),
            itemStyle: { color: '#065F46' },
          },
        ],
      };
    } else if (spec.chartType === 'donut') {
      const cats = data.categories ?? [];
      const vals = data.series?.[0]?.data ?? [];
      option = {
        animation: false,
        color: PALETTE,
        legend: { bottom: 6 },
        series: [
          {
            type: 'pie',
            radius: ['45%', '72%'],
            data: cats.map((name, i) => ({ name, value: vals[i] ?? 0 })),
          },
        ],
      };
    } else if (spec.chartType === 'scatter') {
      option = {
        animation: false,
        xAxis: { type: 'value' },
        yAxis: { type: 'value' },
        series: [{ type: 'scatter', data: data.points ?? [], itemStyle: { color: '#F97316' } }],
      };
    } else if (spec.chartType === 'boxplot') {
      const boxes = data.boxplotData ?? [];
      option = {
        animation: false,
        xAxis: { type: 'category', data: boxes.map((b) => b.name) },
        yAxis: { type: 'value' },
        series: [{ type: 'boxplot', data: boxes.map((b) => b.stats) }],
      };
    } else if (spec.chartType === 'heatmap') {
      option = {
        animation: false,
        grid: { left: 95, right: 60, top: 20, bottom: 55, containLabel: true },
        xAxis: { type: 'category', data: data.heatmapLabels ?? [] },
        yAxis: { type: 'category', data: data.heatmapLabels ?? [] },
        visualMap: { min: -1, max: 1, inRange: { color: ['#F97316', '#FFF7ED', '#065F46'] } },
        series: [{ type: 'heatmap', data: data.heatmapMatrix ?? [], label: { show: true } }],
      };
    } else if (spec.chartType === 'treemap') {
      option = {
        animation: false,
        color: PALETTE,
        series: [{ type: 'treemap', breadcrumb: { show: false }, data: data.treemapNodes ?? [] }],
      };
    }

    chart.setOption(option);
    const url = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#FFFFFF' });
    chart.dispose();
    return url;
  } catch {
    return null;
  } finally {
    document.body.removeChild(host);
  }
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] ?? '';
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function FormalReportView({
  workspace,
  initialCaptures,
  onReportSaved,
}: FormalReportViewProps) {
  const fallbackReport: FormalReportConfig = useMemo(
    () =>
      workspace.report ?? {
        title: `${workspace.name} — Analytical Assessment Report`,
        subtitle: 'Data Quality, Statistical Findings & Visual Intelligence Briefing',
        organizationName: 'Office of Strategic Analytics',
        logoDataUrl: '',
        reportDate: new Date().toISOString().slice(0, 10),
        referenceNumber: `IF-${new Date().getFullYear()}-1001`,
        classificationLabel: 'OFFICIAL — INTERNAL USE',
        executiveSummary: workspace.dashboard?.insights.executiveSummary ?? '',
        methodologyText: '',
        qualityAssessmentText: '',
        findingsText: workspace.dashboard?.insights.keyFindings.join('\n') ?? '',
        risksText: workspace.dashboard?.insights.anomalies.join('\n') ?? '',
        recommendationsText: workspace.dashboard?.insights.recommendedActions.join('\n') ?? '',
        conclusionText: '',
        preparedByName: 'Lead Data Analyst',
        preparedByTitle: 'Analytics Division',
        reviewedByName: 'Senior Statistician',
        reviewedByTitle: 'Quality Assurance',
        approvedByName: 'Director',
        approvedByTitle: 'Executive Office',
        chartInterpretations: {},
      },
    [workspace]
  );

  const [report, setReport] = useState<FormalReportConfig>(fallbackReport);
  const [mode, setMode] = useState<'edit' | 'preview'>('preview');
  const [captures, setCaptures] = useState<Record<string, string>>(initialCaptures);
  const [dashboardOverviewPng, setDashboardOverviewPng] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const charts = workspace.dashboard?.charts ?? [];
  const kpis = workspace.dashboard?.kpis ?? [];
  const profiles = workspace.profiles ?? [];
  const quality = workspace.quality;

  useEffect(() => {
    setReport(fallbackReport);
  }, [fallbackReport]);

  useEffect(() => {
    setCaptures((prev) => ({ ...initialCaptures, ...prev }));
  }, [initialCaptures]);

  // Ensure every non-map chart has a crisp PNG even if user navigated straight to Report
  useEffect(() => {
    let cancelled = false;
    const missing = charts.filter((c) => c.chartType !== 'map' && !captures[c.id]);
    if (missing.length === 0) return;

    (async () => {
      try {
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(workspace.id)}/dashboard/query`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filters: { search: '', categoryFilters: {} }, charts }),
          }
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { chartPayloads: Record<string, ChartDataPayload> };
        const generated: Record<string, string> = {};
        for (const ch of missing) {
          const payload = data.chartPayloads?.[ch.id];
          if (payload) {
            const url = buildOffscreenChartPng(ch, payload);
            if (url) generated[ch.id] = url;
          }
        }
        if (!cancelled && Object.keys(generated).length > 0) {
          setCaptures((prev) => ({ ...generated, ...prev }));
        }
      } catch {
        // Ignore
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [workspace.id, charts]);

  // Build composite high-res picture of complete dashboard
  useEffect(() => {
    const validCharts = charts.filter((c) => captures[c.id]);
    if (validCharts.length === 0) return;

    let cancelled = false;
    (async () => {
      const canvas = document.createElement('canvas');
      const W = 1400;
      const rowsNeeded = Math.max(1, Math.ceil(validCharts.length / 2));
      canvas.width = W;
      canvas.height = 170 + rowsNeeded * 410;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.fillStyle = '#065F46';
      ctx.fillRect(0, 0, W, 10);
      ctx.fillStyle = '#0F172A';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillText(`Dashboard Overview · ${workspace.name}`, 32, 48);

      kpis.slice(0, 4).forEach((k, idx) => {
        const kx = 32 + idx * 336;
        ctx.fillStyle = '#F8FAFC';
        ctx.strokeStyle = '#CBD5E1';
        ctx.fillRect(kx, 70, 318, 72);
        ctx.strokeRect(kx, 70, 318, 72);
        ctx.fillStyle = '#64748B';
        ctx.font = '13px sans-serif';
        ctx.fillText(k.label, kx + 12, 94);
        ctx.fillStyle = '#0F172A';
        ctx.font = 'bold 22px monospace';
        ctx.fillText(k.formattedValue, kx + 12, 124);
      });

      await Promise.all(
        validCharts.map(
          (ch, idx) =>
            new Promise<void>((resolve) => {
              const img = new Image();
              img.onload = () => {
                const col = idx % 2;
                const row = Math.floor(idx / 2);
                const x = 32 + col * 676;
                const y = 165 + row * 400;
                ctx.strokeStyle = '#E2E8F0';
                ctx.strokeRect(x, y, 656, 382);
                ctx.fillStyle = '#0F172A';
                ctx.font = 'bold 15px sans-serif';
                ctx.fillText(ch.title, x + 14, y + 26);
                ctx.drawImage(img, x + 12, y + 36, 632, 332);
                resolve();
              };
              img.onerror = () => resolve();
              img.src = captures[ch.id];
            })
        )
      );

      if (!cancelled) {
        setDashboardOverviewPng(canvas.toDataURL('image/png'));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [captures, charts, kpis, workspace.name]);

  const handleSaveReport = async () => {
    playPopSound();
    setIsSaving(true);
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspace.id)}/report`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(report),
      });
      if (!res.ok) throw new Error('Save failed');
      onReportSaved(report);
      setSavedNotice(true);
      playSuccessChime();
      window.setTimeout(() => setSavedNotice(false), 2500);
    } finally {
      setIsSaving(false);
    }
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setReport((r) => ({ ...r, logoDataUrl: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleExportPdf = () => {
    playPopSound();
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pw = doc.internal.pageSize.getWidth(); // 210
    const ph = doc.internal.pageSize.getHeight(); // 297
    const margin = 20;
    const contentW = pw - margin * 2;

    // Cover Page (Page 1)
    doc.setFillColor(6, 95, 70);
    doc.rect(0, 0, pw, 14, 'F');
    doc.setFillColor(249, 115, 22);
    doc.rect(0, 14, pw, 2, 'F');

    doc.setFontSize(10);
    doc.setTextColor(180, 83, 9);
    doc.text(report.classificationLabel.toUpperCase(), pw / 2, 28, { align: 'center' });

    let yCursor = 56;
    if (report.logoDataUrl) {
      try {
        doc.addImage(report.logoDataUrl, 'PNG', pw / 2 - 14, yCursor - 20, 28, 28);
        yCursor += 20;
      } catch {
        // Ignore invalid image format
      }
    }

    doc.setFontSize(12);
    doc.setTextColor(6, 95, 70);
    doc.text(report.organizationName.toUpperCase(), pw / 2, yCursor, { align: 'center' });
    yCursor += 18;

    doc.setFontSize(22);
    doc.setTextColor(15, 23, 42);
    const titleLines = doc.splitTextToSize(report.title, contentW);
    doc.text(titleLines, pw / 2, yCursor, { align: 'center' });
    yCursor += titleLines.length * 10 + 6;

    doc.setFontSize(12);
    doc.setTextColor(71, 85, 105);
    const subLines = doc.splitTextToSize(report.subtitle, contentW);
    doc.text(subLines, pw / 2, yCursor, { align: 'center' });

    doc.setDrawColor(203, 213, 225);
    doc.line(margin, 215, pw - margin, 215);
    doc.setFontSize(10);
    doc.setTextColor(51, 65, 85);
    doc.text(`Reference No: ${report.referenceNumber}`, margin, 226);
    doc.text(`Date of Issue: ${report.reportDate}`, margin, 233);
    doc.text(`Source Dataset: ${workspace.originalFilename}`, margin, 240);
    doc.text(`Prepared By: ${report.preparedByName} (${report.preparedByTitle})`, margin, 247);

    // Helper for paginated body pages with headers/footers
    const addBodyPage = () => {
      doc.addPage();
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(`${report.organizationName} · ${report.referenceNumber}`, margin, 12);
      doc.text(report.classificationLabel, pw - margin, 12, { align: 'right' });
      doc.setDrawColor(226, 232, 240);
      doc.line(margin, 15, pw - margin, 15);
      return 24;
    };

    const ensureSpace = (y: number, needed: number) => {
      if (y + needed > ph - 22) {
        return addBodyPage();
      }
      return y;
    };

    const writeSection = (y: number, heading: string, body: string) => {
      let cur = ensureSpace(y, 26);
      doc.setFontSize(14);
      doc.setTextColor(6, 95, 70);
      doc.text(heading, margin, cur);
      cur += 7;
      doc.setFontSize(10);
      doc.setTextColor(30, 41, 59);
      const lines = doc.splitTextToSize(body || '—', contentW);
      for (const line of lines) {
        cur = ensureSpace(cur, 6);
        doc.text(line, margin, cur);
        cur += 5.2;
      }
      return cur + 6;
    };

    // Page 2: TOC & Executive Summary + Methodology + Quality
    let y = addBodyPage();
    doc.setFontSize(15);
    doc.setTextColor(15, 23, 42);
    doc.text('Table of Contents', margin, y);
    y += 8;
    doc.setFontSize(10);
    doc.setTextColor(51, 65, 85);
    const tocItems = [
      '1. Executive Summary',
      '2. Data Source & Methodology',
      '3. Data Quality Assessment',
      '4. Column Dictionary & Confidence',
      '5. Complete Dashboard Overview',
      '6. Analytical Visualizations & Interpretations',
      '7. Key Findings, Risks & Recommendations',
      '8. Conclusion & Official Sign-Off',
    ];
    tocItems.forEach((t) => {
      doc.text(t, margin + 4, y);
      y += 5.5;
    });
    y += 8;

    y = writeSection(y, '1. Executive Summary', report.executiveSummary);
    y = writeSection(y, '2. Data Source & Methodology', report.methodologyText);
    y = writeSection(y, '3. Data Quality Assessment', report.qualityAssessmentText);

    // Table 1: Column Dictionary
    y = ensureSpace(y, 35);
    doc.setFontSize(14);
    doc.setTextColor(6, 95, 70);
    doc.text('4. Column Dictionary & Confidence', margin, y);
    y += 6;
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text('Table 1: Verified schema dictionary, missingness, and confidence scores.', margin, y);
    y += 6;

    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    profiles.forEach((p) => {
      y = ensureSpace(y, 12);
      const line = `${p.finalName} [${p.finalType} · ${p.confidence}% conf · ${p.missingPct}% missing]: ${p.purpose}`;
      const wrapped = doc.splitTextToSize(line, contentW);
      wrapped.forEach((wl: string) => {
        y = ensureSpace(y, 5);
        doc.text(wl, margin, y);
        y += 4.5;
      });
      y += 1.5;
    });

    // Fig 1: Complete Dashboard
    if (dashboardOverviewPng) {
      y = addBodyPage();
      doc.setFontSize(14);
      doc.setTextColor(6, 95, 70);
      doc.text('5. Complete Dashboard Overview', margin, y);
      y += 8;
      doc.addImage(dashboardOverviewPng, 'PNG', margin, y, contentW, 105);
      y += 111;
      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      doc.text(`Figure 1: Complete executive dashboard snapshot for ${workspace.name}.`, margin, y);
      y += 10;
    }

    // Section 6: Individual Charts
    y = ensureSpace(y, 24);
    doc.setFontSize(14);
    doc.setTextColor(6, 95, 70);
    doc.text('6. Analytical Visualizations & Interpretations', margin, y);
    y += 8;

    charts.forEach((ch, idx) => {
      const figNum = idx + 2;
      const imgUrl = captures[ch.id];
      y = ensureSpace(y, imgUrl ? 95 : 28);
      doc.setFontSize(11);
      doc.setTextColor(15, 23, 42);
      doc.text(`6.${idx + 1} ${ch.title}`, margin, y);
      y += 5;

      if (imgUrl) {
        doc.addImage(imgUrl, 'PNG', margin, y, contentW, 72);
        y += 76;
      }
      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      doc.text(`Figure ${figNum}: ${ch.title} (${ch.chartType}).`, margin, y);
      y += 5;

      const interp = report.chartInterpretations[ch.id] || ch.whyThisChart;
      doc.setFontSize(9.5);
      doc.setTextColor(30, 41, 59);
      const lines = doc.splitTextToSize(interp, contentW);
      lines.forEach((l: string) => {
        y = ensureSpace(y, 5);
        doc.text(l, margin, y);
        y += 4.8;
      });
      y += 6;
    });

    y = writeSection(y, '7.1 Key Findings', report.findingsText);
    y = writeSection(y, '7.2 Risks & Anomalies', report.risksText);
    y = writeSection(y, '7.3 Recommendations', report.recommendationsText);
    y = writeSection(y, '8. Conclusion', report.conclusionText);

    // Signature Blocks
    y = ensureSpace(y, 38);
    y += 8;
    const sigW = contentW / 3;
    [
      { role: 'Prepared By', name: report.preparedByName, title: report.preparedByTitle },
      { role: 'Reviewed By', name: report.reviewedByName, title: report.reviewedByTitle },
      { role: 'Approved By', name: report.approvedByName, title: report.approvedByTitle },
    ].forEach((sig, i) => {
      const sx = margin + i * sigW;
      doc.setFontSize(8.5);
      doc.setTextColor(100, 116, 139);
      doc.text(sig.role.toUpperCase(), sx, y);
      doc.setDrawColor(148, 163, 184);
      doc.line(sx, y + 16, sx + sigW - 8, y + 16);
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      doc.text(sig.name, sx, y + 22);
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text(sig.title, sx, y + 27);
    });

    // Page footers across pages 2..N
    const pageCount = doc.getNumberOfPages();
    for (let p = 2; p <= pageCount; p++) {
      doc.setPage(p);
      doc.setDrawColor(226, 232, 240);
      doc.line(margin, ph - 16, pw - margin, ph - 16);
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(`InsightForge Institutional Report · ${report.reportDate}`, margin, ph - 10);
      doc.text(`Page ${p} of ${pageCount}`, pw - margin, ph - 10, { align: 'right' });
    }

    doc.save(`${workspace.name.replace(/\s+/g, '_')}_Formal_Report.pdf`);
    playSuccessChime();
  };

  const handleExportDocx = async () => {
    playPopSound();

    const dictRows = [
      new TableRow({
        children: ['Column', 'Type', 'Confidence', 'Missing %', 'Purpose'].map(
          (hdr) =>
            new TableCell({
              children: [
                new Paragraph({
                  children: [new TextRun({ text: hdr, bold: true, size: 18 })],
                }),
              ],
            })
        ),
      }),
      ...profiles.map(
        (p) =>
          new TableRow({
            children: [
              p.finalName,
              p.finalType,
              `${p.confidence}%`,
              `${p.missingPct}%`,
              p.purpose,
            ].map(
              (cellText) =>
                new TableCell({
                  children: [
                    new Paragraph({
                      children: [new TextRun({ text: cellText, size: 18 })],
                    }),
                  ],
                })
            ),
          })
      ),
    ];

    const children: Array<Paragraph | Table> = [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new TextRun({ text: report.classificationLabel.toUpperCase(), bold: true, color: 'B45309', size: 20 }),
        ],
      }),
      new Paragraph({ text: '' }),
    ];

    if (report.logoDataUrl) {
      try {
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new ImageRun({
                data: dataUrlToUint8Array(report.logoDataUrl),
                transformation: { width: 84, height: 84 },
                type: 'png',
              }),
            ],
          })
        );
      } catch {
        // Skip invalid logo
      }
    }

    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new TextRun({ text: report.organizationName.toUpperCase(), bold: true, color: '065F46', size: 24 }),
        ],
      }),
      new Paragraph({ text: '' }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        heading: HeadingLevel.TITLE,
        children: [new TextRun({ text: report.title, bold: true, size: 42 })],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: report.subtitle, italics: true, size: 24, color: '475569' })],
      }),
      new Paragraph({ text: '' }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new TextRun({
            text: `Reference: ${report.referenceNumber}  |  Date: ${report.reportDate}  |  Dataset: ${workspace.originalFilename}`,
            size: 20,
          }),
        ],
      }),
      new Paragraph({ children: [new PageBreak()] }),

      new Paragraph({ heading: HeadingLevel.HEADING_1, text: 'Table of Contents' }),
      ...[
        '1. Executive Summary',
        '2. Data Source & Methodology',
        '3. Data Quality Assessment',
        '4. Column Dictionary',
        '5. Complete Dashboard Overview',
        '6. Analytical Figures & Interpretations',
        '7. Key Findings, Risks & Recommendations',
        '8. Conclusion & Official Sign-Off',
      ].map((t) => new Paragraph({ text: t })),

      new Paragraph({ text: '' }),
      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '1. Executive Summary' }),
      new Paragraph({ text: report.executiveSummary }),

      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '2. Data Source & Methodology' }),
      new Paragraph({ text: report.methodologyText }),

      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '3. Data Quality Assessment' }),
      new Paragraph({ text: report.qualityAssessmentText }),

      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '4. Column Dictionary' }),
      new Paragraph({
        children: [new TextRun({ text: 'Table 1: Verified column profiles and confidence.', italics: true, size: 18 })],
      }),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: dictRows,
      }),
      new Paragraph({ text: '' }),
      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '5. Complete Dashboard Overview' })
    );

    if (dashboardOverviewPng) {
      children.push(
        new Paragraph({
          children: [
            new ImageRun({
              data: dataUrlToUint8Array(dashboardOverviewPng),
              transformation: { width: 580, height: 320 },
              type: 'png',
            }),
          ],
        }),
        new Paragraph({
          children: [
            new TextRun({
              text: `Figure 1: Complete dashboard overview for ${workspace.name}.`,
              italics: true,
              size: 18,
            }),
          ],
        })
      );
    }

    children.push(
      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '6. Analytical Visualizations & Interpretations' })
    );

    charts.forEach((ch, idx) => {
      const figNum = idx + 2;
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, text: `6.${idx + 1} ${ch.title}` }));
      const imgUrl = captures[ch.id];
      if (imgUrl) {
        children.push(
          new Paragraph({
            children: [
              new ImageRun({
                data: dataUrlToUint8Array(imgUrl),
                transformation: { width: 540, height: 270 },
                type: 'png',
              }),
            ],
          })
        );
      }
      children.push(
        new Paragraph({
          children: [new TextRun({ text: `Figure ${figNum}: ${ch.title}`, italics: true, size: 18 })],
        }),
        new Paragraph({ text: report.chartInterpretations[ch.id] || ch.whyThisChart })
      );
    });

    children.push(
      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '7. Key Findings, Risks & Recommendations' }),
      new Paragraph({ heading: HeadingLevel.HEADING_2, text: '7.1 Key Findings' }),
      new Paragraph({ text: report.findingsText }),
      new Paragraph({ heading: HeadingLevel.HEADING_2, text: '7.2 Risks & Anomalies' }),
      new Paragraph({ text: report.risksText }),
      new Paragraph({ heading: HeadingLevel.HEADING_2, text: '7.3 Recommendations' }),
      new Paragraph({ text: report.recommendationsText }),
      new Paragraph({ heading: HeadingLevel.HEADING_1, text: '8. Conclusion & Official Sign-Off' }),
      new Paragraph({ text: report.conclusionText }),
      new Paragraph({ text: '' }),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [
              { role: 'Prepared By', name: report.preparedByName, title: report.preparedByTitle },
              { role: 'Reviewed By', name: report.reviewedByName, title: report.reviewedByTitle },
              { role: 'Approved By', name: report.approvedByName, title: report.approvedByTitle },
            ].map(
              (sig) =>
                new TableCell({
                  children: [
                    new Paragraph({ children: [new TextRun({ text: sig.role.toUpperCase(), bold: true, size: 16 })] }),
                    new Paragraph({ text: '' }),
                    new Paragraph({ children: [new TextRun({ text: '______________________', size: 18 })] }),
                    new Paragraph({ children: [new TextRun({ text: sig.name, bold: true, size: 18 })] }),
                    new Paragraph({ children: [new TextRun({ text: sig.title, size: 16, color: '475569' })] }),
                  ],
                })
            ),
          }),
        ],
      })
    );

    const doc = new Document({
      sections: [
        {
          headers: {
            default: new Header({
              children: [
                new Paragraph({
                  alignment: AlignmentType.RIGHT,
                  children: [
                    new TextRun({
                      text: `${report.organizationName} | ${report.referenceNumber} | ${report.classificationLabel}`,
                      size: 16,
                      color: '64748B',
                    }),
                  ],
                }),
              ],
            }),
          },
          footers: {
            default: new Footer({
              children: [
                new Paragraph({
                  alignment: AlignmentType.RIGHT,
                  children: [
                    new TextRun({ text: 'Page ', size: 16, color: '64748B' }),
                    new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '64748B' }),
                    new TextRun({ text: ' of ', size: 16, color: '64748B' }),
                    new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: '64748B' }),
                  ],
                }),
              ],
            }),
          },
          children,
        },
      ],
    });

    const blob = await Packer.toBlob(doc);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${workspace.name.replace(/\s+/g, '_')}_Formal_Report.docx`;
    a.click();
    URL.revokeObjectURL(url);
    playSuccessChime();
  };

  return (
    <div className="mx-auto max-w-[1200px] px-6 py-8 space-y-6">
      {/* Toolbar */}
      <div className="no-print bubble-panel-orange rounded-[26px] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold tracking-wide text-[#F97316]">
            Stage 4 · Formal Institutional A4 Report Studio
          </p>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Ministry-Style A4 Report Builder
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex rounded-xl bg-white/90 p-1 border border-orange-200">
            <button
              type="button"
              onClick={() => {
                playPopSound();
                setMode('preview');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                mode === 'preview' ? 'bg-[#065F46] text-white' : 'text-slate-700'
              }`}
            >
              <Eye className="h-3.5 w-3.5" />
              <span>A4 Preview</span>
            </button>
            <button
              type="button"
              onClick={() => {
                playPopSound();
                setMode('edit');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                mode === 'edit' ? 'bg-[#F97316] text-white' : 'text-slate-700'
              }`}
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span>Edit Text &amp; Cover</span>
            </button>
          </div>

          <BubbleButton variant="secondary" size="sm" disabled={isSaving} onClick={handleSaveReport}>
            {savedNotice ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 text-[#065F46]" />
                <span>Saved</span>
              </>
            ) : (
              <>
                <Save className="h-3.5 w-3.5" />
                <span>{isSaving ? 'Saving...' : 'Save Draft'}</span>
              </>
            )}
          </BubbleButton>

          <BubbleButton variant="accent" size="sm" onClick={handleExportPdf}>
            <Download className="h-3.5 w-3.5" />
            <span>Export A4 PDF</span>
          </BubbleButton>

          <BubbleButton variant="primary" size="sm" onClick={handleExportDocx}>
            <FileText className="h-3.5 w-3.5" />
            <span>Export DOCX</span>
          </BubbleButton>
        </div>
      </div>

      {/* Edit Mode Form */}
      {mode === 'edit' && (
        <section className="glass-surface-elevated rounded-[24px] p-6 md:p-8 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Report Title</label>
              <input
                type="text"
                value={report.title}
                onChange={(e) => setReport({ ...report, title: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Subtitle</label>
              <input
                type="text"
                value={report.subtitle}
                onChange={(e) => setReport({ ...report, subtitle: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Organization Name</label>
              <input
                type="text"
                value={report.organizationName}
                onChange={(e) => setReport({ ...report, organizationName: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Date</label>
                <input
                  type="date"
                  value={report.reportDate}
                  onChange={(e) => setReport({ ...report, reportDate: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Ref. Number</label>
                <input
                  type="text"
                  value={report.referenceNumber}
                  onChange={(e) => setReport({ ...report, referenceNumber: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Classification</label>
                <input
                  type="text"
                  value={report.classificationLabel}
                  onChange={(e) => setReport({ ...report, classificationLabel: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs"
                />
              </div>
            </div>
          </div>

          {/* Organization Logo Uploader (never uses unuploaded emblems) */}
          <div className="rounded-xl border border-dashed border-slate-300 bg-white/70 p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              {report.logoDataUrl ? (
                <img
                  src={report.logoDataUrl}
                  alt="Uploaded organization logo"
                  className="h-12 w-12 object-contain rounded-lg border border-slate-200 bg-white p-1"
                />
              ) : (
                <div className="h-12 w-12 rounded-lg bg-slate-100 flex items-center justify-center text-slate-400">
                  <ImagePlus className="h-5 w-5" />
                </div>
              )}
              <div>
                <p className="text-xs font-semibold text-slate-800">
                  Organization Logo / Emblem (Optional)
                </p>
                <p className="text-[11px] text-slate-500">
                  Only your uploaded mark appears on the cover page; no generic emblem is added.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 rounded-xl bg-[#065F46] px-3 py-2 text-xs font-medium text-white cursor-pointer hover:bg-[#047857]">
                <ImagePlus className="h-3.5 w-3.5" />
                <span>Upload Logo</span>
                <input type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} />
              </label>
              {report.logoDataUrl && (
                <button
                  type="button"
                  onClick={() => setReport({ ...report, logoDataUrl: '' })}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-red-600 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Remove</span>
                </button>
              )}
            </div>
          </div>

          {/* Narrative Sections */}
          <div className="grid grid-cols-1 gap-4 text-xs">
            {(
              [
                ['executiveSummary', '1. Executive Summary'],
                ['methodologyText', '2. Data Source & Methodology'],
                ['qualityAssessmentText', '3. Data Quality Assessment'],
                ['findingsText', '7.1 Key Findings'],
                ['risksText', '7.2 Risks & Anomalies'],
                ['recommendationsText', '7.3 Recommendations'],
                ['conclusionText', '8. Conclusion'],
              ] as const
            ).map(([field, label]) => (
              <div key={field}>
                <label className="block font-semibold text-slate-700 mb-1">{label}</label>
                <textarea
                  rows={3}
                  value={report[field]}
                  onChange={(e) => setReport({ ...report, [field]: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs leading-relaxed"
                />
              </div>
            ))}
          </div>

          {/* Chart Written Interpretations */}
          {charts.length > 0 && (
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <h3 className="font-display text-sm font-bold text-slate-900">
                Chart &amp; Map Written Interpretations
              </h3>
              {charts.map((ch, idx) => (
                <div key={ch.id} className="text-xs">
                  <label className="block font-semibold text-slate-700 mb-1">
                    Figure {idx + 2}: {ch.title}
                  </label>
                  <textarea
                    rows={2}
                    value={report.chartInterpretations[ch.id] ?? ch.whyThisChart}
                    onChange={(e) =>
                      setReport({
                        ...report,
                        chartInterpretations: {
                          ...report.chartInterpretations,
                          [ch.id]: e.target.value,
                        },
                      })
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white p-2.5 text-xs"
                  />
                </div>
              ))}
            </div>
          )}

          {/* Signature Block Editors */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-200 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Prepared By (Name / Title)</label>
              <input
                type="text"
                value={report.preparedByName}
                onChange={(e) => setReport({ ...report, preparedByName: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 mb-1.5"
              />
              <input
                type="text"
                value={report.preparedByTitle}
                onChange={(e) => setReport({ ...report, preparedByTitle: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Reviewed By (Name / Title)</label>
              <input
                type="text"
                value={report.reviewedByName}
                onChange={(e) => setReport({ ...report, reviewedByName: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 mb-1.5"
              />
              <input
                type="text"
                value={report.reviewedByTitle}
                onChange={(e) => setReport({ ...report, reviewedByTitle: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Approved By (Name / Title)</label>
              <input
                type="text"
                value={report.approvedByName}
                onChange={(e) => setReport({ ...report, approvedByName: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 mb-1.5"
              />
              <input
                type="text"
                value={report.approvedByTitle}
                onChange={(e) => setReport({ ...report, approvedByTitle: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
              />
            </div>
          </div>
        </section>
      )}

      {/* A4 Institutional Document Preview */}
      <div className="space-y-8">
        {/* Page 1: Formal Cover Page */}
        <article className="print-only-page mx-auto max-w-[820px] bg-white border border-stone-200 shadow-lg rounded-sm overflow-hidden">
          <div className="h-3 bg-[#065F46]" />
          <div className="h-1 bg-[#F97316]" />

          <div className="px-12 py-16 flex flex-col justify-between min-h-[1040px]">
            <div className="text-center space-y-6">
              <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-amber-800">
                {report.classificationLabel}
              </p>

              {report.logoDataUrl && (
                <img
                  src={report.logoDataUrl}
                  alt="Organization emblem"
                  className="mx-auto h-20 w-20 object-contain"
                />
              )}

              <p className="text-xs font-semibold tracking-[0.16em] uppercase text-[#065F46]">
                {report.organizationName}
              </p>

              <div className="pt-8 space-y-4">
                <h2
                  style={{ fontFamily: 'var(--font-serif-display)' }}
                  className="text-4xl font-semibold text-stone-900 leading-tight [text-wrap:balance]"
                >
                  {report.title}
                </h2>
                <p
                  style={{ fontFamily: 'var(--font-serif-body)' }}
                  className="text-lg text-stone-600 italic max-w-xl mx-auto"
                >
                  {report.subtitle}
                </p>
              </div>
            </div>

            <div className="border-t border-stone-300 pt-8 grid grid-cols-2 gap-4 text-xs text-stone-700">
              <div>
                <span className="block text-[10px] uppercase tracking-wider text-stone-400">
                  Reference Number
                </span>
                <span className="font-mono font-semibold">{report.referenceNumber}</span>
              </div>
              <div>
                <span className="block text-[10px] uppercase tracking-wider text-stone-400">
                  Date of Issue
                </span>
                <span className="font-mono font-semibold">{report.reportDate}</span>
              </div>
              <div>
                <span className="block text-[10px] uppercase tracking-wider text-stone-400">
                  Source Dataset
                </span>
                <span className="font-medium">{workspace.originalFilename}</span>
              </div>
              <div>
                <span className="block text-[10px] uppercase tracking-wider text-stone-400">
                  Prepared By
                </span>
                <span className="font-medium">
                  {report.preparedByName} · {report.preparedByTitle}
                </span>
              </div>
            </div>
          </div>
        </article>

        {/* Page 2+: Structured A4 Body */}
        <article className="print-only-page mx-auto max-w-[820px] bg-white border border-stone-200 shadow-lg rounded-sm px-12 py-10 space-y-8">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-stone-200 pb-3 text-[10px] uppercase tracking-widest text-stone-500">
            <span>
              {report.organizationName} · {report.referenceNumber}
            </span>
            <span>{report.classificationLabel}</span>
          </div>

          {/* Table of Contents */}
          <section className="space-y-3 border-b border-stone-200 pb-6">
            <h3
              style={{ fontFamily: 'var(--font-serif-display)' }}
              className="text-xl font-semibold text-stone-900"
            >
              Table of Contents
            </h3>
            <ol className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-stone-700 font-medium">
              <li>1. Executive Summary</li>
              <li>2. Data Source &amp; Methodology</li>
              <li>3. Data Quality Assessment</li>
              <li>4. Column Dictionary</li>
              <li>5. Complete Dashboard Overview</li>
              <li>6. Analytical Visualizations</li>
              <li>7. Findings, Risks &amp; Recommendations</li>
              <li>8. Conclusion &amp; Sign-Off</li>
            </ol>
          </section>

          <section className="space-y-2">
            <h3
              style={{ fontFamily: 'var(--font-serif-display)' }}
              className="text-xl font-semibold text-[#065F46]"
            >
              1. Executive Summary
            </h3>
            <p
              style={{ fontFamily: 'var(--font-serif-body)' }}
              className="text-sm text-stone-800 leading-relaxed whitespace-pre-line"
            >
              {report.executiveSummary}
            </p>
          </section>

          <section className="space-y-2">
            <h3
              style={{ fontFamily: 'var(--font-serif-display)' }}
              className="text-xl font-semibold text-[#065F46]"
            >
              2. Data Source &amp; Methodology
            </h3>
            <p
              style={{ fontFamily: 'var(--font-serif-body)' }}
              className="text-sm text-stone-800 leading-relaxed whitespace-pre-line"
            >
              {report.methodologyText}
            </p>
          </section>

          <section className="space-y-3">
            <h3
              style={{ fontFamily: 'var(--font-serif-display)' }}
              className="text-xl font-semibold text-[#065F46]"
            >
              3. Data Quality Assessment
            </h3>
            <p
              style={{ fontFamily: 'var(--font-serif-body)' }}
              className="text-sm text-stone-800 leading-relaxed whitespace-pre-line"
            >
              {report.qualityAssessmentText}
            </p>
            {quality && (
              <div className="overflow-x-auto">
                <p className="text-[11px] italic text-stone-500 mb-1.5">
                  Table 1: Quantitative data completeness and integrity metrics.
                </p>
                <table className="w-full border border-stone-200 text-xs">
                  <thead className="bg-stone-50 border-b border-stone-200">
                    <tr>
                      <th className="px-3 py-2 text-left">Records</th>
                      <th className="px-3 py-2 text-left">Columns</th>
                      <th className="px-3 py-2 text-left">Completeness</th>
                      <th className="px-3 py-2 text-left">Duplicates</th>
                      <th className="px-3 py-2 text-left">Quality Score</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="font-mono tabular-nums">
                      <td className="px-3 py-2">{quality.totalRows.toLocaleString()}</td>
                      <td className="px-3 py-2">{quality.totalColumns}</td>
                      <td className="px-3 py-2">{quality.completenessPct.toFixed(1)}%</td>
                      <td className="px-3 py-2">{quality.duplicateRows.toLocaleString()}</td>
                      <td className="px-3 py-2">{quality.qualityScore}/100</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h3
              style={{ fontFamily: 'var(--font-serif-display)' }}
              className="text-xl font-semibold text-[#065F46]"
            >
              4. Column Dictionary
            </h3>
            <p className="text-[11px] italic text-stone-500">
              Table 2: Verified column semantic classifications, confidence levels, and purpose.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full border border-stone-200 text-xs">
                <thead className="bg-stone-50 border-b border-stone-200">
                  <tr>
                    <th className="px-3 py-2 text-left">Column</th>
                    <th className="px-3 py-2 text-left">Type</th>
                    <th className="px-3 py-2 text-right">Confidence</th>
                    <th className="px-3 py-2 text-right">Missing</th>
                    <th className="px-3 py-2 text-left">Purpose</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {profiles.map((p) => (
                    <tr key={p.columnKey}>
                      <td className="px-3 py-2 font-semibold text-stone-900">{p.finalName}</td>
                      <td className="px-3 py-2 font-mono">{p.finalType}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {p.confidence}%
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {p.missingPct}%
                      </td>
                      <td className="px-3 py-2 text-stone-700">{p.purpose}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Complete Dashboard Figure */}
          <section className="space-y-3">
            <h3
              style={{ fontFamily: 'var(--font-serif-display)' }}
              className="text-xl font-semibold text-[#065F46]"
            >
              5. Complete Dashboard Overview
            </h3>
            {dashboardOverviewPng ? (
              <figure className="space-y-2">
                <img
                  src={dashboardOverviewPng}
                  alt="High-resolution complete dashboard snapshot"
                  className="w-full rounded border border-stone-200"
                />
                <figcaption className="text-xs italic text-stone-500">
                  Figure 1: Complete interactive dashboard overview for {workspace.name}.
                </figcaption>
              </figure>
            ) : (
              <p className="text-xs text-stone-500">Preparing high-resolution dashboard image...</p>
            )}
          </section>

          {/* Individual Chart & Map Figures */}
          <section className="space-y-6">
            <h3
              style={{ fontFamily: 'var(--font-serif-display)' }}
              className="text-xl font-semibold text-[#065F46]"
            >
              6. Analytical Visualizations &amp; Interpretations
            </h3>

            {charts.map((ch, idx) => {
              const figNum = idx + 2;
              const imgUrl = captures[ch.id];
              return (
                <div key={ch.id} className="space-y-2 border-b border-stone-100 pb-5">
                  <h4 className="font-display text-sm font-bold text-stone-900">
                    6.{idx + 1} {ch.title}
                  </h4>
                  {imgUrl && (
                    <figure className="space-y-1.5">
                      <img
                        src={imgUrl}
                        alt={ch.title}
                        className="w-full max-h-[340px] object-contain rounded border border-stone-200 bg-white"
                      />
                      <figcaption className="text-[11px] italic text-stone-500">
                        Figure {figNum}: {ch.title} ({ch.chartType}).
                      </figcaption>
                    </figure>
                  )}
                  <p
                    style={{ fontFamily: 'var(--font-serif-body)' }}
                    className="text-sm text-stone-800 leading-relaxed"
                  >
                    {report.chartInterpretations[ch.id] ?? ch.whyThisChart}
                  </p>
                </div>
              );
            })}
          </section>

          <section className="space-y-4">
            <h3
              style={{ fontFamily: 'var(--font-serif-display)' }}
              className="text-xl font-semibold text-[#065F46]"
            >
              7. Key Findings, Risks &amp; Recommendations
            </h3>
            <div className="space-y-2">
              <h4 className="font-display text-sm font-bold text-stone-900">7.1 Key Findings</h4>
              <p
                style={{ fontFamily: 'var(--font-serif-body)' }}
                className="text-sm text-stone-800 leading-relaxed whitespace-pre-line"
              >
                {report.findingsText}
              </p>
            </div>
            <div className="space-y-2">
              <h4 className="font-display text-sm font-bold text-stone-900">
                7.2 Risks &amp; Anomalies
              </h4>
              <p
                style={{ fontFamily: 'var(--font-serif-body)' }}
                className="text-sm text-stone-800 leading-relaxed whitespace-pre-line"
              >
                {report.risksText}
              </p>
            </div>
            <div className="space-y-2">
              <h4 className="font-display text-sm font-bold text-stone-900">7.3 Recommendations</h4>
              <p
                style={{ fontFamily: 'var(--font-serif-body)' }}
                className="text-sm text-stone-800 leading-relaxed whitespace-pre-line"
              >
                {report.recommendationsText}
              </p>
            </div>
          </section>

          <section className="space-y-6">
            <h3
              style={{ fontFamily: 'var(--font-serif-display)' }}
              className="text-xl font-semibold text-[#065F46]"
            >
              8. Conclusion &amp; Official Sign-Off
            </h3>
            <p
              style={{ fontFamily: 'var(--font-serif-body)' }}
              className="text-sm text-stone-800 leading-relaxed whitespace-pre-line"
            >
              {report.conclusionText}
            </p>

            {/* Signature Blocks */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-8 pt-8">
              {[
                { role: 'Prepared By', name: report.preparedByName, title: report.preparedByTitle },
                { role: 'Reviewed By', name: report.reviewedByName, title: report.reviewedByTitle },
                { role: 'Approved By', name: report.approvedByName, title: report.approvedByTitle },
              ].map((sig) => (
                <div key={sig.role} className="space-y-2">
                  <p className="text-[10px] uppercase tracking-widest text-stone-400 font-semibold">
                    {sig.role}
                  </p>
                  <div className="h-10 border-b border-stone-400" />
                  <p className="text-xs font-bold text-stone-900">{sig.name}</p>
                  <p className="text-[11px] text-stone-600">{sig.title}</p>
                </div>
              ))}
            </div>
          </section>

          {/* Page Footer */}
          <div className="flex items-center justify-between border-t border-stone-200 pt-3 text-[10px] text-stone-500">
            <span>InsightForge Institutional Report · {report.reportDate}</span>
            <span>Page 2 of 2 (Auto-paginated in PDF/DOCX export)</span>
          </div>
        </article>
      </div>
    </div>
  );
}
