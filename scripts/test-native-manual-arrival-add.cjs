const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { clone, loadRelease, sheet, valuesRow, workbook } = require('./fixtures/native-arrival/identity-priority-fixture.cjs');

const queueHeaders = ['品牌','電話','客人／預約','CS同事名','預約日期','時間','結果','到店日期','備註','檢查提示','Account','客人識別','電話末4','療程','分店','原預約日期（自動）','可追溯Book日期（自動）','Book日期來源（自動）','補充Book登記日期','穩定客戶識別（內部）','到店紀錄ID（內部）','客戶＋預約日期時間（內部）','Appointment ID','Schedule Revision','Queue State','Outcome Recorded At','Omni Lead ID','Booking Registered At','Record Origin','sortKey','來源','試做價','開單金額','總金額'];

function fixture() {
  const f = loadRelease(), headers = f.sourceHeaders();
  const commandFile = path.join(__dirname, 'apps-script/releases/20261022/manual-arrival-add.gs');
  vm.runInContext(fs.readFileSync(commandFile, 'utf8'), f.box, { filename: commandFile });
  const account = 'GOS Beauty';
  const base = {
    '最後更新日期': '2026-10-22', 'Created At': '2026-10-22', '跟進狀態': '已預約',
    'CS同事名': 'Synthetic CS', '品牌': account, '預約日期': '2026-10-24', '預約時間': 14 / 24,
    '客人姓名': 'Synthetic customer', '電話': '10000001', '療程項目': 'Synthetic treatment',
    '分店': 'Synthetic branch', 'CS Remark': 'Keep this synthetic note', 'Account': account,
  };
  const rows = [
    base,
    { ...base, '電話': '10000002', '客人姓名': 'Unselected booking' },
    { ...base, '電話': '10000003', '跟進狀態': '待跟進', '預約日期': '', '預約時間': '' },
  ].map(data => valuesRow(headers, data));
  const source = sheet(account, headers, rows);
  const queue = sheet('到店紀錄', queueHeaders, [], 7);
  const registry = sheet('_appointment_registry', f.registryHeaders());
  const history = sheet('_appointment_history', f.historyHeaders());
  const sheets = new Map(f.accountNames().map(name => [name, name === account ? source : sheet(name, headers)]));
  sheets.set('到店紀錄', queue);
  sheets.set('_appointment_registry', registry);
  sheets.set('_appointment_history', history);
  const ss = workbook(sheets), lock = { hasLock: () => true };
  f.box.oa2Spreadsheet_ = () => ss;
  f.box.oa2Enabled_ = () => true;
  f.box.omniStaffPriorityActive_ = () => false;
  f.box.oa4RetiredAppointmentIds_ = () => new Set();
  f.box.oa3RefreshDisplay_ = () => ({ displayRows: 0 });
  return {
    ...f, ss, sheets, source, queue, registry, history, lock, headers,
    select: (...numbers) => f.box.oa4AddSelectedBookedArrivals_(ss, source, new Set(numbers), lock),
    pointer: row => source.state.matrix[row - 1][headers.indexOf('Appointment ID')],
    readQueue: () => f.box.oa2ReadQueue_(ss, false),
  };
}

{
  const f = fixture();
  const sourceData = clone(f.source.state.matrix.slice(1).map(row => row.slice(0, 25)));
  const receipt = f.box.oa2PrioritizeSourceIdentities_(f.ss, f.lock, {staffEdit:true, bookingMutation:true});
  assert.equal(receipt.bookedAdded, 0);
  assert.ok(f.pointer(2));
  assert.ok(f.pointer(3));
  assert.equal(f.readQueue().length, 0);
  const explicit = f.select(2, 4);
  assert.equal(explicit.added, 1);
  assert.equal(explicit.ignored, 1);
  assert.equal(explicit.review, 0);
  assert.equal(f.readQueue().length, 1);
  assert.equal(f.readQueue()[0].appointmentId, f.pointer(2));
  assert.deepEqual(clone(f.source.state.matrix.slice(1).map(row => row.slice(0, 25))), sourceData);

  const notesColumn = queueHeaders.indexOf('備註') + 1;
  f.queue.getRange(f.readQueue()[0].row, notesColumn).setValue('Staff note retained exactly');
  const queueBeforeRetry = clone(f.queue.state.matrix);
  const repeated = f.select(2);
  assert.equal(repeated.added, 0);
  assert.equal(repeated.existing, 1);
  assert.deepEqual(clone(f.queue.state.matrix), queueBeforeRetry);
}

{
  const f = fixture();
  const result = f.select(2);
  assert.equal(result.added, 1);
  assert.ok(f.pointer(2));
  assert.equal(f.pointer(3), '', 'A manually selected row cannot register its unselected neighbour');
  const registered = f.box.oa2ReadRegistry_(f.ss).appointments[f.pointer(2)];
  assert.equal(registered.provenance, 'legacy_registration_unknown');
  assert.equal(registered.bookedAt, '', 'Adding an existing booking cannot invent its registration time');
}

{
  const f = fixture();
  const leadCol = f.headers.indexOf('Omni Lead ID') + 1;
  f.source.getRange(2, leadCol).setValue('lead_duplicate_fixture');
  const other = f.sheets.get('Alyssa Main');
  other.appendRow(valuesRow(f.headers, { '電話': '10000009', 'Omni Lead ID': 'lead_duplicate_fixture' }));
  assert.throws(() => f.select(2), /ownership changed/);
  assert.equal(f.readQueue().length, 0);
  assert.equal(f.registry.getLastRow(), 1);
}

console.log('Manual arrival transfer is explicit, selected, idempotent and ownership-scoped.');
