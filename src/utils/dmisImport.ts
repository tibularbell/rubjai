import * as XLSX from 'xlsx';
import {
  DmisRepRecord,
  DmisRepRecordInput,
  SCHEMA_LIMITS,
} from '../types/report';
import { inferMonthKeyFromPeriod } from './excelV3';

export interface ParsedDmisFileResult {
  fileName: string;
  rows: DmisRepRecordInput[];
  warnings: string[];
  detectedLayout: 'FLAT_TABLE' | 'GROUPED_PARENT_CHILD' | 'MULTI_SHEET';
  sheetNamesProcessed: string[];
}

export interface DmisAnalyzedRow {
  rowIndex: number;
  record: DmisRepRecordInput;
  status: 'new' | 'duplicate_existing' | 'duplicate_internal';
  matchedExistingId?: string;
  matchedExistingRecord?: DmisRepRecord;
  repOrTranExistsInSystem: boolean;
}

export interface DmisDuplicateAnalysis {
  rows: DmisAnalyzedRow[];
  newCount: number;
  duplicateExistingCount: number;
  duplicateInternalCount: number;
  overlappingRepNos: string[];
  overlappingTranIds: string[];
}

function toSafeNum(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.max(0, Math.min(SCHEMA_LIMITS.MAX_NUM_VALUE, Number(val.toFixed(2))));
  }
  if (typeof val === 'string') {
    const cleaned = val.replace(/[,\s฿บาท]/g, '').trim();
    if (!cleaned || cleaned === '-') return 0;
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.min(SCHEMA_LIMITS.MAX_NUM_VALUE, Number(parsed.toFixed(2))));
    }
  }
  return 0;
}

function cleanStr(val: unknown, maxLen: number): string {
  if (val === null || val === undefined) return '';
  return String(val).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function formatExcelDateCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const d = val.getDate();
    const m = val.getMonth();
    const beShort = String(val.getFullYear() + 543).slice(-2);
    const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
    return `${d} ${months[m] ?? ''} ${beShort}`;
  }
  if (typeof val === 'number' && val > 25000 && val < 80000) {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const beShort = String(parsed.y + 543).slice(-2);
      const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
      return `${parsed.d} ${months[parsed.m - 1] ?? ''} ${beShort}`;
    }
  }
  return cleanStr(val, 40);
}

