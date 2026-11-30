import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Building2,
  CheckCircle2,
  Download,
  FileCheck2,
  FileSpreadsheet,
  HeartPulse,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ClaimRecord,
  ClaimRecordInput,
  computeAggregateTotals,
  computeDistrictUnitSummaries,
  computeMonthlySummaries,
  DistrictClaimRecord,
  DistrictFileFormat,
  DistrictImportFile,
  DmisRepRecord,
  DmisRepRecordInput,
  formatMonthKeyThai,
  SCHEMA_LIMITS,
  UnitProfile,
} from '../types/report';
import {
  analyzeDistrictUpload,
  computeRecordsSummaryForAudit,
  DistrictOverlapPolicy,
  downloadDistrictOverviewCsv,
  isMatchingDistrictPeriod,
  ParsedDistrictFileCandidate,
  parseDistrictReportFile,
  sanitizeUnitCode,
} from '../utils/districtImport';
import { KnownFacilityOption } from './DmisImportModal';
import { DmisReportView } from './DmisReportView';

interface SsoDistrictOverviewViewProps {
  unitProfile: UnitProfile | null;
  districtFiles: DistrictImportFile[];
  districtRecords: DistrictClaimRecord[];
  dmisRepRecords: DmisRepRecord[];
  onImportDistrictFile: (params: {
    fileHash: string;
    fileName: string;
    fileFormat: DistrictFileFormat;
    fileSizeBytes: number;
    unitCode: string;
    unitName: string;
    districtName: string;
    recordsToImport: ClaimRecordInput[];
    totalFileRecordCount: number;
    deleteExistingRecordIds: string[];
    skippedRecordCount: number;
  }) => Promise<void>;
  onDeleteFileBatch: (fileId: string) => Promise<void>;
  onDeleteUnit: (unitCode: string) => Promise<void>;
  onClearAllDistrict: () => Promise<void>;
  onLoadSampleDistrict: () => Promise<void>;
  onImportDmis: (params: {
    recordsToCreate: DmisRepRecordInput[];
    recordsToOverwrite: { existingId: string; data: DmisRepRecordInput }[];
  }) => Promise<void>;
  onDeleteDmisRecord: (recordId: string) => Promise<void>;
  onDeleteDmisByRepNo: (repNo: string) => Promise<void>;
  onDeleteDmisByFacility: (facilityCode: string) => Promise<void>;
  onClearAllDmis: () => Promise<void>;
  onLoadSampleDmis: () => Promise<void>;
  onNotify?: (msg: string) => void;
}

