import * as XLSX from 'xlsx';
import {
  computeDmisFacilitySummaries,
  DmisRepRecord,
  DmisRepRecordInput,
  SCHEMA_LIMITS,
} from '../types/report';
import { sanitizeUnitCode } from './districtImport';
import { inferMonthKeyFromPeriod } from './excelV3';

export interface ParsedDmisFileResult {
  fileName: string;
  rows: DmisRepRecordInput[];
  warnings: string[];
  detectedLayout: 'FLAT_TABLE' | 'GROUPED_PARENT_CHILD' | 'MULTI_SHEET';
  sheetNamesProcessed: string[];
  hasFacilityColumn: boolean;
  detectedFacilityCode: string;
  detectedFacilityName: string;
  detectedFacilityCount: number;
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
    const months = [
      'ม.ค.',
      'ก.พ.',
      'มี.ค.',
      'เม.ย.',
      'พ.ค.',
      'มิ.ย.',
      'ก.ค.',
      'ส.ค.',
      'ก.ย.',
      'ต.ค.',
      'พ.ย.',
      'ธ.ค.',
    ];
    return `${d} ${months[m] ?? ''} ${beShort}`;
  }
  if (typeof val === 'number' && val > 25000 && val < 80000) {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const beShort = String(parsed.y + 543).slice(-2);
      const months = [
        'ม.ค.',
        'ก.พ.',
        'มี.ค.',
        'เม.ย.',
        'พ.ค.',
        'มิ.ย.',
        'ก.ค.',
        'ส.ค.',
        'ก.ย.',
        'ต.ค.',
        'พ.ย.',
        'ธ.ค.',
      ];
      return `${parsed.d} ${months[parsed.m - 1] ?? ''} ${beShort}`;
    }
  }
  return cleanStr(val, 40);
}