export function normalizeDmisText(val: string): string {
  return (val || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function buildDmisDedupKey(
  repNo: string,
  tranId: string,
  claimItemType: string
): string {
  const rep = repNo.trim().toUpperCase();
  const tran = tranId.trim().toUpperCase();
  const item = normalizeDmisText(claimItemType);
  return `${rep}::${tran}::${item}`.slice(0, 260);
}

export function inferDmisMonthKey(
  repNo: string,
  serviceDate: string,
  sendDate: string
): string {
  // 1. Check REP No. e.g. DKTP69111500066 or 69111500066
  const repMatch = (repNo || '').match(/^[A-Z_-]*(\d{2})(0[1-9]|1[0-2])\d{2,}/i);
  if (repMatch) {
    const yy = Number(repMatch[1]);
    if (yy >= 55 && yy <= 99) {
      const adYear = 2500 + yy - 543;
      return `${adYear}-${repMatch[2]}`;
    }
    if (yy >= 20 && yy <= 49) {
      return `${2000 + yy}-${repMatch[2]}`;
    }
  }

  // 2. Check serviceDate / sendDate
  for (const d of [serviceDate, sendDate]) {
    if (d && d.trim()) {
      const inferred = inferMonthKeyFromPeriod(d);
      if (SCHEMA_LIMITS.MONTH_KEY_REGEX.test(inferred)) {
        return inferred;
      }
    }
  }

  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

type DmisColumnField =
  | 'repNo'
  | 'tranId'
  | 'fundName'
  | 'pid'
  | 'patientName'
  | 'inscl'
  | 'serviceDate'
  | 'sendDate'
  | 'claimItemType'
  | 'claimedAmount'
  | 'compensatedAmount'
  | 'uncompensatedAmount'
  | 'claimStatus'
  | 'denyCodeNote';

function matchHeaderField(rawHeader: string): DmisColumnField | null {
  const h = rawHeader.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!h) return null;

  if (
    h === 'rep no.' ||
    h === 'rep no' ||
    h === 'rep_no' ||
    h === 'repno' ||
    h === 'rep' ||
    h.includes('เลขที่ rep') ||
    h.includes('เลข rep')
  ) {
    return 'repNo';
  }
  if (
    h === 'trans id' ||
    h === 'tran id' ||
    h === 'trans_id' ||
    h === 'tran_id' ||
    h === 'tranid' ||
    h === 'transid' ||
    h.includes('transaction id') ||
    h.includes('รหัสธุรกรรม')
  ) {
    return 'tranId';
  }
  if (h.includes('กองทุน') || h === 'fund' || h === 'fund_name' || h === 'fund name') {
    return 'fundName';
  }
  if (
    h.startsWith('pid') ||
    h === 'cid' ||
    h.includes('เลขบัตร') ||
    h.includes('เลขประจำตัวประชาชน')
  ) {
    return 'pid';
  }
  if (
    h.includes('ชื่อ-สกุล') ||
    h.includes('ชื่อ - สกุล') ||
    h.includes('ชื่อผู้รับบริการ') ||
    h === 'fullname' ||
    h === 'full name' ||
    h === 'ptname' ||
    h === 'patient name'
  ) {
    return 'patientName';
  }
  if (h === 'สิทธิ' || h.includes('สิทธิ') || h === 'inscl' || h === 'main_inscl') {
    return 'inscl';
  }
  if (
    h.includes('วันรับบริการ') ||
    h.includes('วันที่รับบริการ') ||
    h === 'visit date' ||
    h === 'service date' ||
    h === 'date_serv'
  ) {
    return 'serviceDate';
  }
  if (
    h.includes('วันส่งข้อมูล') ||
    h.includes('วันที่ส่งข้อมูล') ||
    h === 'send date' ||
    h === 'date_send' ||
    h === 'submit date'
  ) {
    return 'sendDate';
  }
  if (
    h.includes('รายการประเภทที่ขอเบิก') ||
    h.includes('ประเภทที่ขอเบิก') ||
    h.includes('รายการขอเบิก') ||
    h.includes('รายการบริการ') ||
    h === 'รายการ' ||
    h === 'item' ||
    h === 'item_name' ||
    h === 'service_name'
  ) {
    return 'claimItemType';
  }
  if (
    h.includes('ไม่ชดเชย') ||
    h === 'non_paid' ||
    h === 'uncompensated' ||
    h === 'deny_amt'
  ) {
    return 'uncompensatedAmount';
  }
  if (
    h === 'เรียกเก็บ' ||
    h.includes('ยอดเรียกเก็บ') ||
    h.includes('จำนวนเงินเรียกเก็บ') ||
    h === 'claimed' ||
    h === 'claim_amt' ||
    h === 'charge'
  ) {
    return 'claimedAmount';
  }
  if (
    h === 'ชดเชย' ||
    h.includes('ยอดชดเชย') ||
    h.includes('จำนวนเงินชดเชย') ||
    h === 'paid' ||
    h === 'compensated' ||
    h === 'compensate'
  ) {
    return 'compensatedAmount';
  }
  if (h === 'สถานะ' || h.includes('สถานะ') || h === 'status') {
    return 'claimStatus';
  }
  if (
    h.includes('deny code') ||
    h.includes('หมายเหตุ') ||
    h === 'remark' ||
    h === 'note' ||
    h === 'reason'
  ) {
    return 'denyCodeNote';
  }
  return null;
}

function buildColumnMapFromRow(row: unknown[]): Partial<Record<DmisColumnField, number>> {
  const map: Partial<Record<DmisColumnField, number>> = {};
  row.forEach((cell, idx) => {
    const field = matchHeaderField(String(cell ?? ''));
    if (field && map[field] === undefined) {
      map[field] = idx;
    }
  });
  return map;
}

function countMapFields(map: Partial<Record<DmisColumnField, number>>): number {
  return Object.keys(map).length;
}

function expandWorksheetMerges(sheet: XLSX.WorkSheet, grid: unknown[][]): unknown[][] {
  const merges = sheet['!merges'];
  if (!merges || merges.length === 0) return grid;

  const cloned = grid.map((r) => [...r]);
  for (const merge of merges) {
    const val = cloned[merge.s.r]?.[merge.s.c];
    if (val === undefined || val === null || String(val).trim() === '') continue;
    for (let r = merge.s.r; r <= merge.e.r; r++) {
      if (!cloned[r]) continue;
      for (let c = merge.s.c; c <= merge.e.c; c++) {
        const cur = cloned[r][c];
        if (cur === undefined || cur === null || String(cur).trim() === '') {
          cloned[r][c] = val;
        }
      }
    }
  }
  return cloned;
}

function decodeBufferSmart(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // Check UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.slice(3));
  }

  const utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const hasReplacementChar = utf8Text.includes('\uFFFD');
  const hasThaiUnicode = /[\u0E00-\u0E7F]/.test(utf8Text);
  const hasHighBytes = bytes.some((b) => b >= 0x80);

  if ((hasReplacementChar || (!hasThaiUnicode && hasHighBytes))) {
    try {
      const tisText = new TextDecoder('windows-874').decode(bytes);
      if (/[\u0E00-\u0E7F]/.test(tisText)) {
        return tisText;
      }
    } catch {
      // Fallback to utf-8 if windows-874 unsupported
    }
  }
  return utf8Text;
}

function inferStatus(
  rawStatus: string,
  claimed: number,
  compensated: number,
  uncompensated: number
): string {
  const s = rawStatus.trim();
  if (s) return s.slice(0, 40);
  if (compensated > 0 && uncompensated <= 0) return 'ชดเชย';
  if (compensated > 0 && uncompensated > 0) return 'ชดเชยบางส่วน';
  if (claimed > 0 && compensated === 0) return 'ไม่ชดเชย';
  return 'ชดเชย';
}

function isSummaryOrEmptyRow(cells: unknown[]): boolean {
  const joined = cells.map((c) => String(c ?? '').trim()).join(' ');
  if (!joined) return true;
  if (/^(รวมทั้งหมด|รวมทั้งสิ้น|รวมสุทธิ|grand\s*total|total\b)/i.test(joined)) {
    return true;
  }
  return false;
}

export async function parseDmisRepFile(file: File): Promise<ParsedDmisFileResult> {
  const fileName = file.name || 'dmis_rep_report';
  const ext = fileName.toLowerCase().split('.').pop() || '';
  const buffer = await file.arrayBuffer();

  let workbook: XLSX.WorkBook;
  if (ext === 'csv' || ext === 'txt') {
    const csvText = decodeBufferSmart(buffer);
    workbook = XLSX.read(csvText, { type: 'string', raw: false });
  } else {
    workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  }

  const warnings: string[] = [];
  const allRows: DmisRepRecordInput[] = [];
  const sheetNamesProcessed: string[] = [];
  let sawGroupedCarryForward = false;

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const rawGrid = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      blankrows: false,
    });
    if (!rawGrid || rawGrid.length === 0) continue;

    const grid = expandWorksheetMerges(sheet, rawGrid);

    // Locate initial header row (either full flat header or parent header)
    let parentColMap: Partial<Record<DmisColumnField, number>> = {};
    let itemColMap: Partial<Record<DmisColumnField, number>> = {};
    let startRowIdx = -1;

    for (let i = 0; i < Math.min(grid.length, 40); i++) {
      const candidateMap = buildColumnMapFromRow(grid[i]);
      const hasParentKeys =
        candidateMap.repNo !== undefined ||
        candidateMap.tranId !== undefined ||
        candidateMap.pid !== undefined;
      const hasItemKeys =
        candidateMap.claimItemType !== undefined ||
        candidateMap.claimedAmount !== undefined ||
        candidateMap.compensatedAmount !== undefined;

      if (hasParentKeys && hasItemKeys && countMapFields(candidateMap) >= 5) {
        // Flat or merged multi-column table
        parentColMap = candidateMap;
        itemColMap = candidateMap;
        startRowIdx = i + 1;
        break;
      }

      if (hasParentKeys && countMapFields(candidateMap) >= 3) {
        // Possible parent header with item sub-header below it
        parentColMap = candidateMap;
        startRowIdx = i + 1;
        // Look ahead 1-3 rows for item sub-header
        for (let j = i + 1; j < Math.min(grid.length, i + 4); j++) {
          const subMap = buildColumnMapFromRow(grid[j]);
          if (
            subMap.claimItemType !== undefined &&
            (subMap.claimedAmount !== undefined || subMap.compensatedAmount !== undefined)
          ) {
            itemColMap = subMap;
            startRowIdx = j + 1;
            sawGroupedCarryForward = true;
            break;
          }
        }
        break;
      }
    }

    if (startRowIdx < 0) {
      continue;
    }

    sheetNamesProcessed.push(sheetName);

    let lastParent = {
      repNo: '',
      tranId: '',
      fundName: 'Krungthai Digital Health',
      pid: '',
      patientName: '',
      inscl: '',
      serviceDate: '',
      sendDate: '',
    };

    for (let r = startRowIdx; r < grid.length; r++) {
      const row = grid[r];
      if (!row || isSummaryOrEmptyRow(row)) continue;

      // Dynamic re-detection of repeated parent or sub-header blocks (nested portal exports)
      const possibleHeader = buildColumnMapFromRow(row);
      const headerFieldCount = countMapFields(possibleHeader);
      if (
        headerFieldCount >= 4 &&
        (possibleHeader.repNo !== undefined || possibleHeader.claimItemType !== undefined)
      ) {
        if (possibleHeader.repNo !== undefined || possibleHeader.tranId !== undefined) {
          parentColMap = possibleHeader;
        }
        if (possibleHeader.claimItemType !== undefined) {
          itemColMap = possibleHeader;
        }
        sawGroupedCarryForward = true;
        continue;
      }

      const getParentVal = (field: DmisColumnField): unknown => {
        const idx = parentColMap[field];
        return idx !== undefined ? row[idx] : undefined;
      };
      const getItemVal = (field: DmisColumnField): unknown => {
        const idx = itemColMap[field] ?? parentColMap[field];
        return idx !== undefined ? row[idx] : undefined;
      };

      const rawRepNo = cleanStr(getParentVal('repNo'), 60);
      const rawTranId = cleanStr(getParentVal('tranId'), 60);
      const rawFund = cleanStr(getParentVal('fundName'), 120);
      const rawPid = cleanStr(getParentVal('pid'), 40);
      const rawPatientName = cleanStr(getParentVal('patientName'), 150);
      const rawInscl = cleanStr(getParentVal('inscl'), 32);
      const rawServiceDate = formatExcelDateCell(getParentVal('serviceDate'));
      const rawSendDate = formatExcelDateCell(getParentVal('sendDate'));

      const hasNewParentIdentity = Boolean(rawRepNo || rawTranId || rawPid || rawPatientName);
      if (hasNewParentIdentity) {
        lastParent = {
          repNo: rawRepNo || lastParent.repNo,
          tranId: rawTranId || lastParent.tranId,
          fundName: rawFund || lastParent.fundName || 'Krungthai Digital Health',
          pid: rawPid || (rawTranId !== lastParent.tranId ? '' : lastParent.pid),
          patientName:
            rawPatientName || (rawTranId !== lastParent.tranId ? '' : lastParent.patientName),
          inscl: rawInscl || (rawTranId !== lastParent.tranId ? '' : lastParent.inscl),
          serviceDate:
            rawServiceDate || (rawTranId !== lastParent.tranId ? '' : lastParent.serviceDate),
          sendDate: rawSendDate || (rawTranId !== lastParent.tranId ? '' : lastParent.sendDate),
        };
      }

      const claimItemType = cleanStr(getItemVal('claimItemType'), 240);
      const claimedAmount = toSafeNum(getItemVal('claimedAmount'));
      const compensatedAmount = toSafeNum(getItemVal('compensatedAmount'));
      const uncompensatedAmount = toSafeNum(getItemVal('uncompensatedAmount'));
      const rawStatus = cleanStr(getItemVal('claimStatus'), 40);
      const rawDenyNote = cleanStr(getItemVal('denyCodeNote'), 300);

      // Skip parent-only banner rows that don't yet contain an item line
      const hasItemData =
        Boolean(claimItemType) ||
        claimedAmount > 0 ||
        compensatedAmount > 0 ||
        uncompensatedAmount > 0;

      if (!hasItemData) {
        continue;
      }

      if (!hasNewParentIdentity && lastParent.tranId) {
        sawGroupedCarryForward = true;
      }

      const repNo = (rawRepNo || lastParent.repNo || 'DMIS_REP').slice(0, 60);
      const tranId = (rawTranId || lastParent.tranId || `TX_${r + 1}`).slice(0, 60);
      const fundName = (rawFund || lastParent.fundName || 'Krungthai Digital Health').slice(0, 120);
      const pid = (rawPid || lastParent.pid).slice(0, 40);
      const patientName = (rawPatientName || lastParent.patientName).slice(0, 150);
      const inscl = (rawInscl || lastParent.inscl).slice(0, 32);
      const serviceDate = (rawServiceDate || lastParent.serviceDate).slice(0, 40);
      const sendDate = (rawSendDate || lastParent.sendDate).slice(0, 40);

      const finalItemType = (claimItemType || 'รายการชดเชยโรคเฉพาะ (DMIS)').slice(0, 240);
      const finalUncomp =
        uncompensatedAmount > 0 || itemColMap.uncompensatedAmount !== undefined
          ? uncompensatedAmount
          : Math.max(0, Number((claimedAmount - compensatedAmount).toFixed(2)));
      const claimStatus = inferStatus(rawStatus, claimedAmount, compensatedAmount, finalUncomp);
      const denyCodeNote = rawDenyNote || '-';
      const monthKey = inferDmisMonthKey(repNo, serviceDate, sendDate);
      const dedupKey = buildDmisDedupKey(repNo, tranId, finalItemType);

      allRows.push({
        repNo,
        tranId,
        fundName,
        pid,
        patientName,
        inscl,
        serviceDate,
        sendDate,
        monthKey,
        claimItemType: finalItemType,
        claimedAmount,
        compensatedAmount,
        uncompensatedAmount: finalUncomp,
        claimStatus,
        denyCodeNote,
        dedupKey,
        sourceFileName: fileName.slice(0, 240),
      });
    }
  }

  if (allRows.length === 0) {
    warnings.push(
      'ไม่พบคอลัมน์รายงาน REP Individual (Seamless For DMIS / Krungthai Digital Health) ในไฟล์นี้ กรุณาตรวจสอบหัวตาราง เช่น REP No., Trans ID, รายการประเภทที่ขอเบิก, เรียกเก็บ, ชดเชย'
    );
  }

  const detectedLayout =
    sheetNamesProcessed.length > 1
      ? 'MULTI_SHEET'
      : sawGroupedCarryForward
        ? 'GROUPED_PARENT_CHILD'
        : 'FLAT_TABLE';

  return {
    fileName,
    rows: allRows,
    warnings,
    detectedLayout,
    sheetNamesProcessed,
  };
}