function fmtMoney(n: number): string {
  return n.toLocaleString('th-TH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('th-TH');
}

function fmtAxisBaht(val: number): string {
  if (val === 0) return '฿0';
  if (val >= 1_000_000) return `฿${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `฿${(val / 1_000).toFixed(0)}k`;
  return `฿${Math.round(val).toLocaleString('th-TH')}`;
}

function fmtDateTime(val: unknown): string {
  if (!val) return '-';
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    return (val as { toDate: () => Date }).toDate().toLocaleString('th-TH');
  }
  return String(val);
}

interface StagedDistrictFile extends ParsedDistrictFileCandidate {
  overlapPolicy: DistrictOverlapPolicy;
}

export const SsoDistrictOverviewView: React.FC<SsoDistrictOverviewViewProps> = ({
  unitProfile,
  districtFiles,
  districtRecords,
  dmisRepRecords,
  onImportDistrictFile,
  onDeleteFileBatch,
  onDeleteUnit,
  onClearAllDistrict,
  onLoadSampleDistrict,
  onImportDmis,
  onDeleteDmisRecord,
  onDeleteDmisByRepNo,
  onDeleteDmisByFacility,
  onClearAllDmis,
  onLoadSampleDmis,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [districtWorkspace, setDistrictWorkspace] = useState<'v3' | 'dmis'>('v3');
  const [stagedFiles, setStagedFiles] = useState<StagedDistrictFile[]>([]);
  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);

  const [selectedMonth, setSelectedMonth] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedUnitCode, setSelectedUnitCode] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmDeleteUnit, setConfirmDeleteUnit] = useState<string | null>(null);
  const [confirmDeleteFileId, setConfirmDeleteFileId] = useState<string | null>(null);

  const districtLabel = unitProfile?.districtName || 'สสอ. (ภาพรวมระดับอำเภอ)';

  const knownFacilities = useMemo<KnownFacilityOption[]>(() => {
    const map = new Map<string, KnownFacilityOption>();
    if (unitProfile?.unitCode) {
      map.set(unitProfile.unitCode, {
        code: unitProfile.unitCode,
        name: unitProfile.unitName || `รพ.สต. ${unitProfile.unitCode}`,
      });
    }
    for (const f of districtFiles) {
      if (f.unitCode && !map.has(f.unitCode)) {
        map.set(f.unitCode, {
          code: f.unitCode,
          name: f.unitName || `รพ.สต. ${f.unitCode}`,
        });
      }
    }
    for (const r of districtRecords) {
      if (r.sourceUnitCode && !map.has(r.sourceUnitCode)) {
        map.set(r.sourceUnitCode, {
          code: r.sourceUnitCode,
          name: r.sourceUnitName || `รพ.สต. ${r.sourceUnitCode}`,
        });
      }
    }
    for (const d of dmisRepRecords) {
      if (d.facilityCode && !map.has(d.facilityCode)) {
        map.set(d.facilityCode, {
          code: d.facilityCode,
          name: d.facilityName || `รพ.สต. ${d.facilityCode}`,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
  }, [unitProfile, districtFiles, districtRecords, dmisRepRecords]);

  const dmisFacilityCount = useMemo(() => {
    const set = new Set<string>();
    for (const r of dmisRepRecords) {
      set.add(r.facilityCode || unitProfile?.unitCode || 'UNSPECIFIED');
    }
    return set.size;
  }, [dmisRepRecords, unitProfile?.unitCode]);

  // Analyze staged files for exact SHA-256 duplicates & period overlaps
  const stagedAnalyses = useMemo(() => {
    return stagedFiles.map((cand, idx) =>
      analyzeDistrictUpload(
        cand,
        districtFiles,
        districtRecords,
        stagedFiles.slice(0, idx)
      )
    );
  }, [stagedFiles, districtFiles, districtRecords]);

  const validImportableCount = useMemo(() => {
    return stagedFiles.filter((cand, idx) => {
      const a = stagedAnalyses[idx];
      if (!a) return false;
      if (a.exactFileMatch || a.exactBatchMatchFileName) return false;
      if (!sanitizeUnitCode(cand.unitCode)) return false;
      if (cand.overlapPolicy === 'skip_overlapping' && a.newNonOverlappingCount === 0) {
        return false;
      }
      return true;
    }).length;
  }, [stagedFiles, stagedAnalyses]);

  const blockedDuplicateCount = useMemo(() => {
    return stagedAnalyses.filter(
      (a) => Boolean(a.exactFileMatch) || Boolean(a.exactBatchMatchFileName)
    ).length;
  }, [stagedAnalyses]);

  // Available months across all district records
  const availableMonths = useMemo(() => {
    const pseudo: ClaimRecord[] = districtRecords.map((r) => ({
      ...r,
      importBatchId: r.sourceFileId,
    }));
    return computeMonthlySummaries(pseudo);
  }, [districtRecords]);

  // Scoped records by selected month
  const scopedRecords = useMemo(() => {
    if (selectedMonth === 'ALL') return districtRecords;
    return districtRecords.filter((r) => r.monthKey === selectedMonth);
  }, [districtRecords, selectedMonth]);

  const districtTotals = useMemo(() => {
    const pseudo: ClaimRecord[] = scopedRecords.map((r) => ({
      ...r,
      importBatchId: r.sourceFileId,
    }));
    return computeAggregateTotals(pseudo);
  }, [scopedRecords]);

  const unitSummaries = useMemo(
    () => computeDistrictUnitSummaries(scopedRecords, districtFiles),
    [scopedRecords, districtFiles]
  );

  const filteredUnitSummaries = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return unitSummaries;
    return unitSummaries.filter(
      (u) =>
        u.unitCode.toLowerCase().includes(q) ||
        u.unitName.toLowerCase().includes(q) ||
        u.districtName.toLowerCase().includes(q)
    );
  }, [unitSummaries, searchTerm]);

  const unitBarChartData = useMemo(() => {
    return unitSummaries.map((u) => ({
      unitLabel: `${u.unitCode} ${u.unitName.replace(/^รพ\.สต\.\s*/, '').slice(0, 14)}`,
      fullName: `${u.unitCode} · ${u.unitName}`,
      พึงรับ: Number(u.claimedAmount.toFixed(2)),
      ชดเชยจริง: Number(u.summaryAmount.toFixed(2)),
      พึงจ่าย: Number(u.payableAmount.toFixed(2)),
      recoveryPct: u.recoveryRatePct,
    }));
  }, [unitSummaries]);

  const monthlyTrendData = useMemo(() => {
    return availableMonths.map((m) => ({
      monthLabel: m.monthLabelTh,
      พึงรับ: Number(m.claimedAmount.toFixed(2)),
      ชดเชยจริง: Number(m.summaryAmount.toFixed(2)),
      พึงจ่าย: Number(m.payableAmount.toFixed(2)),
    }));
  }, [availableMonths]);

  const inspectedUnitRecords = useMemo(() => {
    if (!selectedUnitCode) return [];
    return scopedRecords.filter((r) => r.sourceUnitCode === selectedUnitCode);
  }, [scopedRecords, selectedUnitCode]);

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setParseErrors([]);
    const errors: string[] = [];
    const added: StagedDistrictFile[] = [];

    for (const file of Array.from(fileList)) {
      try {
        const parsed = await parseDistrictReportFile(
          file,
          unitProfile?.districtName || 'สสอ.'
        );
        added.push({
          ...parsed,
          overlapPolicy: 'replace_overlapping',
        });
      } catch (err) {
        errors.push(
          err instanceof Error ? err.message : `ไม่สามารถอ่านไฟล์ "${file.name}" ได้`
        );
      }
    }

    if (errors.length > 0) {
      setParseErrors(errors);
    }
    if (added.length > 0) {
      setStagedFiles((prev) => [...prev, ...added]);
    }
  };

  const updateStagedFile = (
    tempId: string,
    patch: Partial<Pick<StagedDistrictFile, 'unitCode' | 'unitName' | 'overlapPolicy'>>
  ) => {
    setStagedFiles((prev) =>
      prev.map((item) => (item.tempId === tempId ? { ...item, ...patch } : item))
    );
  };

  const removeStagedFile = (tempId: string) => {
    setStagedFiles((prev) => prev.filter((item) => item.tempId !== tempId));
  };

  const handleConfirmImportAll = async () => {
    if (validImportableCount === 0 || importing) return;
    setImporting(true);
    setParseErrors([]);
    const errors: string[] = [];
    let importedFilesCount = 0;
    let totalRowsImported = 0;

    try {
      for (let idx = 0; idx < stagedFiles.length; idx++) {
        const cand = stagedFiles[idx];
        const analysis = analyzeDistrictUpload(
          cand,
          districtFiles,
          districtRecords,
          stagedFiles.slice(0, idx)
        );

        // Strictly prohibit exact duplicate files
        if (analysis.exactFileMatch || analysis.exactBatchMatchFileName) {
          continue;
        }

        const cleanCode = sanitizeUnitCode(cand.unitCode);
        if (!cleanCode) {
          errors.push(`กรุณาระบุรหัส รพ.สต. (HCODE) สำหรับไฟล์ "${cand.fileName}"`);
          continue;
        }

        const internalDupSet = new Set(analysis.internalDupRowIndices);
        const overlapIdxSet = new Set(analysis.overlappingRowIndices);

        let recordsToImport: ClaimRecordInput[];
        let deleteIds: string[] = [];
        let skippedCount = analysis.internalDupRowIndices.length;

        if (cand.overlapPolicy === 'skip_overlapping') {
          recordsToImport = cand.records.filter(
            (_, rIdx) => !internalDupSet.has(rIdx) && !overlapIdxSet.has(rIdx)
          );
          skippedCount += analysis.overlappingRowIndices.length;
        } else {
          // replace_overlapping: keep non-internal-dup rows & atomically delete matching old DB rows
          recordsToImport = cand.records.filter((_, rIdx) => !internalDupSet.has(rIdx));
          const unitDbRecords = districtRecords.filter(
            (r) => sanitizeUnitCode(r.sourceUnitCode) === cleanCode
          );
          const delIdSet = new Set<string>();
          for (const rec of recordsToImport) {
            for (const dbRec of unitDbRecords) {
              if (isMatchingDistrictPeriod(rec, dbRec)) {
                delIdSet.add(dbRec.id);
              }
            }
          }
          deleteIds = Array.from(delIdSet);
        }

        if (recordsToImport.length === 0) {
          continue;
        }

        await onImportDistrictFile({
          fileHash: cand.fileHash,
          fileName: cand.fileName,
          fileFormat: cand.fileFormat,
          fileSizeBytes: cand.fileSizeBytes,
          unitCode: cleanCode,
          unitName: cand.unitName.trim() || `รพ.สต. ${cleanCode}`,
          districtName: cand.districtName || unitProfile?.districtName || 'สสอ.',
          recordsToImport,
          totalFileRecordCount: cand.records.length,
          deleteExistingRecordIds: deleteIds,
          skippedRecordCount: skippedCount,
        });

        importedFilesCount += 1;
        totalRowsImported += recordsToImport.length;
      }

      if (errors.length > 0) {
        setParseErrors(errors);
      }

      if (importedFilesCount > 0) {
        setStagedFiles([]);
        onNotify?.(
          `นำเข้าข้อมูลฝั่ง สสอ. สำเร็จ ${importedFilesCount} ไฟล์ (${totalRowsImported} งวด)`
        );
      }
    } catch (err) {
      setParseErrors([
        err instanceof Error ? err.message : 'เกิดข้อผิดพลาดระหว่างบันทึกข้อมูลระดับอำเภอ',
      ]);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* District Workspace Switcher: V.3 5367 vs Seamless For DMIS (strictly isolated) */}
      <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 p-1 bg-slate-100 border border-slate-200 rounded-lg">
          <button
            type="button"
            onClick={() => setDistrictWorkspace('v3')}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              districtWorkspace === 'v3'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Building2 className="w-3.5 h-3.5 text-teal-700" />
            ภาพรวม V.3 5367 ({unitSummaries.length} รพ.สต.)
          </button>
          <button
            type="button"
            onClick={() => setDistrictWorkspace('dmis')}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              districtWorkspace === 'dmis'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <HeartPulse className="w-3.5 h-3.5 text-teal-700" />
            โรคเฉพาะ DMIS / KTB แยกรายสถานบริการ ({dmisFacilityCount} แห่ง · {dmisRepRecords.length} รายการ)
          </button>
        </div>

        <span className="text-xs text-slate-500">
          ยอดรวม V.3 5367 และ Seamless For DMIS แยกฐานข้อมูลอิสระต่อกัน
        </span>
      </div>

      {districtWorkspace === 'dmis' ? (
        <DmisReportView
          unitProfile={unitProfile}
          records={dmisRepRecords}
          knownFacilities={knownFacilities}
          onImportDmis={onImportDmis}
          onDeleteRecord={onDeleteDmisRecord}
          onDeleteByRepNo={onDeleteDmisByRepNo}
          onDeleteByFacility={onDeleteDmisByFacility}
          onClearAll={onClearAllDmis}
          onLoadSample={onLoadSampleDmis}
          onNotify={onNotify}
        />
      ) : (
        <>
          {/* Header & Top Actions */}
          <div className="flex flex-wrap items-start justify-between gap-4 bg-white border border-slate-200 rounded-xl p-6">
        <div>
          <div className="flex items-center gap-2">
            <Building2 className="w-5 h-5 text-teal-700 shrink-0" />
            <h2 className="text-lg font-semibold text-slate-900">
              ระบบรวมรายงานระดับอำเภอ — {districtLabel}
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            รับไฟล์รายงานที่ส่งออกจากแต่ละ รพ.สต. (.json, .csv V.3 5367, .xlsx) เพื่อสรุปภาพรวมอำเภอพร้อมตรวจสอบและห้ามนำเข้าไฟล์ซ้ำด้วย SHA-256
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {districtRecords.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const name = downloadDistrictOverviewCsv(
                  districtLabel,
                  scopedRecords,
                  districtFiles
                );
                onNotify?.(`ส่งออกไฟล์สรุปภาพรวมอำเภอ "${name}" เรียบร้อยแล้ว`);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              ส่งออกสรุปภาพรวมอำเภอ (.csv)
            </button>
          )}

          {districtFiles.length === 0 && (
            <button
              type="button"
              disabled={loadingSample}
              onClick={async () => {
                setLoadingSample(true);
                try {
                  await onLoadSampleDistrict();
                  onNotify?.('โหลดข้อมูลตัวอย่าง 4 รพ.สต. ในอำเภอเรียบร้อยแล้ว');
                } finally {
                  setLoadingSample(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-teal-700" />
              {loadingSample ? 'กำลังโหลดตัวอย่าง...' : 'ทดลองโหลดข้อมูล 4 รพ.สต.'}
            </button>
          )}

          {districtFiles.length > 0 &&
            (confirmClearAll ? (
              <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5 text-xs">
                <span className="text-red-800 font-medium">ยืนยันล้างข้อมูลอำเภอทั้งหมด?</span>
                <button
                  type="button"
                  onClick={async () => {
                    await onClearAllDistrict();
                    setConfirmClearAll(false);
                    setSelectedUnitCode(null);
                    onNotify?.('ล้างข้อมูลภาพรวมอำเภอเรียบร้อยแล้ว');
                  }}
                  className="px-2 py-0.5 font-semibold text-white bg-red-600 hover:bg-red-700 rounded"
                >
                  ยืนยัน
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="px-2 py-0.5 text-slate-600 hover:text-slate-900"
                >
                  ยกเลิก
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                ล้างข้อมูลอำเภอ
              </button>
            ))}
        </div>
      </div>

      {/* Multi-File Receiver & Duplicate Prevention Dropzone */}
      <section
        aria-label="นำเข้าไฟล์จากแต่ละ รพ.สต."
        className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              นำเข้าไฟล์รายงานจาก รพ.สต. (รองรับเลือกหลายไฟล์พร้อมกัน)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              รองรับไฟล์สำรอง <span className="font-mono-nums">.json</span> · ไฟล์ส่งออก V.3 5367 / สรุปรายเดือน{' '}
              <span className="font-mono-nums">.csv</span> · ไฟล์รายงาน <span className="font-mono-nums">.xlsx / .xls</span>
            </p>
          </div>
          <span className="text-xs text-slate-500 font-mono-nums">
            รับแล้ว {districtFiles.length} ไฟล์ · {unitSummaries.length} หน่วยบริการ
          </span>
        </div>

        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFilesSelected(e.dataTransfer.files);
          }}
          className="border-2 border-dashed border-slate-300 rounded-xl p-6 text-center bg-slate-50/70"
        >
          <Upload className="w-7 h-7 text-teal-700 mx-auto mb-2" />
          <p className="text-sm font-medium text-slate-800 mb-1">
            ลากไฟล์ที่ส่งออกจากแต่ละ รพ.สต. มาวางที่นี่ หรือเลือกหลายไฟล์พร้อมกัน
          </p>
          <p className="text-xs text-slate-500 mb-4">
            ระบบจะตรวจสอบแฮช SHA-256 เพื่อห้ามนำเข้าไฟล์เดิมซ้ำ และตรวจสอบเลขงวดซ้ำแยกตามรหัส รพ.สต.
          </p>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".json,.csv,.xlsx,.xls"
            className="hidden"
            onChange={(e) => {
              handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            เลือกไฟล์จาก รพ.สต. (.json / .csv / .xlsx)
          </button>
        </div>

        {parseErrors.length > 0 && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-xs text-red-800 space-y-1">
            {parseErrors.map((err, i) => (
              <div key={i} className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{err}</span>
              </div>
            ))}
          </div>
        )}

        {/* Staged Files Queue & Duplicate Verification */}
        {stagedFiles.length > 0 && (
          <div className="space-y-3 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-slate-900">
                ตรวจสอบความถูกต้องและไฟล์ซ้ำก่อนบันทึก ({stagedFiles.length} ไฟล์)
              </h4>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setStagedFiles([])}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  ล้างรายการรอตรวจ
                </button>
              </div>
            </div>

            {blockedDuplicateCount > 0 && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-900"
              >
                <Ban className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">
                    ระบบปฏิเสธการนำเข้าไฟล์ซ้ำ {blockedDuplicateCount} ไฟล์:
                  </span>{' '}
                  พบไฟล์ที่มีลายนิ้วมือข้อมูล (SHA-256) ตรงกับไฟล์ที่นำเข้าแล้ว ห้ามนำเข้าซ้ำเด็ดขาดเพื่อป้องกันยอดเงินอำเภอซ้ำซ้อน
                </div>
              </div>
            )}

            <div className="border border-slate-200 rounded-lg divide-y divide-slate-200">
              {stagedFiles.map((cand, idx) => {
                const analysis = stagedAnalyses[idx];
                const isExactDup = Boolean(
                  analysis?.exactFileMatch || analysis?.exactBatchMatchFileName
                );
                const hasPeriodOverlap = (analysis?.overlappingRowIndices.length ?? 0) > 0;
                const totals = computeRecordsSummaryForAudit(cand.records);

                return (
                  <div
                    key={cand.tempId}
                    className={`p-4 space-y-3 ${isExactDup ? 'bg-red-50/50' : 'bg-white'}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-slate-900 break-all">
                            {cand.fileName}
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="font-mono-nums uppercase text-slate-600">
                            {cand.fileFormat}
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="font-mono-nums text-slate-600">
                            {cand.records.length} งวด
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="font-mono-nums text-slate-600">
                            พึงรับ ฿{fmtMoney(totals.totalClaimed)} / ชดเชย ฿
                            {fmtMoney(totals.totalReceived)}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono-nums">
                          SHA-256: {cand.fileHash.slice(0, 16)}...
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        {isExactDup ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700">
                            <Ban className="w-3.5 h-3.5" />
                            ห้ามนำเข้าซ้ำ (ไฟล์ซ้ำ)
                          </span>
                        ) : hasPeriodOverlap ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            พบงวดซ้ำ {analysis.overlappingRowIndices.length} งวด
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                            <FileCheck2 className="w-3.5 h-3.5" />
                            พร้อมนำเข้า
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => removeStagedFile(cand.tempId)}
                          aria-label={`ลบ ${cand.fileName} ออกจากคิว`}
                          className="p-1 text-slate-400 hover:text-slate-700 rounded"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {isExactDup ? (
                      <div className="text-xs text-red-800 bg-red-100/70 rounded-md p-2.5">
                        {analysis.exactFileMatch ? (
                          <>
                            ไฟล์นี้ตรงกับไฟล์ที่นำเข้าแล้วเมื่อ{' '}
                            <strong className="font-mono-nums">
                              {fmtDateTime(analysis.exactFileMatch.createdAt)}
                            </strong>{' '}
                            (ไฟล์เดิม: {analysis.exactFileMatch.fileName} · รพ.สต.{' '}
                            {analysis.exactFileMatch.unitCode} {analysis.exactFileMatch.unitName})
                          </>
                        ) : (
                          <>
                            ไฟล์นี้ซ้ำกับไฟล์ &quot;{analysis.exactBatchMatchFileName}&quot; ที่เลือกไว้ในรอบเดียวกัน
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                        <div className="md:col-span-3">
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            รหัส รพ.สต. (HCODE)
                          </label>
                          <input
                            type="text"
                            value={cand.unitCode}
                            onChange={(e) =>
                              updateStagedFile(cand.tempId, { unitCode: e.target.value })
                            }
                            maxLength={SCHEMA_LIMITS.UNIT_CODE_MAX}
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md font-mono-nums"
                          />
                        </div>
                        <div className="md:col-span-5">
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            ชื่อหน่วยบริการ รพ.สต.
                            {!cand.unitInfoDetected && (
                              <span className="text-amber-700 ml-1">
                                (ไม่พบในไฟล์ — กรุณาตรวจสอบ)
                              </span>
                            )}
                          </label>
                          <input
                            type="text"
                            value={cand.unitName}
                            onChange={(e) =>
                              updateStagedFile(cand.tempId, { unitName: e.target.value })
                            }
                            maxLength={SCHEMA_LIMITS.UNIT_NAME_MAX}
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                          />
                        </div>
                        <div className="md:col-span-4 text-[11px] text-slate-600">
                          {hasPeriodOverlap ? (
                            <div className="bg-amber-50 border border-amber-200 rounded-md p-2 space-y-1">
                              <div className="font-semibold text-amber-900">
                                พบเลขงวดตรงกับข้อมูลเดิมของ {cand.unitCode}:{' '}
                                {analysis.overlappingPeriodLabels.slice(0, 3).join(', ')}
                                {analysis.overlappingPeriodLabels.length > 3 ? '...' : ''}
                              </div>
                              <div className="flex flex-col gap-1">
                                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                  <input
                                    type="radio"
                                    name={`policy_${cand.tempId}`}
                                    checked={cand.overlapPolicy === 'replace_overlapping'}
                                    onChange={() =>
                                      updateStagedFile(cand.tempId, {
                                        overlapPolicy: 'replace_overlapping',
                                      })
                                    }
                                    className="text-teal-700"
                                  />
                                  <span>เขียนทับงวดที่ซ้ำของ รพ.สต. นี้ (อัปเดตแก้ไข)</span>
                                </label>
                                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                  <input
                                    type="radio"
                                    name={`policy_${cand.tempId}`}
                                    checked={cand.overlapPolicy === 'skip_overlapping'}
                                    onChange={() =>
                                      updateStagedFile(cand.tempId, {
                                        overlapPolicy: 'skip_overlapping',
                                      })
                                    }
                                    className="text-teal-700"
                                  />
                                  <span>
                                    ข้ามงวดซ้ำ (นำเข้าเฉพาะงวดใหม่ {analysis.newNonOverlappingCount} งวด)
                                  </span>
                                </label>
                              </div>
                            </div>
                          ) : (
                            <div className="text-emerald-700 font-medium py-1.5">
                              ไม่พบงวดซ้ำกับข้อมูลเดิมของรหัส {cand.unitCode}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-xs text-slate-500">
                ผ่านการตรวจสอบพร้อมนำเข้า{' '}
                <strong className="font-mono-nums text-slate-900">{validImportableCount}</strong> ไฟล์
                {blockedDuplicateCount > 0 &&
                  ` · ถูกบล็อกเพราะไฟล์ซ้ำ ${blockedDuplicateCount} ไฟล์`}
              </div>

              <button
                type="button"
                disabled={validImportableCount === 0 || importing}
                onClick={handleConfirmImportAll}
                className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="w-4 h-4" />
                {importing
                  ? 'กำลังบันทึกเข้าฐานข้อมูลอำเภอ...'
                  : `ยืนยันนำเข้าข้อมูลอำเภอ (${validImportableCount} ไฟล์)`}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* District Overview Analytics */}
      {districtRecords.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <Building2 className="w-8 h-8 text-teal-700 mx-auto" />
          <h3 className="text-base font-semibold text-slate-900">
            ยังไม่มีข้อมูลรพ.สต. ในภาพรวมอำเภอ
          </h3>
          <p className="text-xs text-slate-500 max-w-lg mx-auto leading-relaxed">
            นำเข้าไฟล์ .json, .csv หรือ .xlsx จากแต่ละ รพ.สต. ด้านบนเพื่อเริ่มสร้างภาพรวมทั้งอำเภอ
            หรือกด &quot;ทดลองโหลดข้อมูล 4 รพ.สต.&quot; เพื่อดูตัวอย่างการวิเคราะห์และทดสอบระบบป้องกันไฟล์ซ้ำ
          </p>
        </div>
      ) : (
        <>
          {/* Filter Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-600">ขอบเขตเดือน:</span>
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg overflow-x-auto max-w-full">
                <button
                  type="button"
                  onClick={() => setSelectedMonth('ALL')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    selectedMonth === 'ALL'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  ทุกเดือนรวมกัน ({districtRecords.length} งวด)
                </button>
                {availableMonths.map((m) => (
                  <button
                    key={m.monthKey}
                    type="button"
                    onClick={() => setSelectedMonth(m.monthKey)}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      selectedMonth === m.monthKey
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {m.monthLabelTh}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative min-w-[230px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="ค้นหารหัสหรือชื่อ รพ.สต...."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              />
            </div>
          </div>

          {/* 4-Column District Summary KPIs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500 mb-2">
                หน่วยบริการ รพ.สต. ที่รายงาน
              </div>
              <div className="text-2xl font-semibold text-slate-900 font-mono-nums">
                {fmtInt(unitSummaries.length)} แห่ง
              </div>
              <div className="text-xs text-slate-500 mt-2 font-mono-nums">
                {fmtInt(districtTotals.recordCount)} งวด · {fmtInt(districtFiles.length)} ไฟล์นำเข้า
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500 mb-2">
                ยอดพึงรับรวมทั้งอำเภอ (Claimed)
              </div>
              <div className="text-2xl font-semibold text-sky-700 font-mono-nums">
                ฿{fmtMoney(districtTotals.claimedAmount)}
              </div>
              <div className="text-xs text-slate-500 mt-2 font-mono-nums">
                เคสทั้งหมด {fmtInt(districtTotals.totalCases)} เคส
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500 mb-2">
                ยอดชดเชยจริงรวมทั้งอำเภอ
              </div>
              <div className="text-2xl font-semibold text-emerald-700 font-mono-nums">
                ฿{fmtMoney(districtTotals.summaryAmount)}
              </div>
              <div className="text-xs text-slate-500 mt-2 font-mono-nums">
                Recovery Rate เฉลี่ยอำเภอ{' '}
                <span className="font-semibold text-emerald-700">
                  {districtTotals.compensationRatePct.toFixed(1)}%
                </span>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500 mb-2">
                คงเหลือสุทธิระดับอำเภอ (รับ - จ่าย)
              </div>
              <div
                className={`text-2xl font-semibold font-mono-nums ${
                  districtTotals.netBalance >= 0 ? 'text-teal-700' : 'text-red-600'
                }`}
              >
                {districtTotals.netBalance >= 0 ? '฿' : '-฿'}
                {fmtMoney(Math.abs(districtTotals.netBalance))}
              </div>
              <div className="text-xs text-slate-500 mt-2 font-mono-nums">
                ยอดพึงจ่ายรวม ฿{fmtMoney(districtTotals.payableAmount)}
              </div>
            </div>
          </div>

          {/* Recharts District Charts */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            {/* BarChart comparing RPHST units */}
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  เปรียบเทียบยอดพึงรับ ชดเชยจริง และพึงจ่าย ราย รพ.สต.
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  แสดงสัดส่วนผลการเรียกเก็บและการได้รับชดเชยของแต่ละหน่วยบริการในอำเภอ
                </p>
              </div>
              <div className="w-full h-[290px] min-w-0">
                <ResponsiveContainer width="100%" height={290}>
                  <BarChart data={unitBarChartData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis
                      dataKey="unitLabel"
                      tick={{ fontSize: 11, fill: '#475569' }}
                      axisLine={{ stroke: '#cbd5e1' }}
                      tickLine={false}
                    />
                    <YAxis
                      tickFormatter={fmtAxisBaht}
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                      width={62}
                    />
                    <Tooltip
                      formatter={(value) => `฿${fmtMoney(Number(value ?? 0))}`}
                      contentStyle={{
                        fontSize: '12px',
                        borderRadius: '8px',
                        borderColor: '#e2e8f0',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar dataKey="พึงรับ" fill="#0369a1" radius={[4, 4, 0, 0]} maxBarSize={28} />
                    <Bar dataKey="ชดเชยจริง" fill="#059669" radius={[4, 4, 0, 0]} maxBarSize={28} />
                    <Bar dataKey="พึงจ่าย" fill="#d97706" radius={[4, 4, 0, 0]} maxBarSize={28} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* LineChart monthly trend across district */}
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  แนวโน้มภาพรวมพึงรับ-พึงจ่ายทั้งอำเภอรายเดือน
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  ยอดรวมทุก รพ.สต. ในอำเภอจำแนกตามเดือนอ้างอิง V.3 5367
                </p>
              </div>
              <div className="w-full h-[290px] min-w-0">
                <ResponsiveContainer width="100%" height={290}>
                  <LineChart data={monthlyTrendData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis
                      dataKey="monthLabel"
                      tick={{ fontSize: 11, fill: '#475569' }}
                      axisLine={{ stroke: '#cbd5e1' }}
                      tickLine={false}
                    />
                    <YAxis
                      tickFormatter={fmtAxisBaht}
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                      width={62}
                    />
                    <Tooltip
                      formatter={(value) => `฿${fmtMoney(Number(value ?? 0))}`}
                      contentStyle={{
                        fontSize: '12px',
                        borderRadius: '8px',
                        borderColor: '#e2e8f0',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Line
                      type="monotone"
                      dataKey="พึงรับ"
                      stroke="#0369a1"
                      strokeWidth={2.5}
                      dot={{ r: 4 }}
                    />
                    <Line
                      type="monotone"
                      dataKey="ชดเชยจริง"
                      stroke="#059669"
                      strokeWidth={2.5}
                      dot={{ r: 4 }}
                    />
                    <Line
                      type="monotone"
                      dataKey="พึงจ่าย"
                      stroke="#d97706"
                      strokeWidth={2}
                      strokeDasharray="4 4"
                      dot={{ r: 3 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Per-Unit Comparison Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  ตารางเปรียบเทียบผลงานรายหน่วยบริการ รพ.สต.
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  คลิกชื่อ รพ.สต. เพื่อดูรายการงวดรายเดือนของหน่วยนั้น
                </p>
              </div>
              <span className="text-xs text-slate-500 font-mono-nums">
                แสดง {filteredUnitSummaries.length} จาก {unitSummaries.length} หน่วย
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 text-left font-semibold">รหัส HCODE</th>
                    <th className="px-4 py-3 text-left font-semibold">ชื่อหน่วยบริการ รพ.สต.</th>
                    <th className="px-4 py-3 text-center font-semibold">เดือนล่าสุด</th>
                    <th className="px-4 py-3 text-right font-semibold">งวด / เคส</th>
                    <th className="px-4 py-3 text-right font-semibold">ยอดเรียกเก็บ</th>
                    <th className="px-4 py-3 text-right font-semibold">ชดเชยจริง (V.3)</th>
                    <th className="px-4 py-3 text-right font-semibold">Recovery %</th>
                    <th className="px-4 py-3 text-right font-semibold">พึงจ่าย</th>
                    <th className="px-4 py-3 text-right font-semibold">คงเหลือสุทธิ</th>
                    <th className="px-4 py-3 text-center font-semibold">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredUnitSummaries.map((u) => {
                    const isSelected = selectedUnitCode === u.unitCode;
                    return (
                      <tr
                        key={u.unitCode}
                        className={isSelected ? 'bg-teal-50/60' : 'hover:bg-slate-50'}
                      >
                        <td className="px-4 py-3 font-mono-nums font-semibold text-teal-800">
                          {u.unitCode}
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedUnitCode((prev) =>
                                prev === u.unitCode ? null : u.unitCode
                              )
                            }
                            className="text-left hover:text-teal-700 hover:underline"
                          >
                            {u.unitName}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-center font-mono-nums text-slate-600">
                          {u.latestMonthLabelTh}
                        </td>
                        <td className="px-4 py-3 text-right font-mono-nums">
                          {u.recordCount} / {fmtInt(u.totalCases)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono-nums">
                          ฿{fmtMoney(u.claimedAmount)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono-nums font-semibold text-emerald-700">
                          ฿{fmtMoney(u.summaryAmount)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono-nums">
                          <span
                            className={`font-semibold ${
                              u.recoveryRatePct >= 85
                                ? 'text-emerald-700'
                                : u.recoveryRatePct >= 65
                                  ? 'text-amber-700'
                                  : 'text-red-600'
                            }`}
                          >
                            {u.recoveryRatePct.toFixed(1)}%
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono-nums text-amber-700">
                          ฿{fmtMoney(u.payableAmount)}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono-nums font-semibold ${
                            u.netBalance >= 0 ? 'text-teal-700' : 'text-red-600'
                          }`}
                        >
                          {u.netBalance >= 0 ? '฿' : '-฿'}
                          {fmtMoney(Math.abs(u.netBalance))}
                        </td>
                        <td className="px-4 py-3 text-center whitespace-nowrap">
                          {confirmDeleteUnit === u.unitCode ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={async () => {
                                  await onDeleteUnit(u.unitCode);
                                  setConfirmDeleteUnit(null);
                                  if (selectedUnitCode === u.unitCode) setSelectedUnitCode(null);
                                  onNotify?.(`ลบข้อมูลของ ${u.unitCode} ออกจากอำเภอแล้ว`);
                                }}
                                className="px-2 py-0.5 text-[11px] font-semibold text-white bg-red-600 rounded"
                              >
                                ยืนยันลบ
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteUnit(null)}
                                className="text-[11px] text-slate-500"
                              >
                                ยกเลิก
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteUnit(u.unitCode)}
                              className="text-red-600 hover:underline font-medium"
                            >
                              ลบหน่วยนี้
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-100 font-semibold text-slate-900 border-t border-slate-200 font-mono-nums">
                  <tr>
                    <td className="px-4 py-3 font-sans" colSpan={3}>
                      รวมทั้งอำเภอ ({unitSummaries.length} รพ.สต.)
                    </td>
                    <td className="px-4 py-3 text-right">
                      {districtTotals.recordCount} / {fmtInt(districtTotals.totalCases)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      ฿{fmtMoney(districtTotals.claimedAmount)}
                    </td>
                    <td className="px-4 py-3 text-right text-emerald-700">
                      ฿{fmtMoney(districtTotals.summaryAmount)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {districtTotals.compensationRatePct.toFixed(1)}%
                    </td>
                    <td className="px-4 py-3 text-right text-amber-700">
                      ฿{fmtMoney(districtTotals.payableAmount)}
                    </td>
                    <td className="px-4 py-3 text-right text-teal-700">
                      ฿{fmtMoney(districtTotals.netBalance)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Drill-down period rows for selected RPHST */}
            {selectedUnitCode && (
              <div className="border-t border-slate-200 bg-slate-50/70 p-5 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-xs font-semibold text-slate-900">
                    รายละเอียดงวดของรหัส {selectedUnitCode} ({inspectedUnitRecords.length} งวด)
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedUnitCode(null)}
                    className="text-xs font-medium text-teal-700 hover:underline"
                  >
                    ปิดรายละเอียด
                  </button>
                </div>

                <div className="overflow-x-auto bg-white border border-slate-200 rounded-lg">
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2 text-left font-semibold">รายงานงวด</th>
                        <th className="px-3 py-2 text-center font-semibold">เดือน</th>
                        <th className="px-3 py-2 text-right font-semibold">เคส</th>
                        <th className="px-3 py-2 text-right font-semibold">เรียกเก็บ</th>
                        <th className="px-3 py-2 text-right font-semibold">ปกติได้รับ</th>
                        <th className="px-3 py-2 text-right font-semibold">อุทธรณ์ได้รับ</th>
                        <th className="px-3 py-2 text-right font-semibold">รวมชดเชย V.3</th>
                        <th className="px-3 py-2 text-right font-semibold">พึงจ่าย</th>
                        <th className="px-3 py-2 text-left font-semibold">ไฟล์ต้นทาง</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {inspectedUnitRecords.map((rec) => (
                        <tr key={rec.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-medium text-slate-900">
                            {rec.reportPeriod}
                          </td>
                          <td className="px-3 py-2 text-center font-mono-nums text-slate-600">
                            {formatMonthKeyThai(rec.monthKey)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-nums">
                            {fmtInt(rec.totalCases)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-nums">
                            ฿{fmtMoney(rec.claimedAmount)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-nums">
                            ฿{fmtMoney(rec.normalReceivedAmount)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-nums text-sky-700">
                            ฿{fmtMoney(rec.appealReceivedAmount)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-nums font-semibold text-emerald-700">
                            ฿{fmtMoney(rec.summaryAmount)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-nums text-amber-700">
                            ฿{fmtMoney(rec.payableAmount)}
                          </td>
                          <td className="px-3 py-2 text-slate-500 truncate max-w-[180px]" title={rec.sourceFileName}>
                            {rec.sourceFileName}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Audit Log of Imported Files & SHA-256 Registry */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  ทะเบียนรับไฟล์และระบบป้องกันไฟล์ซ้ำ (SHA-256 File Audit)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  ไฟล์ทุกฉบับที่นำเข้าแล้วจะถูกลงทะเบียนลายนิ้วมือ SHA-256 เพื่อป้องกันการนำเข้าไฟล์ซ้ำโดยเด็ดขาด
                </p>
              </div>
              <span className="text-xs text-slate-500 font-mono-nums">
                {districtFiles.length} ไฟล์
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 text-left font-semibold">วัน-เวลานำเข้า</th>
                    <th className="px-4 py-3 text-left font-semibold">ชื่อไฟล์</th>
                    <th className="px-4 py-3 text-left font-semibold">รพ.สต. ต้นทาง</th>
                    <th className="px-4 py-3 text-right font-semibold">นำเข้า / เขียนทับ / ข้าม</th>
                    <th className="px-4 py-3 text-right font-semibold">ยอดชดเชยในไฟล์</th>
                    <th className="px-4 py-3 text-left font-semibold">ลายนิ้วมือไฟล์ (SHA-256)</th>
                    <th className="px-4 py-3 text-center font-semibold">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {districtFiles.map((f) => (
                    <tr key={f.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono-nums text-slate-600 whitespace-nowrap">
                        {fmtDateTime(f.createdAt)}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        <div>{f.fileName}</div>
                        <div className="text-[10px] text-slate-400 font-mono-nums uppercase">
                          {f.fileFormat}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <span className="font-mono-nums font-semibold text-teal-800 mr-1.5">
                          {f.unitCode}
                        </span>
                        {f.unitName}
                      </td>
                      <td className="px-4 py-3 text-right font-mono-nums whitespace-nowrap">
                        <span className="text-emerald-700 font-semibold">
                          +{f.importedRecordCount}
                        </span>
                        {' / '}
                        <span className="text-amber-700">{f.replacedRecordCount}</span>
                        {' / '}
                        <span className="text-slate-500">{f.skippedRecordCount}</span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono-nums font-medium text-emerald-700">
                        ฿{fmtMoney(f.totalReceivedAmount)}
                      </td>
                      <td className="px-4 py-3 font-mono-nums text-[11px] text-slate-500">
                        {f.fileHash.slice(0, 14)}...
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        {confirmDeleteFileId === f.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={async () => {
                                await onDeleteFileBatch(f.id);
                                setConfirmDeleteFileId(null);
                                onNotify?.(`ลบไฟล์ "${f.fileName}" และรายการที่เกี่ยวข้องแล้ว`);
                              }}
                              className="px-2 py-0.5 text-[11px] font-semibold text-white bg-red-600 rounded"
                            >
                              ยืนยันลบ
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteFileId(null)}
                              className="text-[11px] text-slate-500"
                            >
                              ยกเลิก
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteFileId(f.id)}
                            className="text-red-600 hover:underline font-medium"
                          >
                            ลบไฟล์นี้
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
        </>
      )}
    </div>
  );
};