export function normalizeDmisText(val: string): string {
  return (val || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function buildDmisLegacyDedupKey(
  repNo: string,
  tranId: string,
  claimItemType: string
): string {
  const rep = repNo.trim().toUpperCase();
  const tran = tranId.trim().toUpperCase();
  const item = normalizeDmisText(claimItemType);
  return `${rep}::${tran}::${item}`.slice(0, 260);
}

export function buildDmisDedupKey(
  repNo: string,
  tranId: string,
  claimItemType: string,
  facilityCode = ''
): string {
  const fac = sanitizeUnitCode(facilityCode).toUpperCase();
  const rep = repNo.trim().toUpperCase();
  const tran = tranId.trim().toUpperCase();
  const item = normalizeDmisText(claimItemType);
  if (fac) {
    return `${fac}::${rep}::${tran}::${item}`.slice(0, 260);
  }
  return `${rep}::${tran}::${item}`.slice(0, 260);
}

export function inferDmisMonthKey(
  repNo: string,
  serviceDate: string,
  sendDate: string
): string {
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
  | 'facilityCode'
  | 'facilityName'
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
    h === 'hcode' ||
    h === 'hospcode' ||
    h === 'unit_code' ||
    h === 'unitcode' ||
    h === 'facility_code' ||
    h.includes('รหัสสถานบริการ') ||
    h.includes('รหัสหน่วยบริการ') ||
    h.includes('รหัสหน่วยงาน') ||
    h.includes('รหัส รพ.สต')
  ) {
    return 'facilityCode';
  }
  if (
    h === 'hname' ||
    h === 'hospname' ||
    h === 'unit_name' ||
    h === 'facility' ||
    h === 'facility_name' ||
    h === 'สถานบริการ' ||
    h === 'หน่วยบริการ' ||
    h.includes('ชื่อสถานบริการ') ||
    h.includes('ชื่อหน่วยบริการ') ||
    h.includes('ชื่อหน่วยงาน') ||
    h === 'รพ.สต.'
  ) {
    return 'facilityName';
  }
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
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.slice(3));
  }

  const utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const hasReplacementChar = utf8Text.includes('\uFFFD');
  const hasThaiUnicode = /[\u0E00-\u0E7F]/.test(utf8Text);
  const hasHighBytes = bytes.some((b) => b >= 0x80);

  if (hasReplacementChar || (!hasThaiUnicode && hasHighBytes)) {
    try {
      const tisText = new TextDecoder('windows-874').decode(bytes);
      if (/[\u0E00-\u0E7F]/.test(tisText)) {
        return tisText;
      }
    } catch {
      // Fallback to utf-8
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

function extractFacilityFromText(text: string): { code?: string; name?: string } {
  const s = (text || '').trim();
  if (!s) return {};

  // Pattern like "หน่วยบริการ : 05447 - รพ.สต. ไผ่หลิ่ว" or "สถานบริการ 05447 รพ.สต. ..."
  const explicitMatch = s.match(
    /(?:สถานบริการ|หน่วยบริการ|หน่วยงาน|HCODE|รหัสหน่วยบริการ)[:\s]*([a-zA-Z0-9_-]{4,20})(?:\s*[-–·:]\s*|\s+)?(.*)?$/i
  );
  if (explicitMatch) {
    const code = sanitizeUnitCode(explicitMatch[1]);
    const name = (explicitMatch[2] || '').trim().slice(0, SCHEMA_LIMITS.UNIT_NAME_MAX);
    if (code) return { code, name: name || undefined };
  }

  // Pattern like "05447_รพ.สต.ไผ่หลิ่ว" or "05447 รพ.สต. ..."
  const hcodeMatch = s.match(/\b(\d{5})\b(?:\s*[-–_·]\s*|\s+)?(รพ\.?สต\.?[^\n.]*)?/);
  if (hcodeMatch) {
    return {
      code: hcodeMatch[1],
      name: hcodeMatch[2]?.trim().slice(0, SCHEMA_LIMITS.UNIT_NAME_MAX) || undefined,
    };
  }

  return {};
}

function splitCombinedFacilityCell(rawCode: string, rawName: string): {
  code: string;
  name: string;
} {
  let code = sanitizeUnitCode(rawCode);
  let name = rawName.trim();

  // If rawName is "05447 - รพ.สต. ไผ่หลิ่ว" or "05447 รพ.สต. ไผ่หลิ่ว" and rawCode empty
  if (!code && name) {
    const m = name.match(/^([a-zA-Z0-9_-]{4,20})\s*[-–·:]\s*(.+)$/);
    if (m) {
      code = sanitizeUnitCode(m[1]);
      name = m[2].trim();
    } else {
      const mSpace = name.match(/^(\d{5})\s+(.+)$/);
      if (mSpace) {
        code = sanitizeUnitCode(mSpace[1]);
        name = mSpace[2].trim();
      }
    }
  }

  // If rawCode actually holds "05447 รพ.สต. ไผ่หลิ่ว"
  if (rawCode && !name) {
    const m = rawCode.trim().match(/^([a-zA-Z0-9_-]{4,20})(?:\s*[-–·:]\s*|\s+)(.+)$/);
    if (m) {
      code = sanitizeUnitCode(m[1]);
      name = m[2].trim();
    }
  }

  return {
    code: code.slice(0, SCHEMA_LIMITS.UNIT_CODE_MAX),
    name: name.slice(0, SCHEMA_LIMITS.UNIT_NAME_MAX),
  };
}

export async function parseDmisRepFile(
  file: File,
  defaultFacility: { facilityCode: string; facilityName: string } = {
    facilityCode: '',
    facilityName: '',
  }
): Promise<ParsedDmisFileResult> {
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
  let hasFacilityColumn = false;

  const fromFileName = extractFacilityFromText(fileName);
  let bannerFacilityCode = fromFileName.code || '';
  let bannerFacilityName = fromFileName.name || '';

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

    // Check sheet name & top rows for facility metadata
    const fromSheetName = extractFacilityFromText(sheetName);
    if (!bannerFacilityCode && fromSheetName.code) bannerFacilityCode = fromSheetName.code;
    if (!bannerFacilityName && fromSheetName.name) bannerFacilityName = fromSheetName.name;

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
        parentColMap = candidateMap;
        itemColMap = candidateMap;
        startRowIdx = i + 1;
        break;
      }

      if (hasParentKeys && countMapFields(candidateMap) >= 3) {
        parentColMap = candidateMap;
        startRowIdx = i + 1;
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

      // Scan pre-header banner text for facility hints
      const rowText = grid[i].map((c) => String(c ?? '').trim()).join(' ');
      const bannerInfo = extractFacilityFromText(rowText);
      if (bannerInfo.code && !bannerFacilityCode) bannerFacilityCode = bannerInfo.code;
      if (bannerInfo.name && !bannerFacilityName) bannerFacilityName = bannerInfo.name;
    }

    if (startRowIdx < 0) continue;

    sheetNamesProcessed.push(sheetName);

    if (
      parentColMap.facilityCode !== undefined ||
      parentColMap.facilityName !== undefined
    ) {
      hasFacilityColumn = true;
    }

    const fallbackCode =
      sanitizeUnitCode(bannerFacilityCode) ||
      sanitizeUnitCode(defaultFacility.facilityCode) ||
      '';
    const fallbackName =
      bannerFacilityName ||
      defaultFacility.facilityName ||
      (fallbackCode ? `สถานบริการ ${fallbackCode}` : '');

    let lastParent = {
      facilityCode: fallbackCode,
      facilityName: fallbackName,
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

      const possibleHeader = buildColumnMapFromRow(row);
      const headerFieldCount = countMapFields(possibleHeader);
      if (
        headerFieldCount >= 4 &&
        (possibleHeader.repNo !== undefined || possibleHeader.claimItemType !== undefined)
      ) {
        if (possibleHeader.repNo !== undefined || possibleHeader.tranId !== undefined) {
          parentColMap = possibleHeader;
          if (
            possibleHeader.facilityCode !== undefined ||
            possibleHeader.facilityName !== undefined
          ) {
            hasFacilityColumn = true;
          }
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

      const rawFacCode = cleanStr(getParentVal('facilityCode'), 60);
      const rawFacName = cleanStr(getParentVal('facilityName'), 200);
      const parsedFac = splitCombinedFacilityCell(rawFacCode, rawFacName);

      const rawRepNo = cleanStr(getParentVal('repNo'), 60);
      const rawTranId = cleanStr(getParentVal('tranId'), 60);
      const rawFund = cleanStr(getParentVal('fundName'), 120);
      const rawPid = cleanStr(getParentVal('pid'), 40);
      const rawPatientName = cleanStr(getParentVal('patientName'), 150);
      const rawInscl = cleanStr(getParentVal('inscl'), 32);
      const rawServiceDate = formatExcelDateCell(getParentVal('serviceDate'));
      const rawSendDate = formatExcelDateCell(getParentVal('sendDate'));

      const hasNewParentIdentity = Boolean(
        parsedFac.code || parsedFac.name || rawRepNo || rawTranId || rawPid || rawPatientName
      );
      if (hasNewParentIdentity) {
        const nextFacCode = parsedFac.code || lastParent.facilityCode || fallbackCode;
        const nextFacName =
          parsedFac.name ||
          (parsedFac.code && parsedFac.code !== lastParent.facilityCode
            ? `สถานบริการ ${parsedFac.code}`
            : lastParent.facilityName || fallbackName);
        lastParent = {
          facilityCode: nextFacCode,
          facilityName: nextFacName,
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

      const hasItemData =
        Boolean(claimItemType) ||
        claimedAmount > 0 ||
        compensatedAmount > 0 ||
        uncompensatedAmount > 0;

      if (!hasItemData) continue;

      if (!hasNewParentIdentity && lastParent.tranId) {
        sawGroupedCarryForward = true;
      }

      const facilityCode = (
        parsedFac.code ||
        lastParent.facilityCode ||
        fallbackCode ||
        '00000'
      ).slice(0, SCHEMA_LIMITS.UNIT_CODE_MAX);
      const facilityName = (
        parsedFac.name ||
        lastParent.facilityName ||
        fallbackName ||
        `สถานบริการ ${facilityCode}`
      ).slice(0, SCHEMA_LIMITS.UNIT_NAME_MAX);

      const repNo = (rawRepNo || lastParent.repNo || 'DMIS_REP').slice(0, 60);
      const tranId = (rawTranId || lastParent.tranId || `TX_${r + 1}`).slice(0, 60);
      const fundName = (rawFund || lastParent.fundName || 'Krungthai Digital Health').slice(
        0,
        120
      );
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
      const dedupKey = buildDmisDedupKey(repNo, tranId, finalItemType, facilityCode);

      allRows.push({
        facilityCode,
        facilityName,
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

  const facSet = new Set(allRows.map((r) => r.facilityCode).filter(Boolean));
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
    hasFacilityColumn,
    detectedFacilityCode:
      sanitizeUnitCode(bannerFacilityCode) ||
      (facSet.size === 1 ? Array.from(facSet)[0] : '') ||
      sanitizeUnitCode(defaultFacility.facilityCode),
    detectedFacilityName:
      bannerFacilityName ||
      (facSet.size === 1 ? allRows[0]?.facilityName || '' : '') ||
      defaultFacility.facilityName,
    detectedFacilityCount: facSet.size,
  };
}

export function applyFacilityToDmisRows(
  rows: DmisRepRecordInput[],
  facilityCode: string,
  facilityName: string,
  forceOverrideAll: boolean
): DmisRepRecordInput[] {
  const cleanCode = sanitizeUnitCode(facilityCode) || '00000';
  const cleanName =
    facilityName.trim().slice(0, SCHEMA_LIMITS.UNIT_NAME_MAX) || `สถานบริการ ${cleanCode}`;

  return rows.map((r) => {
    const shouldReplace =
      forceOverrideAll || !r.facilityCode || r.facilityCode === '00000';
    const nextCode = shouldReplace ? cleanCode : r.facilityCode;
    const nextName = shouldReplace
      ? cleanName
      : r.facilityName || `สถานบริการ ${nextCode}`;
    return {
      ...r,
      facilityCode: nextCode,
      facilityName: nextName,
      dedupKey: buildDmisDedupKey(r.repNo, r.tranId, r.claimItemType, nextCode),
    };
  });
}

export function analyzeDmisDuplicates(
  parsedRows: DmisRepRecordInput[],
  existingRecords: DmisRepRecord[]
): DmisDuplicateAnalysis {
  const existingByKey = new Map<string, DmisRepRecord>();
  const existingByLegacyKey = new Map<string, DmisRepRecord>();
  const existingRepSet = new Set<string>();
  const existingTranSet = new Set<string>();

  for (const rec of existingRecords) {
    const key = buildDmisDedupKey(
      rec.repNo,
      rec.tranId,
      rec.claimItemType,
      rec.facilityCode
    );
    const legacyKey = buildDmisLegacyDedupKey(
      rec.repNo,
      rec.tranId,
      rec.claimItemType
    );
    if (!existingByKey.has(key)) {
      existingByKey.set(key, rec);
    }
    if (rec.dedupKey && !existingByKey.has(rec.dedupKey)) {
      existingByKey.set(rec.dedupKey, rec);
    }
    if (!existingByLegacyKey.has(legacyKey)) {
      existingByLegacyKey.set(legacyKey, rec);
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
    const key = buildDmisDedupKey(
      record.repNo,
      record.tranId,
      record.claimItemType,
      record.facilityCode
    );
    const legacyKey = buildDmisLegacyDedupKey(
      record.repNo,
      record.tranId,
      record.claimItemType
    );
    const existingMatch =
      existingByKey.get(key) ?? existingByLegacyKey.get(legacyKey);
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
  const fileName = 'DMIS_KTB_REP_Individual_MultiFacility_Sample.xlsx';
  const raw: Omit<DmisRepRecordInput, 'dedupKey' | 'monthKey' | 'sourceFileName'>[] = [
    {
      facilityCode: '05447',
      facilityName: 'รพ.สต. ไผ่หลิ่ว บ้านรี่ หมู่ที่ 03',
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
      facilityCode: '05447',
      facilityName: 'รพ.สต. ไผ่หลิ่ว บ้านรี่ หมู่ที่ 03',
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
      facilityCode: '05447',
      facilityName: 'รพ.สต. ไผ่หลิ่ว บ้านรี่ หมู่ที่ 03',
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
      facilityCode: '05447',
      facilityName: 'รพ.สต. ไผ่หลิ่ว บ้านรี่ หมู่ที่ 03',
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
      facilityCode: '05448',
      facilityName: 'รพ.สต. บ้านหนองบัว',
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
      facilityCode: '05448',
      facilityName: 'รพ.สต. บ้านหนองบัว',
      repNo: 'DKTP69113000081',
      tranId: '691148920229',
      fundName: 'Krungthai Digital Health',
      pid: '3-4011-XXXXX-XX-7',
      patientName: 'สา**** รั*****',
      inscl: 'UCS',
      serviceDate: '23 พ.ย. 69',
      sendDate: '25 พ.ย. 69',
      claimItemType: 'บริการตรวจคัดกรองไวรัสตับอักเสบ บี',
      claimedAmount: 50,
      compensatedAmount: 50,
      uncompensatedAmount: 0,
      claimStatus: 'ชดเชย',
      denyCodeNote: '-',
    },
    {
      facilityCode: '05449',
      facilityName: 'รพ.สต. โคกสะอาด',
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
      facilityCode: '05449',
      facilityName: 'รพ.สต. โคกสะอาด',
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
    dedupKey: buildDmisDedupKey(
      item.repNo,
      item.tranId,
      item.claimItemType,
      item.facilityCode
    ),
    sourceFileName: fileName,
  }));
}

const EXPORT_HEADERS = [
  'รหัสสถานบริการ',
  'ชื่อสถานบริการ',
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
    r.facilityCode || '-',
    r.facilityName || '-',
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

const DEFAULT_COL_WIDTHS = [
  { wch: 14 },
  { wch: 28 },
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

export function downloadDmisTemplateExcel(): void {
  const samples = getSampleDmisRecords().slice(0, 6);
  const aoa: (string | number)[][] = [EXPORT_HEADERS, ...samples.map(toExportRow)];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = DEFAULT_COL_WIDTHS;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'REP_Individual_DMIS');
  XLSX.writeFile(wb, 'Template_DMIS_KTB_REP_Individual.xlsx');
}

export function downloadDmisReportExcel(
  records: DmisRepRecord[],
  fileTag = '05447'
): void {
  const aoa: (string | number)[][] = [
    [
      `รายงานข้อมูลการจ่ายชดเชยโรคเฉพาะ (Seamless For DMIS) · กองทุน Krungthai Digital Health · ${fileTag}`,
    ],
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
    '',
    '',
    Number(totalClaimed.toFixed(2)),
    Number(totalComp.toFixed(2)),
    Number(totalUncomp.toFixed(2)),
    '',
    '',
  ]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = DEFAULT_COL_WIDTHS;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'REP_Individual_DMIS');
  XLSX.writeFile(wb, `DMIS_KTB_REP_Individual_${fileTag}.xlsx`);
}

function makeUniqueSheetName(base: string, used: Set<string>): string {
  const sanitized = base.replace(/[\\/?*[\]:]/g, '_').trim() || 'Sheet';
  let candidate = sanitized.slice(0, 31);
  let counter = 2;
  while (used.has(candidate)) {
    const suffix = `_${counter}`;
    candidate = `${sanitized.slice(0, 31 - suffix.length)}${suffix}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

export function downloadDmisExcelByFacility(
  records: DmisRepRecord[],
  fallbackUnit?: { unitCode: string; unitName: string },
  fileTag = 'ByFacility'
): void {
  const wb = XLSX.utils.book_new();
  const usedSheetNames = new Set<string>();
  const facSummaries = computeDmisFacilitySummaries(records, fallbackUnit);

  // Sheet 1: Facility Summary Comparison
  const summaryAoa: (string | number)[][] = [
    ['สรุปรายงานการจ่ายชดเชยโรคเฉพาะ (Seamless For DMIS) แยกรายสถานบริการ · กองทุน Krungthai Digital Health'],
    [
      'รหัสสถานบริการ',
      'ชื่อสถานบริการ',
      'เดือนล่าสุด',
      'จำนวน REP No.',
      'จำนวน Trans ID',
      'จำนวนรายการขอเบิก',
      'ยอดเรียกเก็บ (บาท)',
      'ยอดชดเชย (บาท)',
      'ยอดไม่ชดเชย (บาท)',
      'อัตราชดเชย (%)',
    ],
    ...facSummaries.map((f) => [
      f.facilityCode,
      f.facilityName,
      f.latestMonthLabelTh,
      f.uniqueRepCount,
      f.uniqueTransCount,
      f.itemCount,
      Number(f.totalClaimed.toFixed(2)),
      Number(f.totalCompensated.toFixed(2)),
      Number(f.totalUncompensated.toFixed(2)),
      Number(f.compensationRatePct.toFixed(2)),
    ]),
  ];

  const grandClaimed = facSummaries.reduce((s, f) => s + f.totalClaimed, 0);
  const grandComp = facSummaries.reduce((s, f) => s + f.totalCompensated, 0);
  const grandUncomp = facSummaries.reduce((s, f) => s + f.totalUncompensated, 0);
  summaryAoa.push([
    'รวมทุกสถานบริการ',
    `${facSummaries.length} แห่ง`,
    '',
    facSummaries.reduce((s, f) => s + f.uniqueRepCount, 0),
    facSummaries.reduce((s, f) => s + f.uniqueTransCount, 0),
    facSummaries.reduce((s, f) => s + f.itemCount, 0),
    Number(grandClaimed.toFixed(2)),
    Number(grandComp.toFixed(2)),
    Number(grandUncomp.toFixed(2)),
    grandClaimed > 0 ? Number(((grandComp / grandClaimed) * 100).toFixed(2)) : 0,
  ]);

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryAoa);
  wsSummary['!cols'] = [
    { wch: 16 },
    { wch: 32 },
    { wch: 14 },
    { wch: 14 },
    { wch: 15 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 14 },
  ];
  XLSX.utils.book_append_sheet(
    wb,
    wsSummary,
    makeUniqueSheetName('สรุปรายสถานบริการ', usedSheetNames)
  );

  // Sheet 2+: Dedicated Sheet per Facility
  for (const fac of facSummaries) {
    const facRows = records.filter(
      (r) =>
        (r.facilityCode || fallbackUnit?.unitCode || 'UNASSIGNED').trim() ===
        fac.facilityCode
    );
    const facAoa: (string | number)[][] = [
      [
        `รายงาน REP Individual (Seamless For DMIS) · ${fac.facilityCode} ${fac.facilityName}`,
      ],
      EXPORT_HEADERS,
      ...facRows.map(toExportRow),
      [
        fac.facilityCode,
        `รวม ${fac.facilityName} (${facRows.length} รายการ)`,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        Number(fac.totalClaimed.toFixed(2)),
        Number(fac.totalCompensated.toFixed(2)),
        Number(fac.totalUncompensated.toFixed(2)),
        '',
        '',
      ],
    ];
    const wsFac = XLSX.utils.aoa_to_sheet(facAoa);
    wsFac['!cols'] = DEFAULT_COL_WIDTHS;
    XLSX.utils.book_append_sheet(
      wb,
      wsFac,
      makeUniqueSheetName(`${fac.facilityCode}_${fac.facilityName}`, usedSheetNames)
    );
  }

  XLSX.writeFile(wb, `DMIS_KTB_ByFacility_${fileTag}.xlsx`);
}

export function downloadDmisReportCsv(
  records: DmisRepRecord[],
  fileTag = '05447'
): void {
  const escapeCsv = (val: string | number) => {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const sorted = [...records].sort((a, b) => {
    const fCmp = (a.facilityCode || '').localeCompare(b.facilityCode || '');
    if (fCmp !== 0) return fCmp;
    const rCmp = a.repNo.localeCompare(b.repNo);
    if (rCmp !== 0) return rCmp;
    return a.tranId.localeCompare(b.tranId);
  });

  const lines = [
    EXPORT_HEADERS.map(escapeCsv).join(','),
    ...sorted.map((r) => toExportRow(r).map(escapeCsv).join(',')),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `DMIS_KTB_REP_Individual_${fileTag}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
