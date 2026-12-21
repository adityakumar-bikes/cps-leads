# Bike CPS Lead Delivery Dashboard

A self-refreshing dashboard for BikeDekho CPS lead data. Hosted on **GitHub Pages**, data pipeline runs on **GitHub Actions**, source files live in **Google Drive**.

---

## Architecture

```
Google Drive folder
  └── 13 Google Sheets files
         │
         │  (GitHub Actions: refresh.yml — daily + manual)
         ▼
  scripts/refresh_data.py
         │  exports each Sheet as ZIP → per-sheet CSVs
         │  parses brand data, deduplicates, aggregates
         ▼
  data/dashboard_data.json   ← committed back to repo
  data/manifest.json         ← tracks processed files
         │
         │  (GitHub Pages serves the repo)
         ▼
  index.html                 ← fetches dashboard_data.json on load
  [Refresh button]           ← triggers the workflow via GitHub API
```

### How the page gets its numbers (lead table)

Every tab counts from **one lead-level table** that the pipeline ships inside the data (`D.fact`): one row per counted lead —
state, city, dealer, brand/BU/model, month, source, lead type and date — sorted, run-length coded and deflated (~7 MB). The page
inflates it once (`DecompressionStream`) and `fxGroup([...])` counts leads per any 1–4 of those dimensions under **all** the
top-bar filters (Brand, Source, Month, BU, Model, State, IMS), so a filter changes every table, chart and card and they always
add up to the same total. Nothing is estimated by scaling one pre-aggregate by another.

* Encoder: `FactTable` in `scripts/refresh_data.py`; `fact_check()` reconciles it with the 1-D totals and with the Ask cube on every run
  (a mismatch becomes a warning in the page header).
* Tests: `python3 scripts/test_refresh_pipeline.py`, `node scripts/test_fact_engine.js` (brute-force check of the engine on random
  filter mixes), `node scripts/test_ask_filters.js` (Ask vs Actual tab), `node scripts/test_saved_views.js` (saved views),
  `node scripts/test_fy_filter.js` (financial year + opening month), `node scripts/test_pivot.js` (Pivot tab) and
  `node scripts/test_trend.js` (Overview trend chart) — the last four are described below.

### Top-bar filters: Financial year and the opening month

