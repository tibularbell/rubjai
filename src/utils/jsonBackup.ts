import {
  ClaimRecord,
  ClaimRecordInput,
  computeAggregateTotals,
  RepTransaction,
  RepTransactionInput,
  SCHEMA_LIMITS,
  SsoSubmission,
  UnitProfile,
} from '../types/report';

export interface BackupUnitProfile {
  unitCode: string;
  unitName: string;
  districtName: string;
  templateVersion: string;
  ssoEndpointUrl: string;
}

export interface BackupSsoArchiveItem {
  monthKey: string;
  recordCount: number;
  totalCases: number;
  totalClaimedAmount: number;
  totalReceivedAmount: number;
  totalPayableAmount: number;
  netBalance: number;
  status: string;
  createdAtIso?: string;
}

export interface RphstBackupPayload {
  schema: 'rphst-paytrack-backup';
  schemaVersion: 1;
  exportedAt: string;
  unitProfile: BackupUnitProfile | null;
  claimRecords: ClaimRecordInput[];
  repTransactions: RepTransactionInput[];
  ssoSubmissionsArchive?: BackupSsoArchiveItem[];
}

export interface ParsedJsonBackup {
  payload: RphstBackupPayload;
  summary: {
    exportedAt: string;
    unitCode: string;
    unitName: string;
    recordCount: number;
    txCount: number;
    totalClaimed: number;
    totalReceived: number;
    ssoArchiveCount: number;
  };
  warnings: string[];
}

function toClampNum(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(SCHEMA_LIMITS.MAX_NUM_VALUE, n);
}

function toSafeStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function toIsoDate(val: unknown): string | undefined {
  if (!val) return undefined;
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    try {
      return (val as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function buildJsonBackupPayload(params: {
  unitProfile: UnitProfile | null;
  claimRecords: ClaimRecord[];
  repTransactions: RepTransaction[];
  ssoSubmissions?: SsoSubmission[];
}): RphstBackupPayload {
  const { unitProfile, claimRecords, repTransactions, ssoSubmissions = [] } = params;

  const cleanUnit: BackupUnitProfile | null = unitProfile
    ? {
        unitCode: unitProfile.unitCode,
        unitName: unitProfile.unitName,
        districtName: unitProfile.districtName,
        templateVersion: unitProfile.templateVersion,
        ssoEndpointUrl: unitProfile.ssoEndpointUrl,
      }
    : null;

  const cleanRecords: ClaimRecordInput[] = [...claimRecords]
    .sort((a, b) => (a.seqNo || 0) - (b.seqNo || 0))
    .map((r) => ({
      seqNo: toClampNum(r.seqNo),
      reportPeriod: toSafeStr(r.reportPeriod, SCHEMA_LIMITS.REPORT_PERIOD_MAX),
      monthKey: SCHEMA_LIMITS.MONTH_KEY_REGEX.test(r.monthKey) ? r.monthKey : '2026-01',
      totalCases: toClampNum(r.totalCases),
      claimedAmount: toClampNum(r.claimedAmount),
      normalReceivedAmount: toClampNum(r.normalReceivedAmount),
      normalCompensatedCases: toClampNum(r.normalCompensatedCases),
      normalUncompensatedCases: toClampNum(r.normalUncompensatedCases),
      appealReceivedAmount: toClampNum(r.appealReceivedAmount),
      appealReceivedCases: toClampNum(r.appealReceivedCases),
      appealUncompensatedCases: toClampNum(r.appealUncompensatedCases),
      herbalAmount: toClampNum(r.herbalAmount),
      herbalCases: toClampNum(r.herbalCases),
      aeAmount: toClampNum(r.aeAmount),
      aeCases: toClampNum(r.aeCases),
      ppAmount: toClampNum(r.ppAmount),
      ppCases: toClampNum(r.ppCases),
      fsAmount: toClampNum(r.fsAmount),
      fsCases: toClampNum(r.fsCases),
      summaryAmount: toClampNum(r.summaryAmount),
      summaryCases: toClampNum(r.summaryCases),
      payableAmount: toClampNum(r.payableAmount),
      note: toSafeStr(r.note, SCHEMA_LIMITS.NOTE_MAX),
    }));

  const cleanTransactions: RepTransactionInput[] = repTransactions.map((tx) => ({
    reportPeriod: toSafeStr(tx.reportPeriod, SCHEMA_LIMITS.REPORT_PERIOD_MAX),
    repCode: toSafeStr(tx.repCode, 60),
    monthKey: SCHEMA_LIMITS.MONTH_KEY_REGEX.test(tx.monthKey) ? tx.monthKey : '2026-01',
    claimSection: tx.claimSection === 'appeal' ? 'appeal' : 'normal',
    seq: toClampNum(tx.seq),
    tranId: toSafeStr(tx.tranId, 40),
    hn: toSafeStr(tx.hn, 32),
    an: toSafeStr(tx.an, 32),
    pid: toSafeStr(tx.pid, 32),
    fullName: toSafeStr(tx.fullName, 150),
    visitDate: toSafeStr(tx.visitDate, 40),
    dischargeDate: toSafeStr(tx.dischargeDate, 40),
    mainInscl: toSafeStr(tx.mainInscl, 20),
    projCode: toSafeStr(tx.projCode, 40),
    htypeHcode: toSafeStr(tx.htypeHcode, 20),
    provHcode: toSafeStr(tx.provHcode, 20),
    hcode: toSafeStr(tx.hcode, 20),
    claimed: toClampNum(tx.claimed),
    op: toClampNum(tx.op),
    ipPaid: toClampNum(tx.ipPaid),
    hcTotal: toClampNum(tx.hcTotal),
    aeTotal: toClampNum(tx.aeTotal),
    pp: toClampNum(tx.pp),
    fs: toClampNum(tx.fs),
    otherPaid: toClampNum(tx.otherPaid),
    totalComp: toClampNum(tx.totalComp),
  }));

  const cleanArchive: BackupSsoArchiveItem[] = ssoSubmissions.map((s) => ({
    monthKey: s.monthKey,
    recordCount: toClampNum(s.recordCount),
    totalCases: toClampNum(s.totalCases),
    totalClaimedAmount: toClampNum(s.totalClaimedAmount),
    totalReceivedAmount: toClampNum(s.totalReceivedAmount),
    totalPayableAmount: toClampNum(s.totalPayableAmount),
    netBalance: Number(s.netBalance) || 0,
    status: s.status,
    createdAtIso: toIsoDate(s.createdAt),
  }));

  return {
    schema: 'rphst-paytrack-backup',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    unitProfile: cleanUnit,
    claimRecords: cleanRecords,
    repTransactions: cleanTransactions,
    ssoSubmissionsArchive: cleanArchive,
  };
}

export function downloadJsonBackup(params: {
  unitProfile: UnitProfile | null;
  claimRecords: ClaimRecord[];
  repTransactions: RepTransaction[];
  ssoSubmissions?: SsoSubmission[];
}): { filename: string; recordCount: number; txCount: number; byteSize: number } {
  const payload = buildJsonBackupPayload(params);
  const jsonText = JSON.stringify(payload, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8;' });

  const dateTag = new Date().toISOString().slice(0, 10);
  const safeCode = (params.unitProfile?.unitCode || 'RPHST').replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `สำรองข้อมูล_${safeCode}_V3_5367_${dateTag}.json`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return {
    filename,
    recordCount: payload.claimRecords.length,
    txCount: payload.repTransactions.length,
    byteSize: blob.size,
  };
}

export async function parseJsonBackupFile(file: File): Promise<ParsedJsonBackup> {
  if (!file) {
    throw new Error('ไม่พบไฟล์ที่เลือก');
  }
  if (file.size > 20 * 1024 * 1024) {
    throw new Error('ไฟล์สำรองข้อมูลมีขนาดใหญ่เกิน 20 MB');
  }

  const rawText = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('รูปแบบไฟล์ไม่ใช่ JSON ที่ถูกต้อง กรุณาตรวจสอบไฟล์สำรองข้อมูล (.json)');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('โครงสร้างไฟล์สำรองข้อมูลไม่ถูกต้อง');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== 'rphst-paytrack-backup') {
    throw new Error(
      'ไฟล์นี้ไม่ใช่ไฟล์สำรองของระบบรายงานพึงรับ-พึงจ่าย รพ.สต. (schema ไม่ตรงกัน)'
    );
  }

  if (!Array.isArray(obj.claimRecords)) {
    throw new Error('ไม่พบข้อมูลตารางงวด (claimRecords) ในไฟล์สำรองข้อมูล');
  }

  const warnings: string[] = [];

  // Validate & sanitize unitProfile
  let unitProfile: BackupUnitProfile | null = null;
  if (obj.unitProfile && typeof obj.unitProfile === 'object') {
    const up = obj.unitProfile as Record<string, unknown>;
    const rawCode = toSafeStr(up.unitCode, SCHEMA_LIMITS.UNIT_CODE_MAX);
    const cleanCode = SCHEMA_LIMITS.UNIT_CODE_REGEX.test(rawCode)
      ? rawCode
      : rawCode.replace(/[^a-zA-Z0-9_-]/g, '') || '05447';
    if (rawCode && cleanCode !== rawCode) {
      warnings.push(`ปรับรหัสหน่วยงานเป็น "${cleanCode}" เพื่อให้ตรงตามรูปแบบมาตรฐาน`);
    }
    unitProfile = {
      unitCode: cleanCode,
      unitName: toSafeStr(up.unitName, SCHEMA_LIMITS.UNIT_NAME_MAX) || 'รพ.สต.',
      districtName: toSafeStr(up.districtName, SCHEMA_LIMITS.DISTRICT_NAME_MAX),
      templateVersion:
        toSafeStr(up.templateVersion, SCHEMA_LIMITS.TEMPLATE_VERSION_MAX) || 'V.3 5367',
      ssoEndpointUrl: toSafeStr(up.ssoEndpointUrl, SCHEMA_LIMITS.SSO_URL_MAX),
    };
  }

  // Validate & sanitize claimRecords
  const claimRecords: ClaimRecordInput[] = [];
  obj.claimRecords.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const r = item as Record<string, unknown>;
    const rawMonth = toSafeStr(r.monthKey, 7);
    const monthKey = SCHEMA_LIMITS.MONTH_KEY_REGEX.test(rawMonth) ? rawMonth : '2026-01';
    if (rawMonth && monthKey !== rawMonth) {
      warnings.push(`รายการงวดที่ ${idx + 1} มี monthKey ไม่ถูกต้อง จึงปรับเป็น ${monthKey}`);
    }
    const reportPeriod =
      toSafeStr(r.reportPeriod, SCHEMA_LIMITS.REPORT_PERIOD_MAX) || `งวดที่ ${idx + 1}`;
    claimRecords.push({
      seqNo: toClampNum(r.seqNo) || idx + 1,
      reportPeriod,
      monthKey,
      totalCases: toClampNum(r.totalCases),
      claimedAmount: toClampNum(r.claimedAmount),
      normalReceivedAmount: toClampNum(r.normalReceivedAmount),
      normalCompensatedCases: toClampNum(r.normalCompensatedCases),
      normalUncompensatedCases: toClampNum(r.normalUncompensatedCases),
      appealReceivedAmount: toClampNum(r.appealReceivedAmount),
      appealReceivedCases: toClampNum(r.appealReceivedCases),
      appealUncompensatedCases: toClampNum(r.appealUncompensatedCases),
      herbalAmount: toClampNum(r.herbalAmount),
      herbalCases: toClampNum(r.herbalCases),
      aeAmount: toClampNum(r.aeAmount),
      aeCases: toClampNum(r.aeCases),
      ppAmount: toClampNum(r.ppAmount),
      ppCases: toClampNum(r.ppCases),
      fsAmount: toClampNum(r.fsAmount),
      fsCases: toClampNum(r.fsCases),
      summaryAmount: toClampNum(r.summaryAmount),
      summaryCases: toClampNum(r.summaryCases),
      payableAmount: toClampNum(r.payableAmount),
      note: toSafeStr(r.note, SCHEMA_LIMITS.NOTE_MAX),
    });
  });

  // Validate & sanitize repTransactions
  const repTransactions: RepTransactionInput[] = [];
  if (Array.isArray(obj.repTransactions)) {
    obj.repTransactions.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const t = item as Record<string, unknown>;
      const rawMonth = toSafeStr(t.monthKey, 7);
      const monthKey = SCHEMA_LIMITS.MONTH_KEY_REGEX.test(rawMonth) ? rawMonth : '2026-01';
      repTransactions.push({
        reportPeriod:
          toSafeStr(t.reportPeriod, SCHEMA_LIMITS.REPORT_PERIOD_MAX) || 'REP',
        repCode: toSafeStr(t.repCode, 60) || 'REP',
        monthKey,
        claimSection: t.claimSection === 'appeal' ? 'appeal' : 'normal',
        seq: toClampNum(t.seq) || idx + 1,
        tranId: toSafeStr(t.tranId, 40),
        hn: toSafeStr(t.hn, 32),
        an: toSafeStr(t.an, 32),
        pid: toSafeStr(t.pid, 32),
        fullName: toSafeStr(t.fullName, 150),
        visitDate: toSafeStr(t.visitDate, 40),
        dischargeDate: toSafeStr(t.dischargeDate, 40),
        mainInscl: toSafeStr(t.mainInscl, 20),
        projCode: toSafeStr(t.projCode, 40),
        htypeHcode: toSafeStr(t.htypeHcode, 20),
        provHcode: toSafeStr(t.provHcode, 20),
        hcode: toSafeStr(t.hcode, 20),
        claimed: toClampNum(t.claimed),
        op: toClampNum(t.op),
        ipPaid: toClampNum(t.ipPaid),
        hcTotal: toClampNum(t.hcTotal),
        aeTotal: toClampNum(t.aeTotal),
        pp: toClampNum(t.pp),
        fs: toClampNum(t.fs),
        otherPaid: toClampNum(t.otherPaid),
        totalComp: toClampNum(t.totalComp),
      });
    });
  }

  const ssoSubmissionsArchive = Array.isArray(obj.ssoSubmissionsArchive)
    ? (obj.ssoSubmissionsArchive as BackupSsoArchiveItem[])
    : [];

  if (claimRecords.length === 0 && !unitProfile && repTransactions.length === 0) {
    throw new Error('ไฟล์สำรองข้อมูลไม่มีรายการใด ๆ ที่สามารถนำกลับมาใช้ได้');
  }

  const fakeRecords: ClaimRecord[] = claimRecords.map((r, i) => ({
    ...r,
    id: `bak_${i}`,
    ownerUid: '',
    unitId: '',
    importBatchId: '',
  }));
  const totals = computeAggregateTotals(fakeRecords);

  const exportedAt =
    typeof obj.exportedAt === 'string' && obj.exportedAt ? obj.exportedAt : new Date().toISOString();

  return {
    payload: {
      schema: 'rphst-paytrack-backup',
      schemaVersion: 1,
      exportedAt,
      unitProfile,
      claimRecords,
      repTransactions,
      ssoSubmissionsArchive,
    },
    summary: {
      exportedAt,
      unitCode: unitProfile?.unitCode || '-',
      unitName: unitProfile?.unitName || '-',
      recordCount: claimRecords.length,
      txCount: repTransactions.length,
      totalClaimed: totals.claimedAmount,
      totalReceived: totals.summaryAmount,
      ssoArchiveCount: ssoSubmissionsArchive.length,
    },
    warnings,
  };
}
