#!/usr/bin/env node
/* Tests the Overview "Lead Trend" chart's numbers (index.html, between "// <trend-logic>" and "// </trend-logic>"):
 * financial-year quarters (Q1 = Apr–Jun … Q4 = Jan–Mar), the quarterly and monthly points, partial quarters/months,
 * the change against the point before, and which points the Month filter highlights. Checked against a brute-force
 * reference over many random timelines. The chart drawing itself is checked in a browser.
 * Run:  node scripts/test_trend.js [path/to/index.html]
 */
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.resolve(process.argv[2] || path.join(__dirname, '..', 'index.html')), 'utf8');
const blk = n => { const a = html.indexOf('// <' + n + '>'), b = html.indexOf('// </' + n + '>');
  if (a < 0 || b < 0) { console.error(n + ' markers not found'); process.exit(2); } return html.slice(a, b); };
const L = new Function(blk('fy-logic') + blk('trend-logic') + '\nreturn {trQuarterOf, trSeries, trChgText, trMonthOfDate, trDaysIn, FY_MONTH_NAME};')();

let checks = 0, fails = 0;
const ok = (c, m) => { checks++; if (!c) { fails++; if (fails < 20) console.log('FAIL', m); } };
const J = x => JSON.stringify(x);
const eq = (x, y, m) => ok(J(x) === J(y), m + ' | got ' + J(x) + ' want ' + J(y));
const N = L.FY_MONTH_NAME, label = (y, m0) => N[m0] + "'" + y;

// ---- quarters ------------------------------------------------------------------------------------------------------------
for (let y = 2020; y <= 2035; y++) for (let m0 = 0; m0 < 12; m0++) {
  const q = m0 >= 3 ? Math.floor((m0 - 3) / 3) + 1 : 4, fy = 'FY' + String((y + (m0 >= 3 ? 1 : 0)) % 100).padStart(2, '0');
  const s = m0 - (m0 % 3);
  eq(L.trQuarterOf(label(y, m0)), { key: 'Q' + q + ' ' + fy, span: N[s] + '–' + N[s + 2] + ' ' + y }, 'quarter of ' + label(y, m0));
}
eq(L.trQuarterOf("Apr'2025").key, 'Q1 FY26', 'April opens Q1'); eq(L.trQuarterOf("Mar'2026").key, 'Q4 FY26', 'March closes Q4 of the same FY');
eq(L.trQuarterOf("Jan'2027"), { key: 'Q4 FY27', span: 'Jan–Mar 2027' }, 'Jan 2027 is Q4 FY27');
for (const j of ['', null, 'FY27', "Apr'26", 'x']) eq(L.trQuarterOf(j), null, 'not a month: ' + J(j));
eq([L.trDaysIn("Feb'2024"), L.trDaysIn("Feb'2026"), L.trDaysIn("Dec'2026"), L.trDaysIn("Apr'2026")], [29, 28, 31, 30], 'days in month');
eq([L.trMonthOfDate('2026-12-19'), L.trMonthOfDate(''), L.trMonthOfDate('19/12/2026')], ["Dec'2026", '', ''], 'month of a date');
eq([L.trChgText(null), L.trChgText(0), L.trChgText(0.1234), L.trChgText(-0.04)], ['', '+0.0%', '+12.3%', '−4.0%'], 'change text');

