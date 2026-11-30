import * as XLSX from 'xlsx';
import {
  ClaimRecordInput,
  computeAggregateTotals,
  computeDistrictUnitSummaries,
  computeRecordReceived,
  DistrictClaimRecord,
  DistrictFileFormat,
  DistrictImportFile,
  SCHEMA_LIMITS,
} from '../types/report';
import { parseExcelOrCsvFile } from './excelV3';
import { parseJsonBackupFile } from './jsonBackup';

export interface ParsedDistrictFileCandidate {
  tempId: string;
  fileName: string;
  fileSizeBytes: number;
  fileFormat: DistrictFileFormat;
  fileHash: string;
  unitCode: string;
  unitName: string;
  districtName: string;
  unitInfoDetected: boolean;
  records: ClaimRecordInput[];
  warnings: string[];
}

export interface DistrictDuplicateCheckResult {
  exactFileMatch: DistrictImportFile | null;
  exactBatchMatchFileName: string | null;
  overlappingPeriodLabels: string[];
  overlappingExistingIds: string[];
  overlappingRowIndices: number[];
  internalDupRowIndices: number[];
  newNonOverlappingCount: number;
}

export type DistrictOverlapPolicy = 'replace_overlapping' | 'skip_overlapping';

function toNum(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.max(0, Math.min(SCHEMA_LIMITS.MAX_NUM_VALUE, val));
  }
  if (typeof val === 'string') {
    const cleaned = val.replace(/[,\s฿บาท]/g, '').trim();
    if (!cleaned) return 0;
    const n = Number(cleaned);
    if (Number.isFinite(n)) {
      return Math.max(0, Math.min(SCHEMA_LIMITS.MAX_NUM_VALUE, n));
    }
  }
  return 0;
}

export function sanitizeUnitCode(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, SCHEMA_LIMITS.UNIT_CODE_MAX);
}

