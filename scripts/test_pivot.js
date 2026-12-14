#!/usr/bin/env node
/* Tests the Pivot tab's logic (index.html, between "// <pivot-logic>" and "// </pivot-logic>") on the lead-table fixture
 * that scripts/test_fact_engine.js uses (60,000 random leads encoded by the pipeline's own FactTable).
 *
 * Every pivot is checked against a brute-force count of the raw leads, for random row / column fields and random mixes
 * of the top-bar filters: each cell, row total, column total, subtotal and the grand total; the row order (each level
 * by its leads or in its natural order: months and dates in time order); the row filter; the "% of" views; the
 * selection (cells, rows, columns, sum) and the table an export or a copy writes. The .xlsx files are opened with
 * Python's openpyxl and compared value by value. Run:  node scripts/test_pivot.js [path/to/index.html]   (needs python3)
 */
const fs = require('fs'), zlib = require('zlib'), path = require('path'), cp = require('child_process'), os = require('os');
const root = path.join(__dirname, '..');
const fx = JSON.parse(cp.execFileSync('python3', [path.join(__dirname, 'make_fact_fixture.py')], {maxBuffer: 1 << 28}).toString());
const html = fs.readFileSync(path.resolve(process.argv[2] || path.join(root, 'index.html')), 'utf8');
const between = (s, e) => {
  const a = html.indexOf(s), b = html.indexOf(e, a);
  if (a < 0 || b < 0) { console.error('markers not found: ' + s); process.exit(2); }
  return html.slice(a, b + e.length);
};

// The fixture's months are all FY27; rename them so the pivot spans two financial years (and the raw rows to match).
const MONTH_AS = {"Aug'2026": "Mar'2026", "Sep'2026": "Apr'2026", "Oct'2026": "Oct'2026", "Jul'2026": "Dec'2025"};
fx.fact.months = fx.fact.months.map(m => MONTH_AS[m] || m);
for (const r of fx.rows) r[4] = MONTH_AS[r[4]] || r[4];

// Some real dealers carry no city or state (key "crm · , "): give every 97th fixture dealer that shape.
const NO_LOC = new Map();
fx.fact.dealers.forEach((k, i) => { if (i % 97 === 5 && k !== 'Unknown') { const nk = k.slice(0, k.indexOf(' · ')) + ' · , '; NO_LOC.set(k, nk); fx.fact.dealers[i] = nk; } });
for (const r of fx.rows) if (NO_LOC.has(r[2])) r[2] = NO_LOC.get(r[2]);

const filt = {};
for (const k of ['fBrand', 'fMedium', 'fMonth', 'fBU', 'fModel', 'fState'])
  Object.defineProperty(globalThis, k, { get: () => filt[k] || [], configurable: true });
Object.defineProperty(globalThis, 'fIMS', { get: () => filt.fIMS || '', configurable: true });
const D = { ims_mapping: fx.ims };
const code = [between('// <fy-logic>', '// </fy-logic>'), between('// <fact-engine>', '// </fact-engine>'), between('// <pivot-logic>', '// </pivot-logic>')].join('\n');
const E = new Function('D', '_hasF', code + `
  return {fxDecode, fxSetPriorities, fxTotal, fxPivot, pvBuild, pvRaw, pvValue, pvParentRaw, pvRowLabels, pvColHead, pvStartsGroup,
    pvNorm, pvInSel, pvSpan, pvSelInfo, pvGrid, pvTSV, pvGridSheet, pvXlsxBlob, pvLabels, PV_LIMITS, PV_FIELDS, PVX,
    setFX: x => { FX = x; }};`)(D, x => Array.isArray(x) && x.length > 0);

let fails = 0, checks = 0;
const ok = (c, m) => { checks++; if (!c) { fails++; if (fails < 25) console.log('FAIL', m); } };
const J = JSON.stringify;

// Real OEM sheets also list some cities as 'ROI', so 'ROI' is both "city not in the sheet" and a listed tier: one row.
for (const [b, bus] of Object.entries(fx.oem)) for (const [bu, m] of Object.entries(bus)) Object.keys(m).slice(0, 6).forEach(c => { m[c].p = 'ROI'; });
const FX = E.fxDecode(fx.fact, new Uint8Array(zlib.inflateSync(Buffer.from(fx.fact.data, 'base64'))));
E.setFX(FX);
E.fxSetPriorities(fx.oem);
const rows = fx.rows;

