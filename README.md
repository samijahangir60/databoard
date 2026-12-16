# InsightForge — AI Analytics Dashboard & Institutional Report Studio

InsightForge transforms raw spreadsheets, multi-table workbooks, PDFs, Word tables, and scanned images into deterministic statistical profiles, interactive Apache ECharts + MapLibre dashboards, and formal government/ministry-grade A4 PDF and Word (DOCX) reports.

## Architecture Overview

- **Frontend (`src/`)**: React 19, TypeScript, Vite, Tailwind CSS v4, Framer Motion, Three.js (`HeroKid3D` interactive orange-and-white bubble scene), Apache ECharts, MapLibre GL, jsPDF, and `docx`.
- **Express Gateway (`server.ts`, `server/`)**: Handles file uploads (`multer`, up to 250 MB), multi-format extraction (`csv`, `xlsx`/`xls`, `docx`, `pdf`, `png`/`jpg`/`jpeg` via Tesseract.js + Gemini Vision fallback), workspace persistence in SQLite (`better-sqlite3`), deterministic smart chart selection, and parameterized SQLite cross-filtering across 500,000+ rows.
- **Python 3.11 Analytics Worker (`python/worker.py`)**: Streams committed SQLite tables in batches to compute exact counts, missingness, uniqueness, quartiles, IQR outliers, 10-bin histograms, Pearson correlations, category eta-squared associations, time trends, hierarchies, derived columns, and likely keys.
- **AI Reasoning (`server/gemini.ts`)**: Uses `@google/genai` (`gemini-4-hydrogen`) strictly for semantic naming, column plain-English descriptions, executive insights, and report narrative drafts using only PII-masked summaries and column statistics. All numerical calculations are deterministic.

## Setup & Running Locally

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Configure environment variables**:
   Copy `.env.example` to `.env` and set your `GEMINI_API_KEY`:
   ```env
   GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
   APP_URL="http://localhost:3000"
   ```
   *(If `GEMINI_API_KEY` is omitted, InsightForge runs with deterministic statistical fallbacks for insights and formal report drafts.)*

3. **Start the development server** (Express API + Vite SPA on port `3000`):
   ```bash
   npm run dev
   ```

4. **Type-check & build for production**:
   ```bash
   npm run lint
   npm run build
   npm start
   ```

## Included Sample Fixtures (`/fixtures/`)

- `regional_sales_2026.csv` — Multi-region financial & operational time-series data
- `global_infrastructure_geo.csv` — Latitude/longitude dataset for MapLibre cluster & heatmap views
- `headerless_field_logs.csv` — Headerless CSV demonstrating automated column name inference
- `ministry_health_budget.docx` — Word document table extraction fixture
- `quarterly_grants_table.pdf` — PDF table extraction fixture
- `scanned_region_table.png` — Image OCR extraction fixture
