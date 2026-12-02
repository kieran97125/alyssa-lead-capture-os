/** Explicit staff action. Keep the original brand-tab row as the reporting source. */
function addSelectedBookedArrivals() {
  const ss = oa2Spreadsheet_(), sheet = ss.getActiveSheet();
  const title = '加入到店紀錄';
  if (!sheet || !OMNI_ACCOUNT_TABS.includes(sheet.getName())) {
    ss.toast('請先喺品牌分頁選取「已預約」嘅資料列。', title, 8);
    return;
  }
  const selection = ss.getActiveRangeList(), ranges = selection ? selection.getRanges() : [];
  const rows = new Set();
  for (const range of ranges) {
    for (let row = Math.max(2, range.getRow()); row <= range.getLastRow(); row++) {
      rows.add(row);
      if (rows.size > 50) {
        ss.toast('請每次選取最多 50 行。', title, 8);
        return;
      }
    }
  }
  if (!rows.size) {
    ss.toast('請先選取「已預約」嘅資料列。', title, 8);
    return;
  }
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(1000)) {
    ss.toast('工作表更新中，請稍後重試。', title, 8);
    return;
  }
  try {
    const result = oa4AddSelectedBookedArrivals_(ss, sheet, rows, lock);
    ss.toast('已加入 ' + result.added + ' 行，' + result.existing + ' 行已在到店紀錄，' +
      result.ignored + ' 行未標為已預約或冇資料，' + result.review + ' 行需核對身份或預約。', title, 10);
    return result;
  } catch (error) {
    ss.toast('未能確認加入結果。請核對所選行嘅預約資料同「到店紀錄」，再用同一個指令重試。', title, 12);
    return {completed: false, reason: 'ownership_review'};
  } finally {
    lock.releaseLock();
  }
}

function oa4AddSelectedBookedArrivals_(ss, sheet, selectedRows, documentLock) {
  if (!documentLock.hasLock()) throw new Error('請稍後再試加入到店紀錄。');
  const account = sheet.getName();
  const snap = oa3ManualAccountSnapshot_(sheet, account);
  const chosen = snap.records.filter(record =>
    selectedRows.has(record.row) && record.meaningful && oa2Status_(record.status) === 'booked');
  const result = {added: 0, existing: 0, ignored: selectedRows.size - chosen.length, review: 0};
  if (!chosen.length) return result;

  const appointments = oa2ReadRegistry_(ss).appointments;
  let evidence = {appointments};
  if (chosen.some(record => !record.leadId)) {
    const discovery = oa2IdentityDiscovery_(ss, account);
    if (!discovery.identityComplete) {
      result.review = chosen.length;
      return result;
    }
    evidence = oa2IdentityEvidence_(discovery, appointments);
  }
  const items = [];
  for (const record of chosen) {
    const decision = oa2ResolveMissingLeadIdentity_(record, evidence, () => 'lead_' + Utilities.getUuid());
    if (decision.action === 'review') {
      result.review++;
      continue;
    }
    record.leadId = decision.leadId;
    items.push({snap, record, decision});
  }
  if (!items.length) return result;

  const overrides = {};
  items.forEach(({record}) => { overrides[account + '|' + record.row] = record.leadId; });
  const context = oa2Context_(ss, false, undefined, overrides, oa2IdentityAnchorScope_(items, appointments));
  oa2ReplaySourceAnchors_(context, Object.assign({}, snap, {records: items.map(item => item.record)}));
  const queue = oa3ManualQueueSnapshot_(ss.getSheetByName(OA2.ARRIVAL));
  const existing = new Map(), entryIds = new Set();
  for (const entry of queue) {
    if (entry.entryId) {
      if (entryIds.has(entry.entryId)) throw new Error('到店紀錄有重複紀錄 ID，請先核對。');
      entryIds.add(entry.entryId);
    }
    if (!entry.appointmentId) continue;
    if (existing.has(entry.appointmentId)) throw new Error('到店紀錄有重複預約 ID，請先核對。');
    existing.set(entry.appointmentId, entry);
  }
  const pending = items.filter(({record}) => {
    const appointment = oa3ManualExistingAppointment_(context, record);
    const entry = appointment && existing.get(appointment.id);
    if (!entry || entry.origin !== 'managed') return true;
    if (entry.entryId !== appointment.queueId || oa2Text_(entry.raw[23]) !== appointment.leadId ||
      entry.account !== appointment.account || entry.customerKey !== appointment.customerKey) {
      throw new Error('到店紀錄同來源預約身份唔一致，請先核對。');
    }
    result.existing++;
    return !record.appointmentId || appointment.id !== record.appointmentId || !!record.pendingSnapshot;
  });
  oa2AssertIdentityClaimsFresh_(ss, items, context.appointments);
  if (!pending.length) return result;
  const receipt = oa3CommitIdentityBookings_(ss, pending, [snap], queue, context,
    {manualRequested: true, addSelectedToArrival: true});
  result.added = receipt.added;
  result.review += receipt.review;
  return result;
}