// ── what each field is, worked out independently from the raw rows ──────────────────────────────────────────────────
const MON = {Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12};
const monthNo = l => { const p = /^([A-Za-z]{3})'(\d{4})$/.exec(l); return p ? +p[2] * 12 + MON[p[1]] : Infinity; };
const fyOf = l => { const p = /^([A-Za-z]{3})'(\d{4})$/.exec(l); return 'FY' + String((+p[2] + (MON[p[1]] >= 4 ? 1 : 0)) % 100).padStart(2, '0'); };
const dIx = new Map(fx.fact.dealers.map((k, i) => [k, i]));
const dealerLab = k => {
  if (k === 'Unknown') return '(No CRM ID)';
  const i = k.indexOf(' · '), crm = k.slice(0, i).trim(), loc = k.slice(i + 3).split(',').map(x => x.trim()).filter(x => x).join(', ');
  return crm + ' — ' + fx.fact.dealer_names[dIx.get(k)] + (loc ? ' (' + loc + ')' : '');
};
const priOf = r => {
  const m = (fx.oem[r[3][0]] || {})[r[3][1]]; if (!m) return 'ROI';
  const c = r[1].toLowerCase();
  for (const [k, o] of Object.entries(m)) if (k.toLowerCase() === c) return o.p || 'ROI';
  return 'ROI';
};
const LAB = {
  brand: r => r[3][0], bu: r => r[3][1], model: r => r[3][2], state: r => r[0], city: r => r[1], dealer: r => dealerLab(r[2]),
  medium: r => r[5], lt: r => r[6], month: r => r[4], fy: r => fyOf(r[4]), date: r => r[7] || '(no date)', pri: priOf };
const TIME = {fy: 1, month: 1, date: 1};
const coll = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});
function natural(dim, a, b) {           // the order a field's values are listed in
  if (a === b) return 0;
  if (dim === 'month') return (monthNo(a) - monthNo(b)) || (a < b ? -1 : 1);
  if (dim === 'date') { const na = a === '(no date)', nb = b === '(no date)'; if (na !== nb) return na ? 1 : -1; return a < b ? -1 : 1; }
  return coll.compare(a, b) || (a < b ? -1 : 1);
}
function pass(r, f) {
  if (f.fBrand && f.fBrand.length && !f.fBrand.includes(r[3][0])) return false;
  if (f.fBU && f.fBU.length && !f.fBU.includes(r[3][1])) return false;
  if (f.fModel && f.fModel.length && !f.fModel.includes(r[3][2])) return false;
  if (f.fState && f.fState.length && !f.fState.includes(r[0])) return false;
  if (f.fMedium && f.fMedium.length && !f.fMedium.includes(r[5])) return false;
  if (f.fMonth && f.fMonth.length && !f.fMonth.includes(r[4])) return false;
  if (f.fIMS) { const m = fx.ims[r[3][0]]; if (!m || m[r[0]] !== f.fIMS) return false; }
  return true;
}
const setF = f => { Object.keys(filt).forEach(k => delete filt[k]); Object.assign(filt, f); };
const SEP = '\u0001';

// The pivot the hard way: {cells: Map(rowKey -> Map(colKey -> n)), rowTot, colTot, total}
function brute(cfg, f) {
  const words = cfg.rows.length ? String(cfg.find || '').toLowerCase().split(/\s+/).filter(Boolean) : [];
  const cells = new Map(), rowTot = new Map(), colTot = new Map(), pre = new Map(); let total = 0;
  for (const r of rows) {
    if (!pass(r, f)) continue;
    const rl = cfg.rows.map(d => LAB[d](r)), cl = cfg.cols.map(d => LAB[d](r));
    if (words.length && !words.every(w => rl.some(l => l.toLowerCase().includes(w)))) continue;
    const rk = rl.join(SEP), ck = cl.join(SEP);
    if (!cells.has(rk)) cells.set(rk, new Map());
    const m = cells.get(rk); m.set(ck, (m.get(ck) || 0) + 1);
    rowTot.set(rk, (rowTot.get(rk) || 0) + 1); colTot.set(ck, (colTot.get(ck) || 0) + 1); total++;
    for (let j = 0; j < rl.length; j++) { const pk = j + '#' + rl.slice(0, j + 1).join(SEP); pre.set(pk, (pre.get(pk) || 0) + 1); }
  }
  return {cells, rowTot, colTot, total, pre};
}