export function analyzeDmisDuplicates(
  parsedRows: DmisRepRecordInput[],
  existingRecords: DmisRepRecord[]
): DmisDuplicateAnalysis {
  const existingByKey = new Map<string, DmisRepRecord>();
  const existingRepSet = new Set<string>();
  const existingTranSet = new Set<string>();

  for (const rec of existingRecords) {
    const key =
      rec.dedupKey || buildDmisDedupKey(rec.repNo, rec.tranId, rec.claimItemType);
    if (!existingByKey.has(key)) {
      existingByKey.set(key, rec);
    }
    if (rec.repNo) existingRepSet.add(rec.repNo.trim().toUpperCase());
    if (rec.tranId) existingTranSet.add(rec.tranId.trim().toUpperCase());
  }

  const seenInFile = new Set<string>();
  const analyzed: DmisAnalyzedRow[] = [];
  const overlappingRepSet = new Set<string>();
  const overlappingTranSet = new Set<string>();

  let newCount = 0;
  let duplicateExistingCount = 0;
  let duplicateInternalCount = 0;

  parsedRows.forEach((record, idx) => {
    const key =
      record.dedupKey ||
      buildDmisDedupKey(record.repNo, record.tranId, record.claimItemType);
    const existingMatch = existingByKey.get(key);
    const repUpper = record.repNo.trim().toUpperCase();
    const tranUpper = record.tranId.trim().toUpperCase();
    const repOrTranExistsInSystem =
      existingRepSet.has(repUpper) || existingTranSet.has(tranUpper);

    if (seenInFile.has(key)) {
      duplicateInternalCount += 1;
      analyzed.push({
        rowIndex: idx,
        record,
        status: 'duplicate_internal',
        matchedExistingId: existingMatch?.id,
        matchedExistingRecord: existingMatch,
        repOrTranExistsInSystem,
      });
      return;
    }

    seenInFile.add(key);

    if (existingMatch) {
      duplicateExistingCount += 1;
      if (record.repNo) overlappingRepSet.add(record.repNo);
      if (record.tranId) overlappingTranSet.add(record.tranId);
      analyzed.push({
        rowIndex: idx,
        record,
        status: 'duplicate_existing',
        matchedExistingId: existingMatch.id,
        matchedExistingRecord: existingMatch,
        repOrTranExistsInSystem: true,
      });
    } else {
      newCount += 1;
      analyzed.push({
        rowIndex: idx,
        record,
        status: 'new',
        repOrTranExistsInSystem,
      });
    }
  });

  return {
    rows: analyzed,
    newCount,
    duplicateExistingCount,
    duplicateInternalCount,
    overlappingRepNos: Array.from(overlappingRepSet),
    overlappingTranIds: Array.from(overlappingTranSet),
  };
}

