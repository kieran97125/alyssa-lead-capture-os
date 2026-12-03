import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const nativeRequire = createRequire(import.meta.url);
const cache = new Map();
function load(path) {
  if (cache.has(path)) return cache.get(path).exports;
  const loaded = { exports: {} };
  cache.set(path, loaded);
  const code = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', code)(
    name => name.startsWith('@/') ? load(`src/${name.slice(2)}.ts`) : nativeRequire(name), loaded, loaded.exports);
  return loaded.exports;
}

const { MANUAL_ARRIVAL_DASHBOARD_HEADERS: headers, parseManualArrivalDashboard } = load('src/lib/marketing/manualArrivalDashboard.ts');
const brands = [
  { id: 'g', slug: 'gos-beauty', name: 'GOS Beauty' },
  { id: 'a', slug: 'alyssa', name: 'Alyssa' },
  { id: 'm', slug: 'aesthetics', name: 'Aesthetics Medical' },
  { id: 'am', slug: 'alyssa-medical', name: 'Alyssa Medical' },
];
const make = (fields = {}) => headers.map(header => ({
  品牌: 'GOS Beauty', 電話: '10000001', 預約日期: '2026-12-01', 時間: '17:15', 結果: '已到店',
  療程: '士多啤梨皇牌水漾淨肌', 療程分類: '水漾淨肌（士多啤梨）', 分店: '荔枝角', ...fields,
})[header] ?? '');
const parse = (rows, options = {}) => parseManualArrivalDashboard({ headers, rows, brands, headerRow: 8, ...options });

const sheet = [
  make(),
  make({ 電話: 10000002, 預約日期: '2026-12-06', 時間: '12:30', 結果: '待到店' }),
  make({ 電話: '+852 1000 0003', 預約日期: '2026-12-08', 時間: 13 / 24, 結果: '待到店', Account: 'Alyssa Main' }),
  make({ 電話: '10000004', 預約日期: '12/12/2026', 時間: '上午 11:00', 結果: '待到店' }),
  make({ 電話: '10000005', 預約日期: '2026-12-28', 時間: '12:00', 結果: '待到店' }),
  make({ 電話: '10000006', 預約日期: '2027-01-09', 結果: '待到店' }),
  make({ 電話: '10000006', 結果: '取消' }),
  make({ 電話: '10000006', 結果: '改期' }),
];
const visible = parse(sheet);
assert.deepEqual(visible.facts.filter(fact => fact.status === 'show').map(fact => [fact.eventDate, fact.dateSource, fact.rowNumber]),
  [['2026-12-01', 'schedule', 9]]);
assert.deepEqual(visible.facts.filter(fact => fact.status === 'pending' && fact.eventDate.startsWith('2026-12'))
  .map(fact => [fact.eventDate, fact.appointmentTime]), [
  ['2026-12-06', '12:30'], ['2026-12-08', '13:00'], ['2026-12-12', '11:00'], ['2026-12-28', '12:00'],
]);
assert.equal(visible.facts[0].accountId, 'gos-beauty');
assert.equal(visible.facts[2].accountId, 'gos-beauty', 'A stale hidden Account cannot override an unambiguous visible Brand');
assert.equal(visible.facts[0].treatmentLabel, '水漾淨肌（士多啤梨）');
assert.equal(visible.diagnostics.fallbackShowDateRows, 1);
assert.ok(visible.facts.every(fact => /^[a-f0-9]{64}$/.test(fact.key) && !('idKey' in fact) && !('visibleKey' in fact)));
assert.equal(visible.facts[2].leadKey, 'gos-beauty|phone:10000003');

const same = { Account: 'GOS Beauty', 'Appointment ID': 'appt_example' };
const evidence = parse([
  make({ ...same, 結果: '待到店', 時間: '5:15 PM' }),
  make({ ...same, 電話: '', 到店日期: '2026-12-03' }),
  make({ ...same, 到店日期: '' }),
  make({ ...same, 預約日期: '2026-12-06', 結果: '待到店' }),
  make({ ...same, 電話: '10000002', 預約日期: '2026-12-07', 結果: 'No Show' }),
  make({ ...same, 電話: '', 預約日期: '2026-12-08', 結果: '待到店' }),
  make({ ...same, 電話: '10000007', 預約日期: '', 到店日期: '2026-12-02T17:15:00Z' }),
]);
assert.deepEqual(evidence.facts.map(fact => [fact.status, fact.eventDate, fact.leadKey ?? null]), [
  ['show', '2026-12-03', 'gos-beauty|phone:10000001'],
  ['pending', '2026-12-06', 'gos-beauty|phone:10000001'],
  ['no_show', '2026-12-07', 'gos-beauty|phone:10000002'],
  ['pending', '2026-12-08', null],
  ['show', '2026-12-03', 'gos-beauty|phone:10000007'],
]);
assert.equal(evidence.diagnostics.duplicateRows, 2);
assert.equal(evidence.facts[0].dateSource, 'arrival');
assert.equal(evidence.facts[4].appointmentDate, null);