// ── random pivots under random filters ──────────────────────────────────────────────────────────────────────────────
let seed = 4242; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (arr, k) => [...arr].sort(() => rnd() - .5).slice(0, k);
const uniq = fn => [...new Set(rows.map(fn))];
const FIELDS = E.PV_FIELDS.map(x => x.k);
const SMALL = ['brand', 'bu', 'medium', 'lt', 'fy', 'month', 'pri', 'model', 'state'];   // fine as column fields
function randFilters() {
  const f = {};
  if (rnd() < .35) f.fBrand = pick(uniq(r => r[3][0]), 1 + Math.floor(rnd() * 3));
  if (rnd() < .3) f.fMedium = pick(uniq(r => r[5]), 1 + Math.floor(rnd() * 3));
  if (rnd() < .4) f.fMonth = pick(uniq(r => r[4]), 1 + Math.floor(rnd() * 3));
  if (rnd() < .2) f.fBU = pick(uniq(r => r[3][1]), 1 + Math.floor(rnd() * 2));
  if (rnd() < .15) f.fState = pick(uniq(r => r[0]), 2 + Math.floor(rnd() * 5));
  if (rnd() < .1) f.fModel = pick(uniq(r => r[3][2]), 3 + Math.floor(rnd() * 8));
  if (rnd() < .1) f.fIMS = rnd() < .5 ? 'Y' : 'N';
  return f;
}
function randCfg() {
  const nr = rnd() < .08 ? 0 : 1 + Math.floor(rnd() * 3), nc = Math.floor(rnd() * 3);
  const rowsF = pick(FIELDS, nr), colsF = pick(SMALL.filter(x => !rowsF.includes(x)), nc);
  return {rows: rowsF, cols: colsF, sort: ['auto', 'value', 'label'][Math.floor(rnd() * 3)], sub: rnd() < .6,
    show: ['n', 'gt', 'col', 'row', 'parent'][Math.floor(rnd() * 5)], find: ''};
}
const SHOWS = ['n', 'gt', 'col', 'row', 'parent'];
const near = (a, b) => (a === null && b === null) || (a !== null && b !== null && Math.abs(a - b) < 1e-12);

