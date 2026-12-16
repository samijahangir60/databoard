import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import type { ChartConfigSpec, ChartDataPayload } from '../types/workspace';

interface EChartPanelProps {
  spec: ChartConfigSpec;
  data: ChartDataPayload | undefined;
  onCrossFilter?: (columnKey: string, value: string) => void;
  onRegisterCapture?: (chartId: string, fn: (() => string | null) | null) => void;
}

const PALETTE = ['#065F46', '#F97316', '#047857', '#FB923C', '#0D9488', '#F59E0B', '#334155'];

export function EChartPanel({
  spec,
  data,
  onCrossFilter,
  onRegisterCapture,
}: EChartPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const crossFilterRef = useRef(onCrossFilter);
  crossFilterRef.current = onCrossFilter;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const instance = echarts.init(el, undefined, {
      renderer: 'canvas',
      devicePixelRatio: Math.min(window.devicePixelRatio || 2, 3),
    });
    chartRef.current = instance;

    onRegisterCapture?.(spec.id, () => {
      try {
        return instance.getDataURL({
          type: 'png',
          pixelRatio: 3,
          backgroundColor: '#FFFFFF',
        });
      } catch {
        return null;
      }
    });

    const ro = new ResizeObserver(() => {
      instance.resize();
    });
    ro.observe(el);

    return () => {
      onRegisterCapture?.(spec.id, null);
      ro.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, [spec.id]);

  useEffect(() => {
    const instance = chartRef.current;
    if (!instance || !data) return;

    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const baseAnim = {
      animation: !reduceMotion,
      animationDuration: 550,
      animationEasing: 'cubicOut' as const,
    };

    let option: echarts.EChartsOption = {};

    if (spec.chartType === 'line' || spec.chartType === 'area') {
      const cats = data.categories ?? [];
      const s0 = data.series?.[0];
      option = {
        ...baseAnim,
        color: PALETTE,
        tooltip: { trigger: 'axis' },
        grid: { left: 52, right: 20, top: 24, bottom: 38, containLabel: true },
        xAxis: {
          type: 'category',
          data: cats,
          axisLine: { lineStyle: { color: '#CBD5E1' } },
          axisLabel: { color: '#475569', fontSize: 11 },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: '#F1F5F9' } },
          axisLabel: { color: '#475569', fontSize: 11 },
        },
        series: [
          {
            name: s0?.name ?? 'Value',
            type: 'line',
            smooth: 0.3,
            data: s0?.data ?? [],
            lineStyle: { width: 3, color: '#065F46' },
            itemStyle: { color: '#F97316' },
            areaStyle:
              spec.chartType === 'area'
                ? {
                    color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                      { offset: 0, color: 'rgba(6, 95, 70, 0.28)' },
                      { offset: 1, color: 'rgba(249, 115, 22, 0.03)' },
                    ]),
                  }
                : undefined,
          },
        ],
      };
    } else if (spec.chartType === 'bar' || spec.chartType === 'histogram') {
      const cats = data.categories ?? [];
      const s0 = data.series?.[0];
      const isHist = spec.chartType === 'histogram';
      option = {
        ...baseAnim,
        color: isHist ? ['#F97316'] : PALETTE,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 48, right: 18, top: 20, bottom: 44, containLabel: true },
        xAxis: {
          type: 'category',
          data: cats,
          axisLabel: {
            color: '#475569',
            fontSize: 11,
            rotate: cats.length > 6 ? 24 : 0,
          },
          axisLine: { lineStyle: { color: '#CBD5E1' } },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: '#F1F5F9' } },
          axisLabel: { color: '#475569', fontSize: 11 },
        },
        series: [
          {
            name: s0?.name ?? 'Count',
            type: 'bar',
            barMaxWidth: 42,
            data: (s0?.data ?? []).map((v, idx) => ({
              value: v,
              itemStyle: {
                borderRadius: [6, 6, 0, 0],
                color: isHist ? '#F97316' : idx === 0 ? '#065F46' : '#F97316',
              },
            })),
          },
        ],
      };
    } else if (spec.chartType === 'hbar') {
      const cats = [...(data.categories ?? [])].reverse();
      const s0 = data.series?.[0];
      const vals = [...(s0?.data ?? [])].reverse();
      option = {
        ...baseAnim,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 16, right: 28, top: 16, bottom: 24, containLabel: true },
        xAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: '#F1F5F9' } },
          axisLabel: { color: '#475569', fontSize: 11 },
        },
        yAxis: {
          type: 'category',
          data: cats,
          axisLabel: { color: '#334155', fontSize: 11, width: 140, overflow: 'truncate' },
          axisLine: { lineStyle: { color: '#CBD5E1' } },
        },
        series: [
          {
            name: s0?.name ?? 'Value',
            type: 'bar',
            barMaxWidth: 26,
            data: vals,
            itemStyle: {
              borderRadius: [0, 6, 6, 0],
              color: '#065F46',
            },
          },
        ],
      };
    } else if (spec.chartType === 'donut') {
      const cats = data.categories ?? [];
      const vals = data.series?.[0]?.data ?? [];
      option = {
        ...baseAnim,
        color: PALETTE,
        tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
        legend: {
          bottom: 4,
          textStyle: { color: '#475569', fontSize: 11 },
        },
        series: [
          {
            name: spec.title,
            type: 'pie',
            radius: ['46%', '72%'],
            center: ['50%', '45%'],
            itemStyle: { borderRadius: 6, borderColor: '#FFFFFF', borderWidth: 2 },
            label: { show: false },
            data: cats.map((name, i) => ({ name, value: vals[i] ?? 0 })),
          },
        ],
      };
    } else if (spec.chartType === 'scatter') {
      const pts = data.points ?? [];
      option = {
        ...baseAnim,
        tooltip: {
          trigger: 'item',
          formatter: (p: unknown) => {
            const item = p as { data: [number, number, string?] };
            const lbl = item.data?.[2] ? `${item.data[2]}<br/>` : '';
            return `${lbl}X: ${item.data?.[0]} · Y: ${item.data?.[1]}`;
          },
        },
        grid: { left: 52, right: 20, top: 20, bottom: 36, containLabel: true },
        xAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: '#F1F5F9' } },
          axisLabel: { color: '#475569', fontSize: 11 },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: '#F1F5F9' } },
          axisLabel: { color: '#475569', fontSize: 11 },
        },
        series: [
          {
            type: 'scatter',
            symbolSize: 10,
            itemStyle: { color: 'rgba(249, 115, 22, 0.78)', borderColor: '#065F46', borderWidth: 1 },
            data: pts,
          },
        ],
      };
    } else if (spec.chartType === 'boxplot') {
      const boxes = data.boxplotData ?? [];
      option = {
        ...baseAnim,
        tooltip: { trigger: 'item' },
        grid: { left: 52, right: 20, top: 20, bottom: 40, containLabel: true },
        xAxis: {
          type: 'category',
          data: boxes.map((b) => b.name),
          axisLabel: { color: '#475569', fontSize: 11 },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: '#F1F5F9' } },
          axisLabel: { color: '#475569', fontSize: 11 },
        },
        series: [
          {
            name: 'Distribution',
            type: 'boxplot',
            itemStyle: {
              color: 'rgba(249, 115, 22, 0.25)',
              borderColor: '#065F46',
              borderWidth: 2,
            },
            data: boxes.map((b) => b.stats),
          },
        ],
      };
    } else if (spec.chartType === 'heatmap') {
      const labels = data.heatmapLabels ?? [];
      const matrix = data.heatmapMatrix ?? [];
      option = {
        ...baseAnim,
        tooltip: { position: 'top' },
        grid: { left: 95, right: 60, top: 20, bottom: 65, containLabel: true },
        xAxis: {
          type: 'category',
          data: labels,
          axisLabel: { color: '#334155', fontSize: 11, rotate: 20 },
          splitArea: { show: true },
        },
        yAxis: {
          type: 'category',
          data: labels,
          axisLabel: { color: '#334155', fontSize: 11 },
          splitArea: { show: true },
        },
        visualMap: {
          min: -1,
          max: 1,
          calculable: true,
          orient: 'vertical',
          right: 8,
          top: 'center',
          inRange: { color: ['#F97316', '#FFF7ED', '#065F46'] },
        },
        series: [
          {
            name: 'Correlation r',
            type: 'heatmap',
            data: matrix,
            label: { show: true, fontSize: 10, color: '#0F172A' },
          },
        ],
      };
    } else if (spec.chartType === 'treemap') {
      const nodes = data.treemapNodes ?? [];
      option = {
        ...baseAnim,
        color: PALETTE,
        tooltip: { formatter: '{b}: {c}' },
        series: [
          {
            type: 'treemap',
            roam: false,
            breadcrumb: { show: false },
            label: { show: true, formatter: '{b}\n{c}', fontSize: 11 },
            itemStyle: { borderColor: '#FFFFFF', borderWidth: 2, gapWidth: 2 },
            data: nodes,
          },
        ],
      };
    }

    instance.setOption(option, true);

    instance.off('click');
    instance.on('click', (params: { name?: string }) => {
      if (
        params?.name &&
        spec.xColumn &&
        ['bar', 'hbar', 'donut', 'treemap', 'boxplot'].includes(spec.chartType)
      ) {
        crossFilterRef.current?.(spec.xColumn, params.name);
      }
    });
  }, [spec.chartType, spec.title, spec.xColumn, data]);

  return (
    <div
      ref={containerRef}
      style={{ height: spec.heightPx }}
      className="w-full"
    />
  );
}