// ---- series vs a brute-force reference ----------------------------------------------------------------------------------
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
function ref(view, months, counts, lastDate, sel) {
  const lm = lastDate ? N[+lastDate.slice(5, 7) - 1] + "'" + lastDate.slice(0, 4) : '';
  const day = lastDate ? +lastDate.slice(8) : 0;
  const dim = m => { const y = +m.slice(4), mo = N.indexOf(m.slice(0, 3)); return new Date(y, mo + 1, 0).getDate(); };
  const part = lm && months.includes(lm) && day < dim(lm) ? lm : '';
  const groups = [];
  for (const m of months) {
    const k = view === 'm' ? m : L.trQuarterOf(m).key;
    const g = groups.find(g => g.label === k) || (groups.push({ label: k, months: [] }), groups[groups.length - 1]);
    g.months.push(m);
  }
  return groups.map((g, i) => {
    const n = g.months.reduce((s, m) => s + (counts[m] || 0), 0);
    const partial = g.months.includes(part) || (view !== 'm' && g.months.length < 3);
    return { label: g.label, months: g.months, n, partial, hl: !sel.length || g.months.some(m => sel.includes(m)) };
  }).map((p, i, a) => ({ ...p, chg: i && !p.partial && !a[i - 1].partial && a[i - 1].n ? (p.n - a[i - 1].n) / a[i - 1].n : null }));
}
for (let t = 0; t < 3000; t++) {
  let y = 2023 + Math.floor(rnd() * 3), m0 = Math.floor(rnd() * 12); const months = [];
  const len = 1 + Math.floor(rnd() * 30);
  for (let i = 0; i < len; i++) { months.push(label(y, m0)); if (++m0 === 12) { m0 = 0; y++; } }
  const counts = {}; for (const m of months) if (rnd() < 0.9) counts[m] = Math.floor(rnd() * (rnd() < .1 ? 3 : 300000));
  const last = months[months.length - 1], lm0 = N.indexOf(last.slice(0, 3)), ly = +last.slice(4);
  const dd = rnd() < 0.15 ? '' : String(1 + Math.floor(rnd() * L.trDaysIn(last))).padStart(2, '0');
  const lastDate = dd ? ly + '-' + String(lm0 + 1).padStart(2, '0') + '-' + dd : '';
  const sel = rnd() < 0.4 ? [] : months.filter(() => rnd() < 0.2);
  for (const view of ['q', 'm']) {
    const got = L.trSeries(view, months, counts, lastDate, sel), want = ref(view, months, counts, lastDate, sel);
    eq(got.map(p => [p.label, p.months, p.n, p.partial, p.hl]), want.map(p => [p.label, p.months, p.n, p.partial, p.hl]), `series ${view} #${t}`);
    ok(got.every((p, i) => (p.chg == null && want[i].chg == null) || Math.abs(p.chg - want[i].chg) < 1e-12), `change ${view} #${t}`);
    ok(got.reduce((s, p) => s + p.n, 0) === months.reduce((s, m) => s + (counts[m] || 0), 0), `total kept ${view} #${t}`);
  }
}

// ---- the timeline the dashboard has today -------------------------------------------------------------------------------
const months = []; { let y = 2025, m0 = 3; for (let i = 0; i < 21; i++) { months.push(label(y, m0)); if (++m0 === 12) { m0 = 0; y++; } } }
const c = Object.fromEntries(months.map((m, i) => [m, 1000 * (i + 1)]));
const q = L.trSeries('q', months, c, '2026-12-19', ["Dec'2026"]);
eq(q.map(p => p.label), ['Q1 FY26', 'Q2 FY26', 'Q3 FY26', 'Q4 FY26', 'Q1 FY27', 'Q2 FY27', 'Q3 FY27'], 'seven quarters Apr 2025 – Dec 2026');
eq(q.map(p => p.hl), [false, false, false, false, false, false, true], 'Dec 2026 selected highlights Q3 FY27 only');
eq([q[6].partial, q[6].note, q[6].chg], [true, 'till 19 Dec', null], 'the running quarter is partial, no change shown');
eq(q[1].chg, (15000 - 6000) / 6000, 'Q2 FY26 vs Q1 FY26');
const qFull = L.trSeries('q', months, c, '2026-12-31', []);
eq([qFull[6].partial, qFull.every(p => p.hl)], [false, true], 'a quarter whose last day is in is complete; no filter highlights all');
const m = L.trSeries('m', months, c, '2026-12-19', []);
eq([m.length, m[20].partial, m[20].note, m[19].partial, m[20].chg], [21, true, 'till 19 Dec', false, null], 'monthly: Dec partial');
eq(L.trSeries('q', ["Feb'2026", "Mar'2026", "Apr'2026"], {}, '', [])[0].note, '2 of 3 months', 'a quarter the data only half covers');

console.log(`${checks - fails} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