function checkPivot(cfg, f, tag, opts) {
  setF(f);
  const M = E.pvBuild(cfg, opts), B = brute(cfg, f);
  if (M.error) { ok(false, tag + ' unexpected error ' + M.error); return null; }
  const R = cfg.rows.length, C = cfg.cols.length;
  ok(M.gt === B.total, `${tag} grand total ${M.gt} = brute ${B.total}`);
  if (!cfg.find) ok(M.gt === E.fxTotal(), `${tag} grand total = the leads every tab counts`);
  // columns: one per column-field combination with leads, in natural order
  const colKeys = [...B.colTot.keys()].sort((a, b) => {
    const x = a.split(SEP), y = b.split(SEP);
    for (let j = 0; j < C; j++) { const c = natural(cfg.cols[j], x[j], y[j]); if (c) return c; }
    return 0;
  });
  if (C) {
    ok(M.nC === colKeys.length, `${tag} ${M.nC} columns = ${colKeys.length}`);
    const got = Array.from({length: M.nC}, (_, c) => E.pvColHead(M, c).join(SEP));
    ok(J(got) === J(colKeys), `${tag} column order ${J(got.slice(0, 6))} vs ${J(colKeys.slice(0, 6))}`);
    ok(J(E.pvColHead(M, M.nC)) === J(new Array(C).fill('Total')), tag + ' last column = Total');
  } else ok(M.nC === 1 && M.VC === 1, tag + ' no column field = one value column');
  const colIx = C ? new Map(colKeys.map((k, i) => [k, i])) : new Map([['', 0]]);
  // detail rows: the same set as the brute force, each cell and total equal
  const det = [];
  for (let d = 0; d < M.nD; d++) if (M.dKind[d] === 0) det.push(d);
  if (R) {
    ok(det.length === B.cells.size, `${tag} ${det.length} rows = ${B.cells.size}`);
    let bad = 0;
    for (const d of det) {
      const key = E.pvRowLabels(M, d).join(SEP), bm = B.cells.get(key);
      if (!bm) { bad++; continue; }
      for (let c = 0; c < M.VC; c++) {
        const want = C ? (c < M.nC ? bm.get(colKeys[c]) || 0 : B.rowTot.get(key)) : B.rowTot.get(key);
        if (E.pvRaw(M, d, c) !== want) bad++;
      }
    }
    ok(bad === 0, `${tag} every row's cells and total match (${bad} wrong)`);
  } else ok(det.length === 0 && M.nD === 1, tag + ' no row field = just the Grand Total row');
  // Grand Total row = the column totals
  const g = M.nD - 1;
  ok(M.dKind[g] === 2 && E.pvRowLabels(M, g)[0] === 'Grand Total', tag + ' last row is Grand Total');
  for (let c = 0; c < M.VC; c++) {
    const want = C && c < M.nC ? B.colTot.get(colKeys[c]) : B.total;
    ok(E.pvRaw(M, g, c) === want, `${tag} Grand Total col ${c}: ${E.pvRaw(M, g, c)} vs ${want}`);
  }
  // row order: each level by its group's leads (value) or natural order, as the sort setting says
  if (R) {
    const T = (key, j) => B.pre.get(j + '#' + key.split(SEP).slice(0, j + 1).join(SEP));
    const byVal = cfg.rows.map(d => cfg.sort === 'value' || (cfg.sort === 'auto' && !TIME[d]));
    const cmp = (ka, kb) => {
      const a = ka.split(SEP), b = kb.split(SEP);
      for (let j = 0; j < R; j++) {
        if (a[j] === b[j]) continue;
        if (byVal[j]) { const va = T(ka, j), vb = T(kb, j); if (va !== vb) return vb - va; }
        return natural(cfg.rows[j], a[j], b[j]);
      }
      return 0;
    };
    let badOrder = 0;
    const keys = det.map(d => E.pvRowLabels(M, d).join(SEP));
    for (let i = 1; i < keys.length; i++) if (cmp(keys[i - 1], keys[i]) > 0) badOrder++;
    ok(badOrder === 0, `${tag} rows in order (${badOrder} pairs out of order, sort=${cfg.sort})`);
  }
  // subtotals: after the last row of each group, inner level first, = the sum of the group's rows
  if (R >= 2 && cfg.sub) {
    let bad = 0, nSub = 0;
    const labs = d => E.pvRowLabels(M, d);
    for (let d = 0; d < M.nD; d++) {
      if (M.dKind[d] !== 1) continue;
      nSub++;
      const j = M.gLevel[M.dRef[d]], L = labs(d);
      if (!L[j].endsWith(' Total') || L.slice(j + 1).some(x => x !== '')) { bad++; continue; }
      const pre = L.slice(0, j).concat([L[j].slice(0, -6)]);
      // the rows of this group are the detail rows right above it (and above its inner subtotals)
      let s = new Array(M.VC).fill(0), n = 0, e = d - 1;
      while (e >= 0 && M.dKind[e] === 1 && M.gLevel[M.dRef[e]] > j) e--;
      for (let x = e; x >= 0; x--) {
        if (M.dKind[x] === 2) break;
        if (M.dKind[x] === 1) { if (M.gLevel[M.dRef[x]] <= j) break; continue; }
        const lx = labs(x); if (lx.slice(0, j + 1).join(SEP) !== pre.join(SEP)) break;
        n++; for (let c = 0; c < M.VC; c++) s[c] += E.pvRaw(M, x, c);
      }
      if (!n || s.some((v, c) => v !== E.pvRaw(M, d, c))) bad++;
      const want = B.pre.get(j + '#' + pre.join(SEP));
      if (E.pvRaw(M, d, M.VC - 1) !== want) bad++;
    }
    const nGroups = [...B.pre.keys()].filter(k => +k.slice(0, k.indexOf('#')) < R - 1).length;
    ok(nSub === nGroups, `${tag} one subtotal per group (${nSub} vs ${nGroups})`);
    ok(bad === 0, `${tag} subtotals in place and = their rows (${bad} wrong)`);
  } else ok(!M.dKind.some(k => k === 1), tag + ' no subtotal rows unless asked (and 2+ row fields)');
  // % views on a sample of cells
  let badPct = 0;
  for (let t = 0; t < 60; t++) {
    const d = Math.floor(rnd() * M.nD), c = Math.floor(rnd() * M.VC), v = E.pvRaw(M, d, c);
    const den = {gt: M.gt, col: E.pvRaw(M, M.nD - 1, c), row: E.pvRaw(M, d, M.VC - 1), parent: E.pvParentRaw(M, d, c)};
    for (const s of SHOWS) {
      const want = !v ? null : s === 'n' ? v : (den[s] ? v / den[s] : null);
      if (!near(E.pvValue(M, d, c, s), want)) badPct++;
    }
  }
  ok(badPct === 0, `${tag} % views (${badPct} wrong)`);
  return M;
}