export function normalizePeriodLabel(raw: string): string {
  return (raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function extractRepCode(raw: string): string {
  const match = (raw || '').match(/\b((?:6\d|7\d)(?:0[1-9]|1[0-2])\d{3,})\b/);
  return match ? match[1] : '';
}

export function isMatchingDistrictPeriod(
  a: { reportPeriod: string; monthKey: string; seqNo: number },
  b: { reportPeriod: string; monthKey: string; seqNo: number }
): boolean {
  const repA = extractRepCode(a.reportPeriod);
  const repB = extractRepCode(b.reportPeriod);
  if (repA && repB) {
    return repA === repB;
  }

  const normA = normalizePeriodLabel(a.reportPeriod);
  const normB = normalizePeriodLabel(b.reportPeriod);
  if (normA && normB && normA === normB) {
    return true;
  }

  if (
    !repA &&
    !repB &&
    a.monthKey &&
    b.monthKey &&
    a.monthKey === b.monthKey &&
    a.seqNo > 0 &&
    a.seqNo === b.seqNo
  ) {
    return true;
  }

  return false;
}

export async function computeFileSha256(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function extractUnitFromText(text: string): { unitCode?: string; unitName?: string } {
  const s = (text || '').trim();
  if (!s) return {};

  // Match "หน่วยงาน 05447 รพ.สต. ไผ่หลิ่ว" or "ตั้งค่าหน่วยงาน: 05447 - รพ.สต. ..."
  const match = s.match(
    /(?:หน่วยงาน|ตั้งค่าหน่วยงาน[:\s]*)\s*([a-zA-Z0-9_-]{3,20})(?:\s*[-–·]\s*|\s+)?(.*)?$/
  );
  if (match) {
    const code = sanitizeUnitCode(match[1]);
    const name = (match[2] || '').trim().slice(0, SCHEMA_LIMITS.UNIT_NAME_MAX);
    return {
      unitCode: code || undefined,
      unitName: name || undefined,
    };
  }

  // Match "05447 รพ.สต. ..."
  const leadingCode = s.match(/^(\d{4,10})\s+(.+)$/);
  if (leadingCode) {
    return {
      unitCode: sanitizeUnitCode(leadingCode[1]),
      unitName: leadingCode[2].trim().slice(0, SCHEMA_LIMITS.UNIT_NAME_MAX),
    };
  }

  return {};
}

function extractUnitCodeFromFilename(filename: string): string {
  const match = filename.match(/(?:^|[_-])(\d{5})(?:[_-]|\.)/);
  return match ? sanitizeUnitCode(match[1]) : '';
}

function tryParseMonthlyDetailSheet(rows: unknown[][]): {
  records: ClaimRecordInput[];
  unitCode?: string;
  unitName?: string;
} | null {
  if (!rows || rows.length < 2) return null;
  const header = (rows[0] || []).map((c) => String(c ?? '').trim());
  if (!header.includes('เดือน (พ.ศ.)') || !header.includes('รหัสเดือน')) {
    return null;
  }

  const records: ClaimRecordInput[] = [];
  let detectedUnitCode: string | undefined;
  let detectedUnitName: string | undefined;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] || [];
    const label = String(row[0] ?? '').trim();
    const monthKeyRaw = String(row[1] ?? '').trim();

    const unitNoteRaw = String(row[25] ?? '').trim();
    if (unitNoteRaw && !detectedUnitCode) {
      const parsedUnit = extractUnitFromText(unitNoteRaw);
      if (parsedUnit.unitCode) detectedUnitCode = parsedUnit.unitCode;
      if (parsedUnit.unitName) detectedUnitName = parsedUnit.unitName;
    }

    if (!label || label.startsWith('รวม')) continue;
    if (!SCHEMA_LIMITS.MONTH_KEY_REGEX.test(monthKeyRaw)) continue;

    records.push({
      seqNo: records.length + 1,
      reportPeriod: `สรุปเดือน ${label}`.slice(0, SCHEMA_LIMITS.REPORT_PERIOD_MAX),
      monthKey: monthKeyRaw,
      totalCases: toNum(row[3]),
      claimedAmount: toNum(row[4]),
      normalReceivedAmount: toNum(row[5]),
      normalCompensatedCases: toNum(row[6]),
      normalUncompensatedCases: toNum(row[7]),
      appealReceivedAmount: toNum(row[8]),
      appealReceivedCases: toNum(row[9]),
      appealUncompensatedCases: toNum(row[10]),
      herbalAmount: toNum(row[11]),
      herbalCases: toNum(row[12]),
      aeAmount: toNum(row[13]),
      aeCases: toNum(row[14]),
      ppAmount: toNum(row[15]),
      ppCases: toNum(row[16]),
      fsAmount: toNum(row[17]),
      fsCases: toNum(row[18]),
      summaryAmount: toNum(row[19]),
      summaryCases: toNum(row[20]),
      payableAmount: toNum(row[23]),
      note: unitNoteRaw.slice(0, SCHEMA_LIMITS.NOTE_MAX),
    });
  }

  return {
    records,
    unitCode: detectedUnitCode,
    unitName: detectedUnitName,
  };
}

export async function parseDistrictReportFile(
  file: File,
  defaultDistrictName = 'สสอ.'
): Promise<ParsedDistrictFileCandidate> {
  const fileHash = await computeFileSha256(file);
  const lower = file.name.toLowerCase();
  const tempId = `cand_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  if (lower.endsWith('.json')) {
    const parsedJson = await parseJsonBackupFile(file);
    const code = sanitizeUnitCode(parsedJson.payload.unitProfile?.unitCode || '') || '00000';
    const name =
      parsedJson.payload.unitProfile?.unitName?.trim() || `รพ.สต. ${code}`;
    const dist =
      parsedJson.payload.unitProfile?.districtName?.trim() || defaultDistrictName;

    if (parsedJson.payload.claimRecords.length === 0) {
      throw new Error(`ไฟล์ "${file.name}" ไม่มีรายการงวด V.3 5367 สำหรับรวมยอดอำเภอ`);
    }

    return {
      tempId,
      fileName: file.name.slice(0, 240),
      fileSizeBytes: file.size,
      fileFormat: 'json',
      fileHash,
      unitCode: code,
      unitName: name,
      districtName: dist,
      unitInfoDetected: Boolean(parsedJson.payload.unitProfile?.unitCode),
      records: parsedJson.payload.claimRecords,
      warnings: parsedJson.warnings,
    };
  }

  if (!lower.endsWith('.csv') && !lower.endsWith('.xlsx') && !lower.endsWith('.xls')) {
    throw new Error(`รองรับเฉพาะไฟล์ .json, .csv, .xlsx หรือ .xls (ไม่รองรับ "${file.name}")`);
  }

  const fileFormat: DistrictFileFormat = lower.endsWith('.csv') ? 'csv' : 'excel';
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    throw new Error(`ไม่พบข้อมูลชีตในไฟล์ "${file.name}"`);
  }

  // Scan sheets for embedded unit metadata ("หน่วยงาน 05447 ...", "ตั้งค่าหน่วยงาน: 05447 - ...")
  let detectedUnitCode = '';
  let detectedUnitName = '';
  let monthlyCandidate: ReturnType<typeof tryParseMonthlyDetailSheet> = null;

  for (const sName of wb.SheetNames) {
    const ws = wb.Sheets[sName];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });

    if (!monthlyCandidate) {
      monthlyCandidate = tryParseMonthlyDetailSheet(rows);
      if (monthlyCandidate?.unitCode && !detectedUnitCode) {
        detectedUnitCode = monthlyCandidate.unitCode;
      }
      if (monthlyCandidate?.unitName && !detectedUnitName) {
        detectedUnitName = monthlyCandidate.unitName;
      }
    }

    for (const r of rows) {
      for (const cell of r) {
        const str = String(cell ?? '').trim();
        if (str.includes('หน่วยงาน') || str.includes('ตั้งค่าหน่วยงาน')) {
          const parsedUnit = extractUnitFromText(str);
          if (parsedUnit.unitCode && !detectedUnitCode) {
            detectedUnitCode = parsedUnit.unitCode;
          }
          if (parsedUnit.unitName && !detectedUnitName) {
            detectedUnitName = parsedUnit.unitName;
          }
        }
      }
    }
  }

  // Prefer V.3 period-level sheet via parseExcelOrCsvFile unless only Monthly Summary CSV exists
  let records: ClaimRecordInput[] = [];
  let warnings: string[] = [];

  try {
    const parsedExcel = await parseExcelOrCsvFile(file);
    records = parsedExcel.records;
    warnings = parsedExcel.warnings;
    if (!detectedUnitCode && parsedExcel.detectedHcode) {
      detectedUnitCode = sanitizeUnitCode(parsedExcel.detectedHcode);
    }
  } catch (err) {
    if (monthlyCandidate && monthlyCandidate.records.length > 0) {
      records = monthlyCandidate.records;
      warnings = [
        'อ่านจากรายงานสรุปรายเดือน (CSV) เนื่องจากไฟล์ไม่มีรายการงวดย่อย',
      ];
    } else {
      throw err;
    }
  }

  if (records.length === 0 && monthlyCandidate && monthlyCandidate.records.length > 0) {
    records = monthlyCandidate.records;
    warnings = ['นำเข้าข้อมูลจากชีตสรุปรายเดือน'];
  }

  if (records.length === 0) {
    throw new Error(`ไม่พบข้อมูลรายงานพึงรับ-พึงจ่ายในไฟล์ "${file.name}"`);
  }

  if (!detectedUnitCode) {
    detectedUnitCode = extractUnitCodeFromFilename(file.name);
  }

  const unitInfoDetected = Boolean(detectedUnitCode);
  const finalCode = detectedUnitCode || '00000';
  const finalName = detectedUnitName || `รพ.สต. ${finalCode}`;

  return {
    tempId,
    fileName: file.name.slice(0, 240),
    fileSizeBytes: file.size,
    fileFormat,
    fileHash,
    unitCode: finalCode,
    unitName: finalName,
    districtName: defaultDistrictName,
    unitInfoDetected,
    records,
    warnings,
  };
}

export function analyzeDistrictUpload(
  candidate: ParsedDistrictFileCandidate,
  existingFiles: DistrictImportFile[],
  existingRecords: DistrictClaimRecord[],
  earlierBatchCandidates: ParsedDistrictFileCandidate[] = []
): DistrictDuplicateCheckResult {
  // Tier 1: Exact file content hash check (strictly prohibited)
  const exactFileMatch =
    existingFiles.find((f) => f.fileHash === candidate.fileHash) ?? null;
  const exactBatchMatch = earlierBatchCandidates.find(
    (c) => c.tempId !== candidate.tempId && c.fileHash === candidate.fileHash
  );

  // Tier 2: Period-level overlap for the same sourceUnitCode
  const unitCode = sanitizeUnitCode(candidate.unitCode);
  const unitExistingRecords = existingRecords.filter(
    (r) => sanitizeUnitCode(r.sourceUnitCode) === unitCode
  );

  const overlappingExistingIdSet = new Set<string>();
  const overlappingPeriodLabelSet = new Set<string>();
  const overlappingRowIndices: number[] = [];
  const internalDupRowIndices: number[] = [];
  const seenInFile: ClaimRecordInput[] = [];

  candidate.records.forEach((row, idx) => {
    const isInternalDup = seenInFile.some((prev) => isMatchingDistrictPeriod(row, prev));
    if (isInternalDup) {
      internalDupRowIndices.push(idx);
    } else {
      seenInFile.push(row);
    }

    let matchedExisting = false;
    for (const dbRec of unitExistingRecords) {
      if (isMatchingDistrictPeriod(row, dbRec)) {
        overlappingExistingIdSet.add(dbRec.id);
        matchedExisting = true;
      }
    }

    if (matchedExisting) {
      overlappingRowIndices.push(idx);
      const rep = extractRepCode(row.reportPeriod);
      overlappingPeriodLabelSet.add(rep ? `REP ${rep}` : row.reportPeriod);
    }
  });

  const skipIdxSet = new Set([...overlappingRowIndices, ...internalDupRowIndices]);
  const newNonOverlappingCount = candidate.records.filter(
    (_, idx) => !skipIdxSet.has(idx)
  ).length;

  return {
    exactFileMatch,
    exactBatchMatchFileName: exactBatchMatch?.fileName ?? null,
    overlappingPeriodLabels: Array.from(overlappingPeriodLabelSet),
    overlappingExistingIds: Array.from(overlappingExistingIdSet),
    overlappingRowIndices,
    internalDupRowIndices,
    newNonOverlappingCount,
  };
}

export function downloadDistrictOverviewCsv(
  districtName: string,
  districtRecords: DistrictClaimRecord[],
  districtFiles: DistrictImportFile[]
): string {
  const unitSummaries = computeDistrictUnitSummaries(districtRecords, districtFiles);
  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = `สรุปภาพรวมระดับอำเภอ_สสอ_${dateTag}.csv`;

  const headers = [
    'รหัสหน่วยงาน (HCODE)',
    'ชื่อหน่วยงาน รพ.สต.',
    'จำนวนไฟล์ที่ส่ง',
    'จำนวนงวด',
    'เดือนล่าสุด',
    'จำนวนเคสทั้งหมด',
    'ยอดเรียกเก็บ (พึงรับ)',
    'ปกติ_ได้รับจริง',
    'อุทธรณ์_ได้รับจริง',
    'ยาสมุนไพร 9 รายการ',
    'AE',
    'PP',
    'FS (OP Anywhere)',
    'รวมได้รับชดเชยจริง (V.3)',
    'อัตราชดเชย (%)',
    'ส่วนต่างเรียกเก็บ',
    'ยอดพึงจ่าย (บาท)',
    'คงเหลือสุทธิ (บาท)',
  ];

  const escapeCsv = (val: unknown) => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const rows = unitSummaries.map((u) =>
    [
      u.unitCode,
      u.unitName,
      u.fileCount,
      u.recordCount,
      u.latestMonthLabelTh,
      u.totalCases,
      Number(u.claimedAmount.toFixed(2)),
      Number(u.normalReceivedAmount.toFixed(2)),
      Number(u.appealReceivedAmount.toFixed(2)),
      Number(u.herbalAmount.toFixed(2)),
      Number(u.aeAmount.toFixed(2)),
      Number(u.ppAmount.toFixed(2)),
      Number(u.fsAmount.toFixed(2)),
      Number(u.summaryAmount.toFixed(2)),
      Number(u.recoveryRatePct.toFixed(2)),
      Number(u.claimGap.toFixed(2)),
      Number(u.payableAmount.toFixed(2)),
      Number(u.netBalance.toFixed(2)),
    ]
      .map(escapeCsv)
      .join(',')
  );

  const grand = computeAggregateTotals(
    districtRecords.map((r) => ({ ...r, importBatchId: r.sourceFileId }))
  );

  const footer = [
    'รวมทั้งอำเภอ',
    `${districtName || 'สสอ.'} (${unitSummaries.length} รพ.สต.)`,
    districtFiles.length,
    grand.recordCount,
    '',
    grand.totalCases,
    Number(grand.claimedAmount.toFixed(2)),
    Number(grand.normalReceivedAmount.toFixed(2)),
    Number(grand.appealReceivedAmount.toFixed(2)),
    Number(grand.herbalAmount.toFixed(2)),
    Number(grand.aeAmount.toFixed(2)),
    Number(grand.ppAmount.toFixed(2)),
    Number(grand.fsAmount.toFixed(2)),
    Number(grand.summaryAmount.toFixed(2)),
    Number(grand.compensationRatePct.toFixed(2)),
    Number(grand.claimGap.toFixed(2)),
    Number(grand.payableAmount.toFixed(2)),
    Number(grand.netBalance.toFixed(2)),
  ]
    .map(escapeCsv)
    .join(',');

  const lines = [headers.map(escapeCsv).join(','), ...rows, footer];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

export function getSampleDistrictUnitBatches(districtName = 'สสอ. เมือง'): Array<{
  unitCode: string;
  unitName: string;
  districtName: string;
  fileName: string;
  fileHash: string;
  records: ClaimRecordInput[];
}> {
  const makeHash = (seed: string): string => {
    const clean = seed.replace(/[^a-f0-9]/gi, '').toLowerCase();
    return (clean + '0123456789abcdef'.repeat(6)).slice(0, 64);
  };

  return [
    {
      unitCode: '05447',
      unitName: 'รพ.สต. ไผ่หลิ่ว บ้านรี่ หมู่ที่ 03',
      districtName,
      fileName: 'สำรองข้อมูล_05447_V3_5367_2026-09.json',
      fileHash: makeHash('05447abcd'),
      records: [
        {
          seqNo: 1,
          reportPeriod: 'งวด ก.ค. 69 (REP 690700001)',
          monthKey: '2026-07',
          totalCases: 142,
          claimedAmount: 68450,
          normalReceivedAmount: 42800,
          normalCompensatedCases: 118,
          normalUncompensatedCases: 16,
          appealReceivedAmount: 4950,
          appealReceivedCases: 8,
          appealUncompensatedCases: 0,
          herbalAmount: 2850,
          herbalCases: 19,
          aeAmount: 1920,
          aeCases: 12,
          ppAmount: 5400,
          ppCases: 46,
          fsAmount: 3820,
          fsCases: 28,
          summaryAmount: 61740,
          summaryCases: 126,
          payableAmount: 18500,
          note: 'ส่งข้อมูลครบถ้วน',
        },
        {
          seqNo: 2,
          reportPeriod: 'งวด ส.ค. 69 (REP 690800002)',
          monthKey: '2026-08',
          totalCases: 156,
          claimedAmount: 74200,
          normalReceivedAmount: 47200,
          normalCompensatedCases: 130,
          normalUncompensatedCases: 14,
          appealReceivedAmount: 5300,
          appealReceivedCases: 9,
          appealUncompensatedCases: 3,
          herbalAmount: 3100,
          herbalCases: 22,
          aeAmount: 2400,
          aeCases: 14,
          ppAmount: 6100,
          ppCases: 50,
          fsAmount: 4100,
          fsCases: 31,
          summaryAmount: 68200,
          summaryCases: 139,
          payableAmount: 21400,
          note: '',
        },
      ],
    },
    {
      unitCode: '05448',
      unitName: 'รพ.สต. หนองบัว หมู่ที่ 07',
      districtName,
      fileName: 'รายงานพึงรับ_พึงจ่าย_05448_V3_5367_2026-09.csv',
      fileHash: makeHash('05448ef01'),
      records: [
        {
          seqNo: 1,
          reportPeriod: 'งวด ก.ค. 69 (REP 690700011)',
          monthKey: '2026-07',
          totalCases: 118,
          claimedAmount: 54200,
          normalReceivedAmount: 33100,
          normalCompensatedCases: 95,
          normalUncompensatedCases: 15,
          appealReceivedAmount: 2650,
          appealReceivedCases: 5,
          appealUncompensatedCases: 3,
          herbalAmount: 1950,
          herbalCases: 14,
          aeAmount: 1450,
          aeCases: 8,
          ppAmount: 4200,
          ppCases: 35,
          fsAmount: 2950,
          fsCases: 22,
          summaryAmount: 46300,
          summaryCases: 100,
          payableAmount: 15200,
          note: 'มีเคสรออุทธรณ์ 3 เคส',
        },
        {
          seqNo: 2,
          reportPeriod: 'งวด ส.ค. 69 (REP 690800012)',
          monthKey: '2026-08',
          totalCases: 129,
          claimedAmount: 59800,
          normalReceivedAmount: 36500,
          normalCompensatedCases: 105,
          normalUncompensatedCases: 14,
          appealReceivedAmount: 3200,
          appealReceivedCases: 6,
          appealUncompensatedCases: 4,
          herbalAmount: 2150,
          herbalCases: 16,
          aeAmount: 1650,
          aeCases: 10,
          ppAmount: 4600,
          ppCases: 38,
          fsAmount: 3350,
          fsCases: 24,
          summaryAmount: 51450,
          summaryCases: 111,
          payableAmount: 16900,
          note: '',
        },
      ],
    },
    {
      unitCode: '05449',
      unitName: 'รพ.สต. โคกสะอาด หมู่ที่ 02',
      districtName,
      fileName: 'สำรองข้อมูล_05449_V3_5367_2026-09.json',
      fileHash: makeHash('05449cafe'),
      records: [
        {
          seqNo: 1,
          reportPeriod: 'งวด ก.ค. 69 (REP 690700021)',
          monthKey: '2026-07',
          totalCases: 94,
          claimedAmount: 41800,
          normalReceivedAmount: 24900,
          normalCompensatedCases: 72,
          normalUncompensatedCases: 16,
          appealReceivedAmount: 1850,
          appealReceivedCases: 4,
          appealUncompensatedCases: 2,
          herbalAmount: 1450,
          herbalCases: 11,
          aeAmount: 1100,
          aeCases: 7,
          ppAmount: 3600,
          ppCases: 28,
          fsAmount: 2250,
          fsCases: 17,
          summaryAmount: 35150,
          summaryCases: 76,
          payableAmount: 12800,
          note: '',
        },
        {
          seqNo: 2,
          reportPeriod: 'งวด ส.ค. 69 (REP 690800022)',
          monthKey: '2026-08',
          totalCases: 103,
          claimedAmount: 46500,
          normalReceivedAmount: 28100,
          normalCompensatedCases: 82,
          normalUncompensatedCases: 13,
          appealReceivedAmount: 2150,
          appealReceivedCases: 5,
          appealUncompensatedCases: 3,
          herbalAmount: 1680,
          herbalCases: 12,
          aeAmount: 1320,
          aeCases: 8,
          ppAmount: 3980,
          ppCases: 31,
          fsAmount: 2640,
          fsCases: 19,
          summaryAmount: 39870,
          summaryCases: 87,
          payableAmount: 14100,
          note: '',
        },
      ],
    },
    {
      unitCode: '05450',
      unitName: 'รพ.สต. ท่าข้าม หมู่ที่ 05',
      districtName,
      fileName: 'รายงาน_REP_05450_V3_5367.xlsx',
      fileHash: makeHash('05450beef'),
      records: [
        {
          seqNo: 1,
          reportPeriod: 'งวด ก.ค. 69 (REP 690700031)',
          monthKey: '2026-07',
          totalCases: 164,
          claimedAmount: 79400,
          normalReceivedAmount: 50100,
          normalCompensatedCases: 138,
          normalUncompensatedCases: 15,
          appealReceivedAmount: 4600,
          appealReceivedCases: 8,
          appealUncompensatedCases: 3,
          herbalAmount: 3450,
          herbalCases: 24,
          aeAmount: 2800,
          aeCases: 16,
          ppAmount: 6500,
          ppCases: 52,
          fsAmount: 4520,
          fsCases: 34,
          summaryAmount: 71970,
          summaryCases: 146,
          payableAmount: 23200,
          note: 'ส่งข้อมูลครบถ้วน',
        },
        {
          seqNo: 2,
          reportPeriod: 'งวด ส.ค. 69 (REP 690800032)',
          monthKey: '2026-08',
          totalCases: 171,
          claimedAmount: 83600,
          normalReceivedAmount: 53400,
          normalCompensatedCases: 145,
          normalUncompensatedCases: 14,
          appealReceivedAmount: 5100,
          appealReceivedCases: 9,
          appealUncompensatedCases: 3,
          herbalAmount: 3680,
          herbalCases: 26,
          aeAmount: 2950,
          aeCases: 18,
          ppAmount: 6900,
          ppCases: 55,
          fsAmount: 4880,
          fsCases: 36,
          summaryAmount: 76910,
          summaryCases: 154,
          payableAmount: 24600,
          note: '',
        },
      ],
    },
  ];
}

export function computeRecordsSummaryForAudit(records: ClaimRecordInput[]): {
  totalClaimed: number;
  totalReceived: number;
  totalPayable: number;
} {
  let totalClaimed = 0;
  let totalReceived = 0;
  let totalPayable = 0;
  for (const r of records) {
    totalClaimed += r.claimedAmount || 0;
    totalReceived += computeRecordReceived(r);
    totalPayable += r.payableAmount || 0;
  }
  return {
    totalClaimed: Number(totalClaimed.toFixed(2)),
    totalReceived: Number(totalReceived.toFixed(2)),
    totalPayable: Number(totalPayable.toFixed(2)),
  };
}