* **FY** (in front of Month) filters by financial year, April to March, named for the year it ends in: FY27 = Apr 2026 to Mar 2027 (the
  Ask sheet's "FY 27"). Ticking a year puts all of its months in scope and the Month list then offers only that year's months; Month
  narrows within it. Adding another year starts again from all of its months, removing one keeps the months still on offer. Every tab
  counts from the same month list, so a year cuts every number like any other filter.
* **Opening month.** The bar opens on the current month (India time), or on the latest month with data if the new month has none yet, and
  Reset returns there. A saved view marked "opens on load" wins over it, and Reset then returns to that view. Month -> Clear shows all months.
* Code: the `<fy-logic>` block in `index.html` (plain functions) and the filter-bar code around `applyFilters()`. Test: `node scripts/test_fy_filter.js`.

### Saved views (⭐ Views, next to Apply / Reset)

Each person can save the filters on the bar (Brand, Source, Month, BU, Model, State, IMS) under a name — up to 30 views — and bring
them back with one click; a view can also be marked **opens on load**, so the dashboard starts on it. The site has no login, so views
live in **that browser's `localStorage`** (key `cps-views-v1`): each person's list is their own, nothing is sent anywhere, it does not
follow them to another browser or device, and clearing site data (or a private window) loses it. A view stores the exact values
(e.g. `Nov'2026`), so it does not roll forward to the next month by itself; values that no longer exist in the data are skipped and
the page says how many.

* Code: two marked blocks in `index.html` — `<saved-views-logic>` (pure functions: names, cleaning, add / replace / rename / delete /
  default, reading back damaged storage) and `<saved-views-ui>` (the menu; it puts a view on the bar the way Reset + the cascading
  option lists do, then redraws once).
* Test: `node scripts/test_saved_views.js` drives the logic block directly (hand-written cases plus thousands of random operations
  checked against the invariants). The menu itself was checked in a browser: for random filter mixes, a re-applied view gives the
  same bar, option lists and lead counts as setting the filters by hand.

### Pivot tab (🧮 Pivot)

Build any table from the leads: **row fields** (one or more, nested in the order shown — e.g. Brand › Model), up to **two column
fields**, and leads as the value or a % view (of grand total, column, row, or parent row). Fields: Brand, BU, Model, Source, Lead
type, FY, Month, Date, State, City, Dealer, City tier (OEM). Rows sort by leads (time fields in time order) or A–Z; optional subtotals
per group; a row filter keeps rows whose labels contain every typed word. The counts come from the same lead table and the same
top-bar filters as every tab, so a pivot always matches the tab that shows the same cut.

* **Select and export.** Select cells as in Excel — drag across cells, click a row or column heading (or the corner for all), ⌘/Ctrl
  adds another area, Shift stretches the last one (also across pages); Esc clears, ⌘/Ctrl+A selects all, ⌘/Ctrl+C copies. The status
  line shows the cells, rows × columns and the sum. **Export selection** writes an .xlsx with only the selected cells (the rows and
  columns they touch, blanks elsewhere); **Export whole pivot** writes everything; **Copy selection** puts the cells on the clipboard
  for pasting into Excel or Sheets. The workbook has a *Pivot*/*Selection* sheet (frozen headings, labels repeated on every row so it
  can be sorted and filtered, subtotal and Grand Total rows bold, leads in Indian digit grouping, dates as real Excel dates) and an
  *About* sheet (filters, fields, when it was exported).
* The layout (fields, % view, sort, subtotals, rows per page) is remembered in that browser (`localStorage` key `cps-pivot-v1`).
* Limits, with a message instead of a frozen page: 5 row fields, 2 column fields, 1,000 columns, 1,000,000 rows (Excel's sheet limit).
* Code: `<pivot-logic>` in `index.html` (`fxPivot()` counts any number of dimensions — a grid when small, a map of the combinations
  that occur when large — plus the table, % views, selection maths and the .xlsx writer) and `<pivot-ui>` (the tab).
* Test: `node scripts/test_pivot.js` checks every cell, total, subtotal, row order, row filter, % view, selection and exported
  table against a brute-force count of the raw leads for random fields and filter mixes, and opens the .xlsx files with openpyxl.

### Overview trend chart (Lead Trend)
* Shows the whole timeline whatever the Month / FY filter says: by **financial-year quarter** (Q1 = Apr–Jun … Q4 = Jan–Mar)
  by default, or **by month** (the Quarterly / Monthly switch; the choice is kept in the browser under `cps-trend-view`).
  Every other top-bar filter (brand, source, BU, model, state, IMS) changes the numbers; the months picked in the Month /
  FY filter are highlighted. Clicking a quarter opens the monthly view with that quarter's months shaded.
* Each quarter shows its leads and the change on the quarter before. A quarter the data does not fully cover (the running one,
  up to the last day the data has) is striped, says "so far" and gets no change figure; in the monthly view the partial month's
  line is dashed.
* Code: `<trend-logic>` (quarters, points, partial periods, changes — plain functions) and `<trend-ui>` (the chart) in index.html.
  Test: `node scripts/test_trend.js` checks them against a brute-force reference on thousands of random timelines.

### Ask vs Actual: several months at once
* The month button on the Ask vs Actual tab opens a picker: tick any months (or use All months / an FY / Last 3 / Latest) and
  Apply. With several months the Ask and the Actual are the sums of the months, the days add up (a period ending in the
  running month is partial — paced, and projected on that month's last 4 days), and each brand's model table ends in a
  **Monthly Trend** (leads per month and the % of that month's Ask) instead of the daily one. A brand whose Ask is missing for
  some of the picked months is flagged (its ACH% would read high). Word / Excel exports carry the period in title and file name.
* The tab opens on the top-bar Month filter: every filtered month that has an Ask (so an FY filter opens on that year to
  date), or the latest month with lead data. The user's own pick is kept until that filter changes.
* State / BU / Model filters apply to a period only when the daily cut (D.ask_cube) covers every month in it; otherwise the
  tab says so and shows the figures unfiltered, as it does for a single month.
* Code: the period key is the months joined by '|' (`_askMonthsOf`, `_askAskOf`, `_askActualsMulti`, `_askModelMonthlyTable`,
  `_askMonthPicker`). `node scripts/test_ask_filters.js` checks every multi-month figure against the sum of the months by
  brute force, under each filter.

---

## One-time Setup (15 minutes)

### Step 1 — Create a Google Service Account

1. Go to [console.cloud.google.com](https://console.cloud.google.com) → create a new project (e.g. `cps-dashboard`)
2. Enable the **Google Drive API**: APIs & Services → Library → search "Drive API" → Enable
3. Create a Service Account: APIs & Services → Credentials → Create Credentials → Service Account
   - Name: `cps-dashboard-reader`
   - Role: none needed (we'll share the folder directly)
4. On the Service Account page → Keys tab → Add Key → JSON → download the file
5. **Share the Drive folder** with the service account email (looks like `cps-dashboard-reader@your-project.iam.gserviceaccount.com`) — Viewer access is enough

### Step 2 — Create the GitHub repo

```bash
cd cps-lead-dashboard
git init
git add .
git commit -m "init: CPS lead dashboard"
# Create a new repo on GitHub, then:
git remote add origin https://github.com/YOUR_USERNAME/cps-lead-dashboard.git
git push -u origin main
```

### Step 3 — Add the Google credentials as a GitHub Secret

1. GitHub repo → Settings → Secrets and variables → Actions → New repository secret
2. Name: `GOOGLE_SERVICE_ACCOUNT_JSON`
3. Value: paste the **entire contents** of the JSON key file downloaded in Step 1

### Step 4 — Enable GitHub Pages

1. GitHub repo → Settings → Pages
2. Source: **Deploy from a branch** → branch: `main` → folder: `/ (root)`
3. Save — your dashboard will be live at `https://YOUR_USERNAME.github.io/cps-lead-dashboard/`

### Step 5 — Configure the Refresh button (optional but recommended)

The in-page **Refresh Data** button can trigger the GitHub Actions workflow directly from the browser.

1. Create a **fine-grained Personal Access Token** (PAT):
   - GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens
   - Repository access: **Only select repositories** → pick `cps-lead-dashboard`
   - Permissions: **Actions** → Read and write
   - Generate token → copy it

2. Open `index.html`, find this section near the bottom of the `<script>` block:
   ```js
   const GH_OWNER    = '';    // e.g. 'myusername'
   const GH_REPO     = '';    // e.g. 'cps-lead-dashboard'
   const GH_PAT      = '';    // paste your PAT here
   ```
   Fill in your GitHub username, repo name, and PAT. Commit and push.

> **Note:** The PAT is visible in the page source. This is acceptable for an internal tool, but don't use this on a public-facing site with sensitive data.

---

## Running the pipeline manually

```bash
pip install -r requirements.txt
# Place credentials.json (service account key) in the repo root
python scripts/refresh_data.py
```

---

## How new files get picked up

The pipeline tracks file IDs and `modifiedTime` in `data/manifest.json`. On each run:
- Files already in the manifest with the **same `modifiedTime`** are skipped
- **New files** or files with a **newer `modifiedTime`** are re-exported and reprocessed
- The entire dataset is re-deduplicated after ingesting new rows

This means you can simply **add a new monthly file** to the Google Drive folder and the next pipeline run will automatically pick it up.

### Rolling files, dated copies, and the cache

The source team keeps three *rolling* files per brand (`<base>`, `<base> - Previous Month`, `<base> - Previous to Previous Month`) and
rotates their contents at each month end; the month that falls off the end is saved as a *dated* file (`<base> - Sep'26`). The rolling
files are read on every run, dated files once (again whenever their `modifiedTime` changes).

* `data/all_leads.json.gz` (kept in the GitHub Actions cache, not in git) holds **every row of every file exactly as it was read**,
  tagged with its file. Only the copy used for counting is de-duplicated (by lead id), and where a lead is in a rolling file and in a
  dated file the dated file's copy is the one kept. (Saving the de-duplicated rows instead made a dated file lose its rows whenever the
  rolling file holding the same leads was rotated — Sep'26 vanished from the dashboard on 2026-12-02.)
* A dated file that the manifest says was read but that has **no rows in the cache** is read again automatically (log line:
  "none of the … rows of '…' are in the cache").
* If a month loses more than half of its leads between two refreshes (and held at least 20,000), the dashboard header shows a warning.
* Tests: `python3 scripts/test_refresh_pipeline.py` simulates all of this, including the month rollover with a dated copy.

---

## Fixing Bajaj / KTM / Triumph data

The original dashboard had incomplete Bajaj data because the in-browser tool could only read ~99 rows per file. **This pipeline has no such limitation** — it uses the Google Drive API's ZIP export (all sheets as CSV), so Bajaj and all other brands will have **complete** data after the first pipeline run.

---

## File structure

```
cps-lead-dashboard/
├── index.html                  ← dashboard (fetches data/dashboard_data.json)
├── data/
│   ├── dashboard_data.json     ← aggregated data (auto-committed by Actions)
│   ├── all_leads.json          ← raw deduplicated lead rows
│   └── manifest.json           ← pipeline state (processed files + timestamps)
├── scripts/
│   └── refresh_data.py         ← data pipeline
├── .github/
│   └── workflows/
│       └── refresh.yml         ← GitHub Actions workflow (daily + manual)
├── requirements.txt
└── README.md
```