const conflicts = parse([
  make(),
  make({ 結果: 'No Show' }),
  make({ ...same, 電話: '10000002' }),
  make({ ...same, 電話: '10000003' }),
  make({ ...same, 電話: '' }),
  make({ 電話: '10000004', 到店日期: '2026-02-30' }),
  make({ 電話: '10000005', 時間: '25:00' }),
  make({ 電話: 'fixture-10000005' }),
  make({ 品牌: 'Alyssa', Account: 'GOS Beauty' }),
  make({ 品牌: 'Unknown' }),
]);
assert.deepEqual(conflicts.facts.map(fact => fact.leadKey), ['gos-beauty|phone:10000002', 'gos-beauty|phone:10000003']);
assert.deepEqual(conflicts.diagnostics, {
  unresolvedAccountRows: 1, unknownBrandRows: 1, invalidDateRows: 1, invalidTimeRows: 1,
  missingIdentityRows: 1, duplicateRows: 0, conflictingRows: 3, fallbackShowDateRows: 2,
});

const source = { key: 'alyssa-main|phone:10000001', rows: [{ appointmentDate: '2026-12-01', appointmentTime: '17:15' }] };
const alyssa = parse([
  make({ 品牌: 'Alyssa' }),
  make({ 品牌: 'Alyssa', 電話: '10000002' }),
  make({ 品牌: 'Alyssa', 電話: '10000003', Account: 'Alyssa Aesthetics' }),
], { leadGroups: [source] });
assert.deepEqual(alyssa.facts.map(fact => fact.accountId), ['alyssa-main', 'alyssa-aesthetics']);
assert.equal(alyssa.diagnostics.unresolvedAccountRows, 1);

const reorder = parse(sheet.map(row => row.slice().reverse()), { headers: headers.slice().reverse() });
assert.deepEqual(reorder, visible);
assert.throws(() => parse(sheet, { headers: [...headers, '結果'] }), /重複/);
assert.throws(() => parse(sheet, { headers: headers.filter(header => header !== '結果') }), /必要/);

const { buildLeadDashboardModel, buildLeadDashboardTrend, projectDashboardAttendance } = load('src/lib/marketing/leadDashboardMath.ts');
const { buildLeadSheetGroups } = load('src/lib/marketing/googleSheetsMetricParser.ts');
const { groups: sourceGroups } = buildLeadSheetGroups({
  brands, sourceBrandId: null,
  headers: ['最後更新日期', 'Created At', '跟進狀態', '品牌', 'Account', '電話', '預約日期', '確認到店日期', '療程項目'],
  rows: [
    ['2026-11-25', '2026-11-24', '已到店', 'GOS Beauty', 'GOS Beauty', '10000011', '2026-11-25', '2026-11-25', 'Treatment'],
    ['2026-12-02', '2026-12-01', '已預約', 'GOS Beauty', 'GOS Beauty', '10000012', '2026-12-13', '', 'Treatment'],
    ['2026-12-03', '2026-12-01', '已到店', 'GOS Beauty', 'GOS Beauty', '10000013', '2026-12-03', '2026-12-03', 'Treatment'],
  ],
});
const chartFacts = parse([...sheet, make({ 電話: '10000014', 預約日期: '2026-11-25' })]).facts;
const groups = projectDashboardAttendance(sourceGroups, chartFacts);
const filters = { startDate: '2026-12-01', endDate: '2026-12-03', accountId: 'gos-beauty', brandId: '', treatment: '' };
const baseline = buildLeadDashboardModel({ groups: sourceGroups, brands, filters });
const dashboard = buildLeadDashboardModel({ groups, brands, filters });
assert.equal(dashboard.totals.leads, baseline.totals.leads, 'Manual rows must not create Leads');
assert.equal(dashboard.totals.bookings, baseline.totals.bookings, 'Manual rows must not create Books');
assert.equal(dashboard.totals.shows, 1, 'One visible Show replaces the stale December source outcome');
assert.equal(dashboard.totals.noShows, 0);
assert.equal(dashboard.totals.outstanding, 4, 'Pending spans December and includes later dates');
assert.deepEqual(dashboard.outstandingRows.map(row => row.appointmentDate), ['2026-12-06', '2026-12-08', '2026-12-12', '2026-12-28']);
assert.ok(dashboard.outstandingRows.every(row => row.statusLabel === '待到店'), 'Detail rows use the same visible status as the total');
const november = buildLeadDashboardModel({ groups, brands, filters: { ...filters, startDate: '2026-11-01', endDate: '2026-11-30' } });
assert.equal(november.totals.shows, 1, 'Historical Show totals stay on their prior authority');
assert.equal(buildLeadDashboardTrend({ groups, brands, filters, brandColors: {}, annotations: [] })[0]
  .points.map(point => point.shows).join(','), '1,0,0', 'The trend uses the same December attendance projection');
assert.equal(buildLeadDashboardModel({ groups, brands, filters, allowedBrandIds: ['a'] }).totals.shows, 0, 'Attendance preserves brand permissions');
console.log('PASS: December GOS manual arrival and pending parity, header layout, dates, deduplication, account attribution, and visible-row precedence');
