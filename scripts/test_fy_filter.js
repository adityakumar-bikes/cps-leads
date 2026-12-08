#!/usr/bin/env node
/* Tests the dashboard's Financial Year helpers and its opening-month rule (index.html, between "// <fy-logic>" and
 * "// </fy-logic>"): which year a month belongs to (April to March, named for the year it ends in), the date range
 * written beside each year, and the month the bar opens on (the current month in India, or the latest month with data
 * when the new month has none yet). The filter itself (drop-downs, tabs) is checked in a browser.
 * Run:  node scripts/test_fy_filter.js [path/to/index.html]
 */
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.resolve(process.argv[2] || path.join(__dirname, '..', 'index.html')), 'utf8');
const a = html.indexOf('// <fy-logic>'), b = html.indexOf('// </fy-logic>');
if (a < 0 || b < 0) { console.error('fy-logic markers not found in index.html'); process.exit(2); }
const L = new Function(html.slice(a, b + '// </fy-logic>'.length) + '\nreturn {fyOfMonth, fyList, fyMonthsOf, fySpan, openingMonthFor, FY_MONTH_NAME};')();

let checks = 0, fails = 0;
const ok = (c, m) => { checks++; if (!c) { fails++; if (fails < 20) console.log('FAIL', m); } };
const J = x => JSON.stringify(x);
const eq = (x, y, m) => ok(J(x) === J(y), m + ' | got ' + J(x) + ' want ' + J(y));
const NAMES = L.FY_MONTH_NAME;
const label = (y, m0) => NAMES[m0] + "'" + y;

// ---- which year a month belongs to -------------------------------------------------------------------------------------
for (let y = 2018; y <= 2040; y++) for (let m0 = 0; m0 < 12; m0++) {
  const want = 'FY' + String((y + (m0 >= 3 ? 1 : 0)) % 100).padStart(2, '0');
  ok(L.fyOfMonth(label(y, m0)) === want, `${label(y, m0)} -> ${want}, got ${L.fyOfMonth(label(y, m0))}`);
}
eq([L.fyOfMonth("Mar'2026"), L.fyOfMonth("Apr'2026")], ['FY26', 'FY27'], 'the year turns over between March and April');
eq([L.fyOfMonth("Apr'2025"), L.fyOfMonth("Dec'2025"), L.fyOfMonth("Jan'2026")], ['FY26', 'FY26', 'FY26'], 'Apr 2025 to Mar 2026 is FY26');
eq([L.fyOfMonth("Apr'2026"), L.fyOfMonth("Dec'2026"), L.fyOfMonth("Jan'2027"), L.fyOfMonth("Mar'2027")], ['FY27', 'FY27', 'FY27', 'FY27'], 'Apr 2026 to Mar 2027 is FY27');
for (const junk of ['', null, undefined, 'FY27', "Apr'26", 'Apr 2026', "apr'2026", "Smarch'2026", "Apr'20266", 42, {}, []])
  ok(L.fyOfMonth(junk) === '', 'not a month label -> empty: ' + J(junk));

// ---- lists, ranges ------------------------------------------------------------------------------------------------------
const months = [];
{ let y = 2025, m0 = 3; for (let i = 0; i < 21; i++) { months.push(label(y, m0)); if (++m0 === 12) { m0 = 0; y++; } } }
eq([months[0], months[months.length - 1], months.length], ["Apr'2025", "Dec'2026", 21], 'the 21 months the dashboard holds today');
eq(L.fyList(months), ['FY26', 'FY27'], 'those months fall in FY26 and FY27, in that order');
eq(L.fyList([]), [], 'no months, no years');
eq(L.fyList(["Oct'2026", 'junk', "Apr'2025", "Nov'2026"]), ['FY27', 'FY26'], 'junk is ignored, order follows the months');
eq(L.fyMonthsOf(['FY26'], months).length + L.fyMonthsOf(['FY27'], months).length, 21, 'every month is in exactly one year');
eq(L.fyMonthsOf(['FY26'], months), months.slice(0, 12), 'FY26 = the first twelve months');
eq(L.fyMonthsOf(['FY27'], months), months.slice(12), 'FY27 = the rest');
eq(L.fyMonthsOf(['FY26', 'FY27'], months), months, 'both years = all months, in order');
eq(L.fyMonthsOf([], months), [], 'no year picked = nothing (the page treats that as no filter)');
eq(L.fyMonthsOf(['FY99'], months), [], 'a year with no data has no months');
eq([L.fySpan('FY26', months), L.fySpan('FY27', months)], ["Apr'25 – Mar'26", "Apr'26 – Dec'26"], 'ranges written beside the years');
eq([L.fySpan('FY27', ["Dec'2026"]), L.fySpan('FY28', months)], ["Dec'26", ''], 'a single month, and a year with no data');