export function getSampleDmisRecords(): DmisRepRecordInput[] {
  const fileName = 'DMIS_KTB_REP_Individual_Sample.xlsx';
  const raw: Omit<DmisRepRecordInput, 'dedupKey' | 'monthKey' | 'sourceFileName'>[] = [
    {
      repNo: 'DKTP69111500066',
      tranId: '691134799568',
      fundName: 'Krungthai Digital Health',
      pid: '3-4012-XXXXX-XX-9',
      patientName: 'ชู**** มั*****',
      inscl: 'WEL',
      serviceDate: '11 พ.ย. 69',
      sendDate: '13 พ.ย. 69',
      claimItemType: 'บริการตรวจคัดกรองไวรัสตับอักเสบ บี',
      claimedAmount: 50,
      compensatedAmount: 50,
      uncompensatedAmount: 0,
      claimStatus: 'ชดเชย',
      denyCodeNote: '-',
    },
    {
      repNo: 'DKTP69111500066',
      tranId: '691134799568',
      fundName: 'Krungthai Digital Health',
      pid: '3-4012-XXXXX-XX-9',
      patientName: 'ชู**** มั*****',
      inscl: 'WEL',
      serviceDate: '11 พ.ย. 69',
      sendDate: '13 พ.ย. 69',
      claimItemType: 'การตรวจคัดกรองโรคไวรัสตับอักเสบ ซี',
      claimedAmount: 50,
      compensatedAmount: 50,
      uncompensatedAmount: 0,
      claimStatus: 'ชดเชย',
      denyCodeNote: '-',
    },
    {
      repNo: 'DKTP69111500066',
      tranId: '691134626555',
      fundName: 'Krungthai Digital Health',
      pid: '3-4012-XXXXX-XX-9',
      patientName: 'ชู**** มั*****',
      inscl: 'WEL',
      serviceDate: '11 พ.ย. 69',
      sendDate: '13 พ.ย. 69',
      claimItemType: 'บริการตรวจคัดกรองไวรัสตับอักเสบ บี',
      claimedAmount: 50,
      compensatedAmount: 50,
      uncompensatedAmount: 0,
      claimStatus: 'ชดเชย',
      denyCodeNote: '-',
    },
    {
      repNo: 'DKTP69111500066',
      tranId: '691134626555',
      fundName: 'Krungthai Digital Health',
      pid: '3-4012-XXXXX-XX-9',
      patientName: 'ชู**** มั*****',
      inscl: 'WEL',
      serviceDate: '11 พ.ย. 69',
      sendDate: '13 พ.ย. 69',
      claimItemType: 'การตรวจคัดกรองโรคไวรัสตับอักเสบ ซี',
      claimedAmount: 50,
      compensatedAmount: 0,
      uncompensatedAmount: 50,
      claimStatus: 'ไม่ชดเชย',
      denyCodeNote: 'DUP01: ขอเบิกซ้ำในวันรับบริการเดียวกัน',
    },
    {
      repNo: 'DKTP69113000081',
      tranId: '691148920114',
      fundName: 'Krungthai Digital Health',
      pid: '1-4099-XXXXX-XX-3',
      patientName: 'สม**** ใจ*****',
      inscl: 'UCS',
      serviceDate: '22 พ.ย. 69',
      sendDate: '25 พ.ย. 69',
      claimItemType: 'บริการตรวจคัดกรองมะเร็งปากมดลูก (HPV DNA Test)',
      claimedAmount: 350,
      compensatedAmount: 350,
      uncompensatedAmount: 0,
      claimStatus: 'ชดเชย',
      denyCodeNote: '-',
    },
    {
      repNo: 'DKTP69101500042',
      tranId: '691021883401',
      fundName: 'Krungthai Digital Health',
      pid: '3-4008-XXXXX-XX-1',
      patientName: 'วิ**** สุ*****',
      inscl: 'UCS',
      serviceDate: '08 ต.ค. 69',
      sendDate: '10 ต.ค. 69',
      claimItemType: 'บริการตรวจคัดกรองไวรัสตับอักเสบ บี',
      claimedAmount: 50,
      compensatedAmount: 50,
      uncompensatedAmount: 0,
      claimStatus: 'ชดเชย',
      denyCodeNote: '-',
    },
    {
      repNo: 'DKTP69101500042',
      tranId: '691021883401',
      fundName: 'Krungthai Digital Health',
      pid: '3-4008-XXXXX-XX-1',
      patientName: 'วิ**** สุ*****',
      inscl: 'UCS',
      serviceDate: '08 ต.ค. 69',
      sendDate: '10 ต.ค. 69',
      claimItemType: 'การตรวจคัดกรองโรคไวรัสตับอักเสบ ซี',
      claimedAmount: 50,
      compensatedAmount: 50,
      uncompensatedAmount: 0,
      claimStatus: 'ชดเชย',
      denyCodeNote: '-',
    },
  ];

  return raw.map((item) => ({
    ...item,
    monthKey: inferDmisMonthKey(item.repNo, item.serviceDate, item.sendDate),
    dedupKey: buildDmisDedupKey(item.repNo, item.tranId, item.claimItemType),
    sourceFileName: fileName,
  }));
}