// parent of a row = its outer group, checked independently on a 3-level pivot
function checkParent() {
  setF({});
  const cfg = {rows: ['brand', 'bu', 'model'], cols: ['medium'], sort: 'auto', sub: true};
  const M = E.pvBuild(cfg), B = brute(cfg, {});
  let bad = 0;
  for (let d = 0; d < M.nD; d++) {
    const L = E.pvRowLabels(M, d), k = M.dKind[d];
    let pre;
    if (k === 2) continue;
    if (k === 0) pre = L.slice(0, 2);
    else { const j = M.gLevel[M.dRef[d]]; pre = L.slice(0, j); }
    const want = pre.length ? B.pre.get((pre.length - 1) + '#' + pre.join(SEP)) : B.total;
    if (E.pvParentRaw(M, d, M.VC - 1) !== want) bad++;
  }
  ok(bad === 0, `parent row of every row and subtotal (${bad} wrong)`);
}

// ── selection and export grid ───────────────────────────────────────────────────────────────────────────────────────
function checkSelection(M, cfg, tag) {
  for (let t = 0; t < 6; t++) {
    const n = 1 + Math.floor(rnd() * 4), rects = [];
    for (let i = 0; i < n; i++) {
      const r0 = Math.floor(rnd() * M.nD), r1 = Math.min(M.nD - 1, r0 + Math.floor(rnd() * 6)), c0 = Math.floor(rnd() * M.VC), c1 = Math.min(M.VC - 1, c0 + Math.floor(rnd() * 3));
      rects.push(E.pvNorm(rnd() < .5 ? {r0, c0, r1, c1} : {r0: r1, c0: c1, r1: r0, c1: c0}));
    }
    const set = new Set(), rs = new Set(), cs = new Set();
    for (const q of rects) for (let r = q.r0; r <= q.r1; r++) for (let c = q.c0; c <= q.c1; c++) { set.add(r + ',' + c); rs.add(r); cs.add(c); }
    const info = E.pvSelInfo(M, rects, cfg.show);
    ok(info.cells === set.size && info.rows === rs.size && info.cols === cs.size, `${tag} selection counts ${J(info)} vs ${set.size}/${rs.size}/${cs.size}`);
    if ((cfg.show || 'n') === 'n') { let s = 0; for (const k of set) { const [r, c] = k.split(',').map(Number); s += E.pvRaw(M, r, c); } ok(info.sum === s, `${tag} selection sum ${info.sum} vs ${s}`); }
    else ok(info.sum === null, tag + ' no sum for a % view');
    const G = E.pvGrid(M, cfg, rects), rl = [...rs].sort((a, b) => a - b), cl = [...cs].sort((a, b) => a - b);
    ok(G.body.length === rl.length && G.cols === cl.length, `${tag} export keeps only the rows and columns touched`);
    let bad = 0;
    G.body.forEach((row, i) => {
      const r = rl[i], L = E.pvRowLabels(M, r);
      for (let j = 0; j < G.labelCols; j++) { const v = row[j]; const lab = typeof v === 'number' ? new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10) : v; if (lab !== L[j]) bad++; }
      cl.forEach((c, x) => { const v = row[G.labelCols + x], want = set.has(r + ',' + c) ? E.pvValue(M, r, c, cfg.show || 'n') : null; if (!near(v, want)) bad++; });
      if (G.kinds[i] !== M.dKind[r]) bad++;
    });
    ok(bad === 0, `${tag} exported cells = the selected cells, blanks elsewhere (${bad} wrong)`);
  }
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const built = [];
for (let i = 0; i < 70; i++) {
  const cfg = randCfg(), f = i < 4 ? {} : randFilters();
  const tag = `#${i} rows=${cfg.rows.join('>') || '-'} cols=${cfg.cols.join('>') || '-'} sort=${cfg.sort} sub=${cfg.sub} f=${J(f)}`;
  const M = checkPivot(cfg, f, tag);
  if (M) { checkSelection(M, cfg, tag); if (built.length < 12) built.push({cfg, f, M}); }
}
// the Map path (big combinations) counts exactly what the grid path counts
for (const dims of [['dealer', 'date'], ['city', 'model', 'medium'], ['brand', 'month'], ['fy', 'pri', 'lt']]) {
  setF({fMedium: ['Google', 'Organic', 'Facebook']});
  const a = E.fxPivot(dims, {denseLimit: 0}), b = E.fxPivot(dims, {denseLimit: 1e12});
  const m = P => { const o = new Map(); for (let t = 0; t < P.cells; t++) o.set(Array.from(P.idx.slice(t * dims.length, (t + 1) * dims.length)).join(','), P.counts[t]); return o; };
  const ma = m(a), mb = m(b);
  ok(a.cells === b.cells && a.total === b.total && [...ma].every(([k, v]) => mb.get(k) === v), `fxPivot Map path = grid path for ${dims}`);
}
for (const cfg of [{rows: ['dealer', 'date'], cols: ['medium'], sort: 'auto', sub: true}, {rows: ['city', 'model'], cols: ['month', 'medium'], sort: 'value', sub: true}])
  checkPivot(cfg, {fMonth: ["Apr'2026", "Oct'2026"]}, 'map path ' + cfg.rows.join('>'), {denseLimit: 0});