// ---- the month the bar opens on ----------------------------------------------------------------------------------------
const inList = L.fyMonthsOf(['FY26', 'FY27'], months);
eq(L.openingMonthFor(Date.parse('2026-12-08T10:00:00Z'), inList), "Dec'2026", 'a normal day in the current month');
eq(L.openingMonthFor(Date.parse('2026-11-30T18:29:59.999Z'), inList), "Nov'2026", '23:59:59.999 IST on 30 Nov is still November');
eq(L.openingMonthFor(Date.parse('2026-11-30T18:30:00Z'), inList), "Dec'2026", '00:00 IST on 1 Dec is December');
eq(L.openingMonthFor(Date.parse('2026-11-30T18:30:00Z'), inList.slice(0, -1)), "Nov'2026", '1 Dec before December has any data: the latest month there is');
eq(L.openingMonthFor(Date.parse('2026-12-31T18:30:00Z'), inList), "Dec'2026", 'January has no data yet: the latest month');
eq(L.openingMonthFor(Date.parse('2027-01-01T00:00:00Z'), inList.concat(["Jan'2027"])), "Jan'2027", '1 Jan, once January has data');
eq(L.openingMonthFor(Date.parse('2026-06-15T00:00:00Z'), inList), "Jun'2026", 'a past month in the data (an old snapshot)');
eq(L.openingMonthFor(Date.now(), []), null, 'no months at all');
{ // against the platform's own timezone database
  let seed = 20261208; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const all = []; for (let y = 2025; y <= 2028; y++) for (let m0 = 0; m0 < 12; m0++) all.push(label(y, m0));
  const istMonth = ms => { const p = new Date(ms).toLocaleString('en-US', { timeZone: 'Asia/Kolkata', month: 'short', year: 'numeric' }).split(' '); return p[0] + "'" + p[1]; };
  let hitCurrent = 0, hitLatest = 0;
  for (let i = 0; i < 6000; i++) {
    const ms = Date.UTC(2025, 0, 1) + Math.floor(rnd() * (Date.UTC(2029, 0, 1) - Date.UTC(2025, 0, 1)));
    const have = all.filter(() => rnd() < .6);
    const got = L.openingMonthFor(ms, have), cur = istMonth(ms);
    const want = have.includes(cur) ? cur : (have.length ? have[have.length - 1] : null);
    if (have.includes(cur)) hitCurrent++; else hitLatest++;
    ok(got === want, `instant ${new Date(ms).toISOString()} (IST ${cur}) with ${have.length} months: got ${got} want ${want}`);
  }
  ok(hitCurrent > 2000 && hitLatest > 1000, 'the random run exercised both the current-month and the fallback case: ' + hitCurrent + ' / ' + hitLatest);
  // every IST month boundary, to the millisecond
  for (let y = 2025; y <= 2028; y++) for (let m0 = (y === 2025 ? 1 : 0); m0 < 12; m0++) {      // (from Feb 2025: Dec 2024 is not in the list)
    const startIST = Date.UTC(y, m0, 1) - 19800000;                 // 00:00 IST on the 1st
    eq([L.openingMonthFor(startIST - 1, all), L.openingMonthFor(startIST, all)], [label(m0 === 0 ? y - 1 : y, (m0 + 11) % 12), label(y, m0)], 'IST boundary ' + label(y, m0));
  }
}
console.log(`${checks} checks, ${fails} failed`);
process.exit(fails ? 1 : 0);