const EXPORT_HEADERS = [
  'REP No.',
  'Trans ID',
  'กองทุน',
  'PID (PDPA)',
  'ชื่อ-สกุล (PDPA)',
  'สิทธิ',
  'วันรับบริการ',
  'วันส่งข้อมูล',
  'รายการประเภทที่ขอเบิก',
  'เรียกเก็บ',
  'ชดเชย',
  'ไม่ชดเชย',
  'สถานะ',
  'หมายเหตุ / DENY CODE',
];

function toExportRow(r: DmisRepRecordInput): (string | number)[] {
  return [
    r.repNo,
    r.tranId,
    r.fundName,
    r.pid,
    r.patientName,
    r.inscl,
    r.serviceDate,
    r.sendDate,
    r.claimItemType,
    Number((r.claimedAmount || 0).toFixed(2)),
    Number((r.compensatedAmount || 0).toFixed(2)),
    Number((r.uncompensatedAmount || 0).toFixed(2)),
    r.claimStatus,
    r.denyCodeNote || '-',
  ];
}

export function downloadDmisTemplateExcel(): void {
  const samples = getSampleDmisRecords().slice(0, 4);
  const aoa: (string | number)[][] = [EXPORT_HEADERS, ...samples.map(toExportRow)];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [
    { wch: 18 },
    { wch: 15 },
    { wch: 24 },
    { wch: 19 },
    { wch: 20 },
    { wch: 8 },
    { wch: 14 },
    { wch: 14 },
    { wch: 36 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 30 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'REP_Individual_DMIS');
  XLSX.writeFile(wb, 'Template_DMIS_KTB_REP_Individual.xlsx');
}

export function downloadDmisReportExcel(
  records: DmisRepRecord[],
  unitCode = '05447'
): void {
  const aoa: (string | number)[][] = [
    [`รายงานข้อมูลการจ่ายชดเชยโรคเฉพาะ (Seamless For DMIS) · กองทุน Krungthai Digital Health · หน่วยงาน ${unitCode}`],
    EXPORT_HEADERS,
    ...records.map(toExportRow),
  ];
  const totalClaimed = records.reduce((s, r) => s + (r.claimedAmount || 0), 0);
  const totalComp = records.reduce((s, r) => s + (r.compensatedAmount || 0), 0);
  const totalUncomp = records.reduce((s, r) => s + (r.uncompensatedAmount || 0), 0);
  aoa.push([
    'รวมทั้งหมด',
    `${records.length} รายการ`,
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    Number(totalClaimed.toFixed(2)),
    Number(totalComp.toFixed(2)),
    Number(totalUncomp.toFixed(2)),
    '',
    '',
  ]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [
    { wch: 18 },
    { wch: 15 },
    { wch: 24 },
    { wch: 19 },
    { wch: 20 },
    { wch: 8 },
    { wch: 14 },
    { wch: 14 },
    { wch: 36 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 30 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'REP_Individual_DMIS');
  XLSX.writeFile(wb, `DMIS_KTB_REP_Individual_${unitCode}.xlsx`);
}

export function downloadDmisReportCsv(
  records: DmisRepRecord[],
  unitCode = '05447'
): void {
  const escapeCsv = (val: string | number) => {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const lines = [
    EXPORT_HEADERS.map(escapeCsv).join(','),
    ...records.map((r) => toExportRow(r).map(escapeCsv).join(',')),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `DMIS_KTB_REP_Individual_${unitCode}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