// row filter: every word in some label of the row
checkPivot({rows: ['brand', 'model'], cols: ['month'], sort: 'auto', sub: true, find: 'alpha model1'}, {}, 'find two words');
checkPivot({rows: ['state', 'city'], cols: [], sort: 'label', sub: true, find: 'CITY1'}, {}, 'find ignores case');
checkPivot({rows: ['dealer'], cols: ['fy'], sort: 'value', sub: false, find: 'dealer 12'}, {fBrand: ['Alpha']}, 'find a dealer');
{ setF({}); const M = E.pvBuild({rows: ['brand'], cols: ['month'], find: 'no such thing'}); ok(M.nR === 0 && M.gt === 0 && M.nD === 1, 'find with no match = an empty pivot'); }
{ setF({}); const M = E.pvBuild({rows: [], cols: [], find: 'x'}); ok(M.gt === rows.length && M.nD === 1 && M.VC === 1, 'no fields = the total (find needs a row field)'); }
checkParent();
{ const L = E.pvLabels('dealer'), plain = L.filter(l => / — Dealer \d+$/.test(l));
  ok(NO_LOC.size > 3 && plain.length === NO_LOC.size, `a dealer with no city or state has no brackets (${plain.length} of ${NO_LOC.size}): ${plain[0]}`);
  ok(new Set(L).size === L.length, 'every dealer label is unique'); }
// financial year comes from the month
{ setF({}); const M = E.pvBuild({rows: ['fy', 'month'], cols: [], sort: 'auto', sub: true});
  const labs = []; for (let d = 0; d < M.nD; d++) if (M.dKind[d] === 0) labs.push(E.pvRowLabels(M, d).join(' '));
  ok(J(labs) === J(["FY26 Dec'2025", "FY26 Mar'2026", "FY27 Apr'2026", "FY27 Oct'2026"]), 'FY > Month in time order: ' + J(labs)); }
// the OEM tier: the two 'ROI' tiers (city not in the sheet / a listed ROI city) are one row
{ setF({}); const M = E.pvBuild({rows: ['pri'], cols: []}); const labs = [];
  for (let d = 0; d < M.nD; d++) if (M.dKind[d] === 0) labs.push(E.pvRowLabels(M, d)[0]);
  ok(new Set(labs).size === labs.length && labs.includes('ROI'), 'each tier label once: ' + J(labs));
  ok(E.pvLabels('pri').filter(l => l === 'ROI').length >= 2, "the fixture really has two 'ROI' tiers"); }
