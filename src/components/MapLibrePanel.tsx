import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { ChartConfigSpec, ChartDataPayload } from '../types/workspace';
import { playPopSound } from '../utils/sound';

interface PointFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    id: number;
    geometry: { type: 'Point'; coordinates: [number, number] };
    properties: {
      label: string;
      value: number;
      propsJson: string;
    };
  }>;
}

interface MapLibrePanelProps {
  spec: ChartConfigSpec;
  data: ChartDataPayload | undefined;
  onRegisterCapture?: (chartId: string, fn: (() => string | null) | null) => void;
}

export function MapLibrePanel({ spec, data, onRegisterCapture }: MapLibrePanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [mode, setMode] = useState<'clusters' | 'heatmap'>('clusters');

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const map = new maplibregl.Map({
      container: el,
      style: {
        version: 8,
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            attribution: '&copy; OpenStreetMap contributors',
          },
        },
        layers: [
          {
            id: 'osm-tiles',
            type: 'raster',
            source: 'osm',
            minzoom: 0,
            maxzoom: 19,
          },
        ],
      },
      center: [30, 25],
      zoom: 2,
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    mapRef.current = map;

    onRegisterCapture?.(spec.id, () => {
      try {
        return map.getCanvas().toDataURL('image/png');
      } catch {
        return null;
      }
    });

    const ro = new ResizeObserver(() => {
      map.resize();
    });
    ro.observe(el);

    return () => {
      onRegisterCapture?.(spec.id, null);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, [spec.id]);

  useEffect(() => {
    const map = mapRef.current;
    const points = data?.mapPoints ?? [];
    if (!map || points.length === 0) return;

    const geojson: PointFeatureCollection = {
      type: 'FeatureCollection',
      features: points.map((pt, idx) => ({
        type: 'Feature',
        id: idx,
        geometry: { type: 'Point', coordinates: [pt.lon, pt.lat] },
        properties: {
          label: pt.label,
          value: pt.value,
          propsJson: JSON.stringify(pt.props),
        },
      })),
    };

    const applyLayers = () => {
      const existingSource = map.getSource('points-src') as maplibregl.GeoJSONSource | undefined;
      if (existingSource) {
        existingSource.setData(geojson);
      } else {
        map.addSource('points-src', {
          type: 'geojson',
          data: geojson,
          cluster: true,
          clusterMaxZoom: 12,
          clusterRadius: 42,
        });

        // Cluster circles
        map.addLayer({
          id: 'clusters',
          type: 'circle',
          source: 'points-src',
          filter: ['has', 'point_count'],
          paint: {
            'circle-color': [
              'step',
              ['get', 'point_count'],
              '#065F46',
              10,
              '#F97316',
              30,
              '#EA580C',
            ],
            'circle-radius': ['step', ['get', 'point_count'], 17, 10, 23, 30, 28],
            'circle-stroke-width': 2,
            'circle-stroke-color': '#FFFFFF',
          },
        });

        map.addLayer({
          id: 'cluster-count',
          type: 'symbol',
          source: 'points-src',
          filter: ['has', 'point_count'],
          layout: {
            'text-field': '{point_count_abbreviated}',
            'text-size': 12,
          },
          paint: {
            'text-color': '#FFFFFF',
          },
        });

        // Individual points
        map.addLayer({
          id: 'unclustered-point',
          type: 'circle',
          source: 'points-src',
          filter: ['!', ['has', 'point_count']],
          paint: {
            'circle-color': '#F97316',
            'circle-radius': 7,
            'circle-stroke-width': 2,
            'circle-stroke-color': '#FFFFFF',
          },
        });

        // Heatmap source & layer (unclustered)
        map.addSource('heat-src', {
          type: 'geojson',
          data: geojson,
        });
        map.addLayer({
          id: 'points-heat',
          type: 'heatmap',
          source: 'heat-src',
          layout: { visibility: 'none' },
          paint: {
            'heatmap-weight': 1,
            'heatmap-intensity': 1.2,
            'heatmap-color': [
              'interpolate',
              ['linear'],
              ['heatmap-density'],
              0,
              'rgba(255,255,255,0)',
              0.3,
              '#10B981',
              0.65,
              '#F97316',
              1,
              '#B91C1C',
            ],
            'heatmap-radius': 24,
            'heatmap-opacity': 0.8,
          },
        });

        // Click cluster to zoom
        map.on('click', 'clusters', async (e: maplibregl.MapLayerMouseEvent) => {
          const features = map.queryRenderedFeatures(e.point, { layers: ['clusters'] });
          const clusterId = features[0]?.properties?.cluster_id;
          const src = map.getSource('points-src') as maplibregl.GeoJSONSource;
          if (clusterId != null && src) {
            const zoom = await src.getClusterExpansionZoom(clusterId);
            const coords = (features[0].geometry as { coordinates: [number, number] }).coordinates;
            map.easeTo({ center: coords, zoom });
          }
        });

        // Click individual point for popup
        map.on('click', 'unclustered-point', (e: maplibregl.MapLayerMouseEvent) => {
          const feat = e.features?.[0];
          if (!feat) return;
          const coords = (feat.geometry as { coordinates: [number, number] }).coordinates;
          const propsObj = JSON.parse(String(feat.properties?.propsJson ?? '{}')) as Record<
            string,
            string
          >;

          const popupEl = document.createElement('div');
          popupEl.className = 'text-xs space-y-1 p-1 max-w-[220px]';
          for (const [k, v] of Object.entries(propsObj)) {
            const row = document.createElement('div');
            const strong = document.createElement('strong');
            strong.textContent = `${k}: `;
            const span = document.createElement('span');
            span.textContent = v;
            row.append(strong, span);
            popupEl.appendChild(row);
          }

          new maplibregl.Popup({ offset: 12 }).setLngLat(coords).setDOMContent(popupEl).addTo(map);
        });

        map.on('mouseenter', 'clusters', () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', 'clusters', () => {
          map.getCanvas().style.cursor = '';
        });
        map.on('mouseenter', 'unclustered-point', () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', 'unclustered-point', () => {
          map.getCanvas().style.cursor = '';
        });
      }

      const heatSrc = map.getSource('heat-src') as maplibregl.GeoJSONSource | undefined;
      if (heatSrc) heatSrc.setData(geojson);

      // Fit bounds around points
      const bounds = new maplibregl.LngLatBounds();
      points.forEach((p) => bounds.extend([p.lon, p.lat]));
      if (!bounds.isEmpty()) {
        map.fitBounds(bounds, { padding: 48, maxZoom: 11, duration: 500 });
      }
    };

    if (map.isStyleLoaded()) {
      applyLayers();
    } else {
      map.once('load', applyLayers);
    }
  }, [data]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    if (!map.getLayer('clusters') || !map.getLayer('points-heat')) return;

    const showHeat = mode === 'heatmap';
    map.setLayoutProperty('clusters', 'visibility', showHeat ? 'none' : 'visible');
    map.setLayoutProperty('cluster-count', 'visibility', showHeat ? 'none' : 'visible');
    map.setLayoutProperty('unclustered-point', 'visibility', showHeat ? 'none' : 'visible');
    map.setLayoutProperty('points-heat', 'visibility', showHeat ? 'visible' : 'none');
  }, [mode]);

  return (
    <div className="relative w-full rounded-2xl overflow-hidden border border-slate-200" style={{ height: spec.heightPx }}>
      <div ref={containerRef} className="w-full h-full" />

      <div className="absolute top-3 left-3 z-10 inline-flex rounded-full bg-white/95 p-1 border border-slate-200 shadow-sm">
        <button
          type="button"
          onClick={() => {
            playPopSound();
            setMode('clusters');
          }}
          className={`px-3 py-1 rounded-full text-xs font-medium cursor-pointer transition-colors ${
            mode === 'clusters' ? 'bg-[#065F46] text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          Clusters &amp; Popups
        </button>
        <button
          type="button"
          onClick={() => {
            playPopSound();
            setMode('heatmap');
          }}
          className={`px-3 py-1 rounded-full text-xs font-medium cursor-pointer transition-colors ${
            mode === 'heatmap' ? 'bg-[#F97316] text-white' : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          Heatmap
        </button>
      </div>
    </div>
  );
}