// limits give a message, not a frozen page
{ setF({}); const keep = E.PV_LIMITS.cols; E.PV_LIMITS.cols = 5;
  const M = E.pvBuild({rows: ['brand'], cols: ['model']}); ok(!!M.error && /columns/.test(M.error), 'too many columns -> message'); E.PV_LIMITS.cols = keep;
  const k2 = E.PV_LIMITS.rows; E.PV_LIMITS.rows = 10; const M2 = E.pvBuild({rows: ['dealer'], cols: []}); ok(!!M2.error && /rows/.test(M2.error), 'too many rows -> message'); E.PV_LIMITS.rows = k2;
  ok(!!E.pvBuild({rows: ['brand', 'brand']}).error, 'a field twice -> message');
  ok(!!E.pvBuild({rows: ['nope']}).error, 'unknown field -> message'); }
// no leads under the filters
{ setF({fBrand: ['Alpha'], fBU: ['Beta']}); const M = E.pvBuild({rows: ['brand'], cols: ['month'], sub: true});
  ok(M.nR === 0 && M.nC === 0 && M.VC === 1 && M.gt === 0 && M.nD === 1, 'no leads -> an empty pivot'); }

// ── whole-pivot grid, TSV and .xlsx ─────────────────────────────────────────────────────────────────────────────────
function checkGridWhole(M, cfg, tag) {
  const G = E.pvGrid(M, cfg, null);
  ok(G.body.length === M.nD && G.cols === M.VC, tag + ' whole export = every row and column');
  ok(G.headRows === (M.C === 2 ? 2 : 1), tag + ' heading rows');
  const fields = M.R ? cfg.rows.map(d => E.PV_FIELDS.find(x => x.k === d).n) : [''];
  ok(J(G.head[0].slice(0, G.labelCols)) === J(fields), tag + ' field names head the label columns');
  return G;
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-'));
const py = `
import json, sys, zipfile, datetime, openpyxl
out = []
for p in sys.argv[1:]:
    z = zipfile.ZipFile(p); bad = z.testzip(); meth = sorted({i.compress_type for i in z.infolist()})
    wb = openpyxl.load_workbook(p)
    sheets = []
    for ws in wb.worksheets:
        vals, fmts = [], []
        for row in ws.iter_rows():
            vals.append([c.value.strftime('%Y-%m-%d') if isinstance(c.value, datetime.datetime) else c.value for c in row])
            fmts.append([c.number_format for c in row])
        sheets.append({'name': ws.title, 'vals': vals, 'fmts': fmts, 'merged': sorted(str(m) for m in ws.merged_cells.ranges),
                       'freeze': ws.freeze_panes, 'bold': [[bool(c.font and c.font.b) for c in row] for row in ws.iter_rows(max_row=min(ws.max_row, 400))]})
    out.append({'bad': bad, 'meth': meth, 'sheets': sheets})
print(json.dumps(out))
`;
(async () => {
  const files = [], expect = [];
  for (const [i, b] of built.entries()) {
    const tag = `xlsx #${i} ${b.cfg.rows.join('>') || '-'} / ${b.cfg.cols.join('>') || '-'} show=${b.cfg.show}`;
    setF(b.f);
    const G = checkGridWhole(b.M, b.cfg, tag);
    // TSV: same cells as the grid
    const tsv = E.pvTSV(G).split('\n').map(l => l.split('\t'));
    ok(tsv.length === G.head.length + G.body.length && tsv.every(r => r.length === G.labelCols + G.cols), tag + ' TSV shape');
    let badT = 0;
    G.body.forEach((r, x) => r.forEach((v, j) => {
      const t = tsv[G.headRows + x][j];
      if (v == null) { if (t !== '') badT++; return; }
      if (j < G.labelCols) { if (typeof v === 'number' ? t !== new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10) : t !== String(v)) badT++; }
      else if (G.show === 'n' ? t !== String(v) : t !== (Math.round(v * 1000) / 10).toFixed(1) + '%') badT++;
    }));
    ok(badT === 0, `${tag} TSV cells (${badT} wrong)`);
    const about = {name: 'About', rows: [['Pivot'], ['Rows', b.cfg.rows.join(' > ')], ['Bad <&> "chars"\u0001', 'ok']], style: (r, c) => r === 0 ? E.PVX.title : c === 0 ? E.PVX.key : E.PVX.wrap, widths: [20, 60]};
    const blob = await E.pvXlsxBlob([E.pvGridSheet(G, 'Pivot'), about]);
    const p = path.join(tmp, `p${i}.xlsx`); fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer()));
    files.push(p); expect.push({G, tag, M: b.M, colsIx: Array.from({length: b.M.VC}, (_, c) => c)});
  }
  // a selection export too (blanks where not selected, two column fields with merged headings)
  setF({});
  const cfgS = {rows: ['brand', 'model'], cols: ['fy', 'medium'], sort: 'auto', sub: true, show: 'n'};
  const MS = E.pvBuild(cfgS), rectsS = [E.pvNorm({r0: 0, c0: 0, r1: 4, c1: 3}), E.pvNorm({r0: 7, c0: 6, r1: 9, c1: MS.VC - 1}), E.pvNorm({r0: MS.nD - 1, c0: 0, r1: MS.nD - 1, c1: MS.VC - 1})];
  const GS = E.pvGrid(MS, cfgS, rectsS);
  ok(GS.headRows === 2 && GS.merges.some(m => m[0] === 0 && m[2] === 1), 'two column fields: two heading rows, field names merged down');
  const pS = path.join(tmp, 'sel.xlsx'); fs.writeFileSync(pS, Buffer.from(await (await E.pvXlsxBlob([E.pvGridSheet(GS, 'Selection')])).arrayBuffer()));
  files.push(pS); expect.push({G: GS, tag: 'xlsx selection', M: MS, colsIx: E.pvSpan(rectsS, 'c0', 'c1')});
  ok(GS.merges.length > GS.labelCols + 1, 'selection export: outer column headings merged');

  const res = JSON.parse(cp.execFileSync('python3', ['-c', py, ...files], {maxBuffer: 1 << 28}).toString());
  const col = i => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  res.forEach((r, i) => {
    const {G, tag} = expect[i], sh = r.sheets[0];
    ok(r.bad === null, tag + ' zip CRCs ok');
    ok(r.meth.includes(8), tag + ' entries are compressed');
    const want = G.head.concat(G.body);
    let bad = 0, badF = 0;
    want.forEach((row, x) => row.forEach((v, j) => {
      const got = (sh.vals[x] || [])[j];
      let w = v;
      if (typeof v === 'number' && j < G.labelCols && x >= G.headRows) w = new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10);
      if (w === '' || w == null) { if (got != null && got !== '') bad++; return; }
      if (typeof w === 'number' ? Math.abs(got - w) > 1e-9 : got !== w) { bad++; if (bad < 3) console.log('  cell', col(j) + (x + 1), J(got), J(w)); }
      if (x >= G.headRows && j >= G.labelCols) { const fm = sh.fmts[x][j]; if (G.show === 'n' ? !/##\\,##/.test(fm) : fm !== '0.0%') badF++; }
    }));
    ok(bad === 0, `${tag} every value in Excel (${bad} wrong)`);
    ok(badF === 0, `${tag} number formats: Indian grouping for leads, 0.0% for shares (${badF} wrong)`);
    ok(sh.freeze === col(G.labelCols) + (G.headRows + 1), `${tag} headings and labels frozen (${sh.freeze})`);
    const merges = [];
    if (G.headRows === 2) {                      // field names and Total merged down; each run of one outer column label merged across
      for (let j = 0; j < G.labelCols; j++) merges.push(col(j) + '1:' + col(j) + '2');
      const outer = expect[i].colsIx.map(c => c >= expect[i].M.nC ? null : E.pvColHead(expect[i].M, c)[0]);
      for (let x = 0; x < outer.length;) {
        let y = x; while (outer[x] !== null && y + 1 < outer.length && outer[y + 1] === outer[x]) y++;
        const a = col(G.labelCols + x), b = col(G.labelCols + y);
        if (outer[x] === null) merges.push(a + '1:' + a + '2'); else if (y > x) merges.push(a + '1:' + b + '1');
        x = y + 1;
      }
    }
    merges.sort();
    ok(J(sh.merged) === J(merges), `${tag} merged headings ${J(sh.merged)}`);
    const gRow = G.headRows + [...G.kinds].lastIndexOf(2);
    if (gRow >= G.headRows && gRow < sh.bold.length) ok(sh.bold[gRow][0] === true, tag + ' Grand Total row is bold');
    if (r.sheets[1]) ok(r.sheets[1].name === 'About' && r.sheets[1].vals[2][0] === 'Bad <&> "chars"', tag + ' About sheet, text escaped, control characters dropped');
  });
  fs.rmSync(tmp, {recursive: true, force: true});
  console.log(`${checks} checks, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
