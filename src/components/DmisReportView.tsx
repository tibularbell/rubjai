import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  ListFilter,
  Search,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeDmisSummaryStats,
  DmisDuplicatePolicy,
  DmisRepRecord,
  DmisRepRecordInput,
  formatMonthKeyThai,
  UnitProfile,
} from '../types/report';
import {
  analyzeDmisDuplicates,
  DmisDuplicateAnalysis,
  downloadDmisReportCsv,
  downloadDmisReportExcel,
  downloadDmisTemplateExcel,
  ParsedDmisFileResult,
  parseDmisRepFile,
} from '../utils/dmisImport';

interface DmisReportViewProps {
  unitProfile: UnitProfile | null;
  records: DmisRepRecord[];
  onImportDmis: (params: {
    recordsToCreate: DmisRepRecordInput[];
    recordsToOverwrite: { existingId: string; data: DmisRepRecordInput }[];
  }) => Promise<void>;
  onDeleteRecord: (recordId: string) => Promise<void>;
  onDeleteByRepNo: (repNo: string) => Promise<void>;
  onClearAll: () => Promise<void>;
  onLoadSample: () => Promise<void>;
  onNotify?: (msg: string) => void;
}

type DmisViewMode = 'grouped' | 'flat' | 'summary';
type StatusFilter = 'ALL' | 'PAID' | 'DENIED' | 'PARTIAL';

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

function classifyStatusTone(r: {
  claimStatus: string;
  compensatedAmount: number;
  uncompensatedAmount: number;
}): 'paid' | 'denied' | 'partial' {
  const s = (r.claimStatus || '').trim();
  if (s.includes('ไม่ชดเชย') || s.toUpperCase().includes('DENY')) {
    return r.compensatedAmount > 0 ? 'partial' : 'denied';
  }
  if (r.compensatedAmount > 0 && r.uncompensatedAmount > 0) return 'partial';
  if (r.compensatedAmount === 0 && r.uncompensatedAmount > 0) return 'denied';
  return 'paid';
}

export const DmisReportView: React.FC<DmisReportViewProps> = ({
  unitProfile,
  records,
  onImportDmis,
  onDeleteRecord,
  onDeleteByRepNo,
  onClearAll,
  onLoadSample,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [viewMode, setViewMode] = useState<DmisViewMode>('grouped');
  const [selectedMonth, setSelectedMonth] = useState<string>('ALL');
  const [selectedRepNo, setSelectedRepNo] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [collapsedTransKeys, setCollapsedTransKeys] = useState<Record<string, boolean>>({});

  // Import modal & duplicate check states
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [parsingFile, setParsingFile] = useState(false);
  const [parsedResult, setParsedResult] = useState<ParsedDmisFileResult | null>(null);
  const [duplicatePolicy, setDuplicatePolicy] =
    useState<DmisDuplicatePolicy>('skip_duplicates');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const [loadingSample, setLoadingSample] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmDeleteRep, setConfirmDeleteRep] = useState<string | null>(null);

  // Filter options derived from stored records
  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    records.forEach((r) => {
      if (r.monthKey) set.add(r.monthKey);
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [records]);

  const availableRepNos = useMemo(() => {
    const set = new Set<string>();
    records.forEach((r) => {
      if (selectedMonth !== 'ALL' && r.monthKey !== selectedMonth) return;
      if (r.repNo) set.add(r.repNo);
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [records, selectedMonth]);

  const filteredRecords = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return records.filter((r) => {
      if (selectedMonth !== 'ALL' && r.monthKey !== selectedMonth) return false;
      if (selectedRepNo !== 'ALL' && r.repNo !== selectedRepNo) return false;
      if (statusFilter !== 'ALL') {
        const tone = classifyStatusTone(r);
        if (statusFilter === 'PAID' && tone !== 'paid') return false;
        if (statusFilter === 'DENIED' && tone !== 'denied') return false;
        if (statusFilter === 'PARTIAL' && tone !== 'partial') return false;
      }
      if (q) {
        const haystack = [
          r.repNo,
          r.tranId,
          r.fundName,
          r.pid,
          r.patientName,
          r.inscl,
          r.serviceDate,
          r.claimItemType,
          r.claimStatus,
          r.denyCodeNote,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [records, selectedMonth, selectedRepNo, statusFilter, searchTerm]);

  const stats = useMemo(
    () => computeDmisSummaryStats(filteredRecords),
    [filteredRecords]
  );

  // Group filtered rows by REP No. + Trans ID for the Krungthai Digital Health portal view
  const groupedTransactions = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        repNo: string;
        tranId: string;
        fundName: string;
        pid: string;
        patientName: string;
        inscl: string;
        serviceDate: string;
        sendDate: string;
        monthKey: string;
        items: DmisRepRecord[];
        totalClaimed: number;
        totalCompensated: number;
        totalUncompensated: number;
      }
    >();

    for (const r of filteredRecords) {
      const groupKey = `${r.repNo}__${r.tranId}`;
      const existing = map.get(groupKey);
      if (existing) {
        existing.items.push(r);
        existing.totalClaimed += r.claimedAmount || 0;
        existing.totalCompensated += r.compensatedAmount || 0;
        existing.totalUncompensated += r.uncompensatedAmount || 0;
      } else {
        map.set(groupKey, {
          key: groupKey,
          repNo: r.repNo,
          tranId: r.tranId,
          fundName: r.fundName || 'Krungthai Digital Health',
          pid: r.pid,
          patientName: r.patientName,
          inscl: r.inscl,
          serviceDate: r.serviceDate,
          sendDate: r.sendDate,
          monthKey: r.monthKey,
          items: [r],
          totalClaimed: r.claimedAmount || 0,
          totalCompensated: r.compensatedAmount || 0,
          totalUncompensated: r.uncompensatedAmount || 0,
        });
      }
    }

    return Array.from(map.values());
  }, [filteredRecords]);

  // Summary by Disease/Service Item Category
  const itemCategorySummaries = useMemo(() => {
    const map = new Map<
      string,
      {
        claimItemType: string;
        shortName: string;
        itemCount: number;
        paidCount: number;
        deniedCount: number;
        claimedAmount: number;
        compensatedAmount: number;
        uncompensatedAmount: number;
      }
    >();

    for (const r of filteredRecords) {
      const key = r.claimItemType || 'ไม่ระบุรายการ';
      const tone = classifyStatusTone(r);
      const cur = map.get(key) ?? {
        claimItemType: key,
        shortName: key.length > 26 ? `${key.slice(0, 26)}…` : key,
        itemCount: 0,
        paidCount: 0,
        deniedCount: 0,
        claimedAmount: 0,
        compensatedAmount: 0,
        uncompensatedAmount: 0,
      };
      cur.itemCount += 1;
      if (tone === 'denied') cur.deniedCount += 1;
      else cur.paidCount += 1;
      cur.claimedAmount += r.claimedAmount || 0;
      cur.compensatedAmount += r.compensatedAmount || 0;
      cur.uncompensatedAmount += r.uncompensatedAmount || 0;
      map.set(key, cur);
    }

    return Array.from(map.values()).sort((a, b) => b.claimedAmount - a.claimedAmount);
  }, [filteredRecords]);

  // Summary by REP No.
  const repNoSummaries = useMemo(() => {
    const map = new Map<
      string,
      {
        repNo: string;
        monthKey: string;
        fundName: string;
        sendDate: string;
        tranSet: Set<string>;
        itemCount: number;
        claimedAmount: number;
        compensatedAmount: number;
        uncompensatedAmount: number;
      }
    >();

    for (const r of filteredRecords) {
      const cur = map.get(r.repNo) ?? {
        repNo: r.repNo,
        monthKey: r.monthKey,
        fundName: r.fundName || 'Krungthai Digital Health',
        sendDate: r.sendDate || '-',
        tranSet: new Set<string>(),
        itemCount: 0,
        claimedAmount: 0,
        compensatedAmount: 0,
        uncompensatedAmount: 0,
      };
      if (r.tranId) cur.tranSet.add(r.tranId);
      cur.itemCount += 1;
      cur.claimedAmount += r.claimedAmount || 0;
      cur.compensatedAmount += r.compensatedAmount || 0;
      cur.uncompensatedAmount += r.uncompensatedAmount || 0;
      map.set(r.repNo, cur);
    }

    return Array.from(map.values())
      .map((item) => ({
        repNo: item.repNo,
        monthKey: item.monthKey,
        fundName: item.fundName,
        sendDate: item.sendDate,
        transCount: item.tranSet.size,
        itemCount: item.itemCount,
        claimedAmount: item.claimedAmount,
        compensatedAmount: item.compensatedAmount,
        uncompensatedAmount: item.uncompensatedAmount,
      }))
      .sort((a, b) => b.repNo.localeCompare(a.repNo));
  }, [filteredRecords]);

  // Duplicate analysis for staged import file
  const duplicateAnalysis: DmisDuplicateAnalysis | null = useMemo(() => {
    if (!parsedResult) return null;
    return analyzeDmisDuplicates(parsedResult.rows, records);
  }, [parsedResult, records]);

  const handleFileSelected = async (file: File) => {
    setImportError(null);
    setParsingFile(true);
    try {
      const parsed = await parseDmisRepFile(file);
      setParsedResult(parsed);
      setDuplicatePolicy('skip_duplicates');
      if (!importModalOpen) setImportModalOpen(true);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'ไม่สามารถอ่านไฟล์ DMIS ที่เลือกได้'
      );
    } finally {
      setParsingFile(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!duplicateAnalysis) return;
    setImportError(null);
    setImporting(true);
    try {
      const recordsToCreate = duplicateAnalysis.rows
        .filter((r) => r.status === 'new')
        .map((r) => r.record);

      const recordsToOverwrite =
        duplicatePolicy === 'overwrite_duplicates'
          ? duplicateAnalysis.rows
              .filter(
                (r) => r.status === 'duplicate_existing' && r.matchedExistingId
              )
              .map((r) => ({
                existingId: r.matchedExistingId!,
                data: r.record,
              }))
          : [];

      if (recordsToCreate.length === 0 && recordsToOverwrite.length === 0) {
        setImportError('ไม่มีรายการใหม่หรือรายการที่จะบันทึกทับสำหรับนำเข้า');
        setImporting(false);
        return;
      }

      await onImportDmis({ recordsToCreate, recordsToOverwrite });
      const msgParts: string[] = [];
      if (recordsToCreate.length > 0) {
        msgParts.push(`เพิ่มใหม่ ${recordsToCreate.length} รายการ`);
      }
      if (recordsToOverwrite.length > 0) {
        msgParts.push(`บันทึกทับรายการซ้ำ ${recordsToOverwrite.length} รายการ`);
      }
      onNotify?.(`นำเข้าข้อมูล DMIS สำเร็จ (${msgParts.join(', ')})`);
      setParsedResult(null);
      setImportModalOpen(false);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'เกิดข้อผิดพลาดขณะบันทึกข้อมูล DMIS'
      );
    } finally {
      setImporting(false);
    }
  };

  const handleLoadSampleClick = async () => {
    setLoadingSample(true);
    try {
      await onLoadSample();
      onNotify?.('โหลดข้อมูลตัวอย่าง Seamless For DMIS (Krungthai Digital Health) เรียบร้อยแล้ว');
    } finally {
      setLoadingSample(false);
    }
  };

  const unitCode = unitProfile?.unitCode || '05447';

  return (
    <div className="space-y-6">
      {/* Header & Action Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            รายงานข้อมูลการจ่ายชดเชยโรคเฉพาะ (Seamless For DMIS)
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
            <span>กองทุน Krungthai Digital Health platform</span>
            <span aria-hidden="true">·</span>
            <span>รายงานรายละเอียดรายบุคคล (REP Individual)</span>
            <span aria-hidden="true">·</span>
            <span className="text-teal-700 font-medium">
              แยกฐานข้อมูลและยอดสรุปอิสระจาก V.3 5367
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setParsedResult(null);
              setImportError(null);
              setImportModalOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            นำเข้าไฟล์ DMIS (.xlsx / .csv)
          </button>

          <button
            type="button"
            onClick={() => downloadDmisTemplateExcel()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-teal-700" />
            ดาวน์โหลดแม่แบบ
          </button>

          <button
            type="button"
            disabled={filteredRecords.length === 0}
            onClick={() => downloadDmisReportExcel(filteredRecords, unitCode)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-emerald-700" />
            ส่งออก Excel
          </button>

          <button
            type="button"
            disabled={filteredRecords.length === 0}
            onClick={() => downloadDmisReportCsv(filteredRecords, unitCode)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5 text-slate-600" />
            ส่งออก CSV
          </button>

          <button
            type="button"
            disabled={loadingSample}
            onClick={handleLoadSampleClick}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {loadingSample ? 'กำลังโหลด...' : 'โหลดข้อมูลตัวอย่าง'}
          </button>

          {records.length > 0 && (
            <>
              {confirmClearAll ? (
                <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                  <span className="text-xs text-red-700 font-medium">ยืนยันล้าง DMIS?</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await onClearAll();
                      setConfirmClearAll(false);
                      onNotify?.('ล้างข้อมูล DMIS ทั้งหมดเรียบร้อยแล้ว');
                    }}
                    className="text-xs font-semibold text-white bg-red-600 hover:bg-red-700 px-2 py-0.5 rounded"
                  >
                    ลบทั้งหมด
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="text-xs text-slate-600 hover:text-slate-900 px-1.5 py-0.5"
                  >
                    ยกเลิก
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  ล้างข้อมูล DMIS
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* 4-Column KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">
            รายการขอเบิก &amp; Trans ID
          </div>
          <div className="text-2xl font-bold text-slate-900 font-mono-nums mt-1">
            {fmtInt(stats.itemCount)}{' '}
            <span className="text-sm font-normal text-slate-500">รายการ</span>
          </div>
          <div className="text-xs text-slate-500 font-mono-nums mt-1.5">
            {fmtInt(stats.uniqueTransCount)} Trans ID · {fmtInt(stats.uniqueRepCount)} REP No.
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">ยอดเรียกเก็บรวม</div>
          <div className="text-2xl font-bold text-slate-900 font-mono-nums mt-1">
            ฿{fmtMoney(stats.totalClaimed)}
          </div>
          <div className="text-xs text-slate-500 font-mono-nums mt-1.5">
            ผู้รับบริการ (PID ไม่ซ้ำ) {fmtInt(stats.uniquePatientCount)} ราย
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">ยอดชดเชยรวม</div>
          <div className="text-2xl font-bold text-emerald-700 font-mono-nums mt-1">
            ฿{fmtMoney(stats.totalCompensated)}
          </div>
          <div className="text-xs text-emerald-700 font-mono-nums mt-1.5">
            อัตราชดเชย {stats.compensationRatePct.toFixed(1)}% ({fmtInt(stats.compensatedItemCount)}{' '}
            รายการ)
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">ยอดไม่ชดเชยรวม</div>
          <div className="text-2xl font-bold text-red-600 font-mono-nums mt-1">
            ฿{fmtMoney(stats.totalUncompensated)}
          </div>
          <div className="text-xs text-slate-500 font-mono-nums mt-1.5">
            รายการถูกปฏิเสธ/ไม่ชดเชย {fmtInt(stats.uncompensatedItemCount)} รายการ
          </div>
        </div>
      </div>

      {/* Empty State or Populated Workspace */}
      {records.length === 0 ? (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const file = e.dataTransfer.files?.[0];
            if (file) {
              handleFileSelected(file);
            }
          }}
          className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center"
        >
          <FileSpreadsheet className="w-10 h-10 text-teal-700 mx-auto mb-3" />
          <h2 className="text-base font-semibold text-slate-900 mb-1.5">
            ยังไม่มีข้อมูลรายงานโรคเฉพาะ (Seamless For DMIS)
          </h2>
          <p className="text-xs text-slate-600 max-w-xl mx-auto leading-relaxed mb-5">
            นำเข้าไฟล์รายงานรายละเอียดรายบุคคล (REP Individual) จากกองทุน Krungthai Digital Health
            platform รองรับทั้งไฟล์ Excel (.xlsx / .xls) และ CSV (.csv) ทุกโครงสร้าง
            พร้อมระบบตรวจจับและป้องกันข้อมูลซ้ำตาม REP No. / Trans ID
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                setParsedResult(null);
                setImportError(null);
                setImportModalOpen(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
            >
              <Upload className="w-4 h-4" />
              นำเข้าไฟล์ Excel / CSV จากระบบ DMIS
            </button>
            <button
              type="button"
              onClick={handleLoadSampleClick}
              disabled={loadingSample}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors"
            >
              <Sparkles className="w-4 h-4" />
              ทดลองโหลดข้อมูลตัวอย่าง (DKTP69111500066)
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Filter & View Switcher Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="ค้นหา REP No., Trans ID, PID, ชื่อ, รายการโรค..."
                  className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg w-64 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
                />
              </div>

              <select
                value={selectedMonth}
                onChange={(e) => {
                  setSelectedMonth(e.target.value);
                  setSelectedRepNo('ALL');
                }}
                aria-label="กรองตามเดือน"
                className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 focus:outline-none focus:border-teal-600"
              >
                <option value="ALL">ทุกเดือน</option>
                {availableMonths.map((mk) => (
                  <option key={mk} value={mk}>
                    {formatMonthKeyThai(mk)}
                  </option>
                ))}
              </select>

              <select
                value={selectedRepNo}
                onChange={(e) => setSelectedRepNo(e.target.value)}
                aria-label="กรองตามเลขที่ REP"
                className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 font-mono-nums focus:outline-none focus:border-teal-600"
              >
                <option value="ALL">ทุก REP No.</option>
                {availableRepNos.map((rep) => (
                  <option key={rep} value={rep}>
                    {rep}
                  </option>
                ))}
              </select>

              <div className="inline-flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
                {(
                  [
                    { id: 'ALL', label: 'ทั้งหมด' },
                    { id: 'PAID', label: 'ชดเชย' },
                    { id: 'DENIED', label: 'ไม่ชดเชย' },
                    { id: 'PARTIAL', label: 'บางส่วน' },
                  ] as { id: StatusFilter; label: string }[]
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      statusFilter === tab.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="inline-flex items-center gap-1 bg-slate-100 p-1 rounded-lg self-start xl:self-auto">
              <button
                type="button"
                onClick={() => setViewMode('grouped')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  viewMode === 'grouped'
                    ? 'bg-white text-teal-800 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                รายบุคคล (จัดกลุ่ม Trans ID)
              </button>
              <button
                type="button"
                onClick={() => setViewMode('flat')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  viewMode === 'flat'
                    ? 'bg-white text-teal-800 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" />
                ตารางรายการทั้งหมด
              </button>
              <button
                type="button"
                onClick={() => setViewMode('summary')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  viewMode === 'summary'
                    ? 'bg-white text-teal-800 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ListFilter className="w-3.5 h-3.5" />
                สรุปตามโรคเฉพาะ &amp; REP
              </button>
            </div>
          </div>

          {filteredRecords.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
              ไม่พบรายการที่ตรงกับเงื่อนไขการค้นหาหรือตัวกรองที่เลือก
            </div>
          ) : viewMode === 'grouped' ? (
            /* Grouped Trans ID View matching Krungthai Digital Health Portal Layout */
            <div className="space-y-3">
              {groupedTransactions.map((grp) => {
                const isCollapsed = Boolean(collapsedTransKeys[grp.key]);
                return (
                  <div
                    key={grp.key}
                    className="bg-white border border-slate-200 rounded-xl overflow-hidden"
                  >
                    {/* Patient / Trans ID Header Band */}
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr className="bg-[#0b5c8a] text-white">
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap w-8" />
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              REP No.
                            </th>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              Trans ID
                            </th>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              กองทุน
                            </th>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              PID (PDPA)
                            </th>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              ชื่อ-สกุล (PDPA)
                            </th>
                            <th className="py-2 px-3 text-center font-semibold whitespace-nowrap">
                              สิทธิ
                            </th>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              วันรับบริการ
                            </th>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              วันส่งข้อมูล
                            </th>
                            <th className="py-2 px-3 text-right font-semibold whitespace-nowrap">
                              ยอดชดเชยรวม
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr
                            onClick={() =>
                              setCollapsedTransKeys((prev) => ({
                                ...prev,
                                [grp.key]: !prev[grp.key],
                              }))
                            }
                            className="bg-slate-50/60 hover:bg-slate-100/70 cursor-pointer border-b border-slate-200"
                          >
                            <td className="py-2.5 px-3 text-slate-500">
                              {isCollapsed ? (
                                <ChevronRight className="w-4 h-4" />
                              ) : (
                                <ChevronDown className="w-4 h-4" />
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono-nums font-semibold text-[#0b5c8a] whitespace-nowrap">
                              {grp.repNo}
                            </td>
                            <td className="py-2.5 px-3 font-mono-nums text-slate-800 whitespace-nowrap">
                              {grp.tranId}
                            </td>
                            <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                              {grp.fundName}
                            </td>
                            <td className="py-2.5 px-3 font-mono-nums text-slate-700 whitespace-nowrap">
                              {grp.pid || '-'}
                            </td>
                            <td className="py-2.5 px-3 text-slate-900 font-medium whitespace-nowrap">
                              {grp.patientName || '-'}
                            </td>
                            <td className="py-2.5 px-3 text-center whitespace-nowrap">
                              <span className="inline-block bg-slate-100 border border-slate-200 text-slate-800 font-semibold px-2 py-0.5 rounded text-[11px]">
                                {grp.inscl || '-'}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-mono-nums text-slate-700 whitespace-nowrap">
                              {grp.serviceDate || '-'}
                            </td>
                            <td className="py-2.5 px-3 font-mono-nums text-slate-700 whitespace-nowrap">
                              {grp.sendDate || '-'}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-nums whitespace-nowrap">
                              <span className="font-semibold text-emerald-700">
                                ฿{fmtMoney(grp.totalCompensated)}
                              </span>
                              <span className="text-slate-400 mx-1">/</span>
                              <span className="text-slate-600">
                                ฿{fmtMoney(grp.totalClaimed)}
                              </span>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    {/* Sub-Items Breakdown Table */}
                    {!isCollapsed && (
                      <div className="overflow-x-auto bg-white">
                        <table className="w-full border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-100 text-slate-700 border-b border-slate-200">
                              <th className="py-2 px-4 text-left font-semibold">
                                รายการประเภทที่ขอเบิก
                              </th>
                              <th className="py-2 px-3 text-right font-semibold whitespace-nowrap">
                                เรียกเก็บ
                              </th>
                              <th className="py-2 px-3 text-right font-semibold whitespace-nowrap">
                                ชดเชย
                              </th>
                              <th className="py-2 px-3 text-right font-semibold whitespace-nowrap">
                                ไม่ชดเชย
                              </th>
                              <th className="py-2 px-3 text-center font-semibold whitespace-nowrap">
                                สถานะ
                              </th>
                              <th className="py-2 px-3 text-left font-semibold">
                                หมายเหตุ / DENY CODE
                              </th>
                              <th className="py-2 px-3 text-center font-semibold w-12">
                                ลบ
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {grp.items.map((item) => {
                              const tone = classifyStatusTone(item);
                              return (
                                <tr
                                  key={item.id}
                                  className="border-b border-slate-100 last:border-b-0 hover:bg-slate-50"
                                >
                                  <td className="py-2.5 px-4 text-slate-900">
                                    {item.claimItemType}
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-mono-nums text-slate-900 whitespace-nowrap">
                                    {fmtMoney(item.claimedAmount)}
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-mono-nums font-semibold text-emerald-700 whitespace-nowrap">
                                    {fmtMoney(item.compensatedAmount)}
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-mono-nums font-medium text-red-600 whitespace-nowrap">
                                    {fmtMoney(item.uncompensatedAmount)}
                                  </td>
                                  <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                    <span
                                      className={`inline-block px-2.5 py-0.5 rounded font-medium text-[11px] ${
                                        tone === 'paid'
                                          ? 'bg-emerald-50 text-emerald-700'
                                          : tone === 'partial'
                                            ? 'bg-amber-50 text-amber-800'
                                            : 'bg-red-50 text-red-700'
                                      }`}
                                    >
                                      {item.claimStatus}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3 text-slate-600">
                                    {item.denyCodeNote || '-'}
                                  </td>
                                  <td className="py-2.5 px-3 text-center">
                                    <button
                                      type="button"
                                      onClick={() => onDeleteRecord(item.id)}
                                      title="ลบรายการนี้"
                                      className="p-1 text-slate-400 hover:text-red-600 rounded transition-colors"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : viewMode === 'flat' ? (
            /* Flat High-Density Ledger Table */
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-900">
                  ตารางรายละเอียดรายบุคคล REP Individual (ทั้งหมด {fmtInt(filteredRecords.length)}{' '}
                  รายการ)
                </span>
                <span className="text-xs text-slate-500 font-mono-nums">
                  ชดเชย ฿{fmtMoney(stats.totalCompensated)} / เรียกเก็บ ฿{fmtMoney(stats.totalClaimed)}
                </span>
              </div>
              <div className="overflow-x-auto grid-scroll">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#0b5c8a] text-white">
                      <th className="py-2.5 px-3 text-left font-semibold whitespace-nowrap">
                        REP No.
                      </th>
                      <th className="py-2.5 px-3 text-left font-semibold whitespace-nowrap">
                        Trans ID
                      </th>
                      <th className="py-2.5 px-3 text-left font-semibold whitespace-nowrap">
                        กองทุน
                      </th>
                      <th className="py-2.5 px-3 text-left font-semibold whitespace-nowrap">
                        PID (PDPA)
                      </th>
                      <th className="py-2.5 px-3 text-left font-semibold whitespace-nowrap">
                        ชื่อ-สกุล (PDPA)
                      </th>
                      <th className="py-2.5 px-3 text-center font-semibold whitespace-nowrap">
                        สิทธิ
                      </th>
                      <th className="py-2.5 px-3 text-left font-semibold whitespace-nowrap">
                        วันรับบริการ
                      </th>
                      <th className="py-2.5 px-3 text-left font-semibold whitespace-nowrap">
                        วันส่งข้อมูล
                      </th>
                      <th className="py-2.5 px-3 text-left font-semibold min-w-[220px]">
                        รายการประเภทที่ขอเบิก
                      </th>
                      <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                        เรียกเก็บ
                      </th>
                      <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                        ชดเชย
                      </th>
                      <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                        ไม่ชดเชย
                      </th>
                      <th className="py-2.5 px-3 text-center font-semibold whitespace-nowrap">
                        สถานะ
                      </th>
                      <th className="py-2.5 px-3 text-left font-semibold min-w-[160px]">
                        หมายเหตุ / DENY CODE
                      </th>
                      <th className="py-2.5 px-3 text-center font-semibold w-10">ลบ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRecords.map((r) => {
                      const tone = classifyStatusTone(r);
                      return (
                        <tr
                          key={r.id}
                          className="border-b border-slate-100 hover:bg-slate-50"
                        >
                          <td className="py-2 px-3 font-mono-nums font-medium text-[#0b5c8a] whitespace-nowrap">
                            {r.repNo}
                          </td>
                          <td className="py-2 px-3 font-mono-nums text-slate-800 whitespace-nowrap">
                            {r.tranId}
                          </td>
                          <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                            {r.fundName}
                          </td>
                          <td className="py-2 px-3 font-mono-nums text-slate-700 whitespace-nowrap">
                            {r.pid || '-'}
                          </td>
                          <td className="py-2 px-3 text-slate-900 whitespace-nowrap">
                            {r.patientName || '-'}
                          </td>
                          <td className="py-2 px-3 text-center whitespace-nowrap">
                            {r.inscl || '-'}
                          </td>
                          <td className="py-2 px-3 font-mono-nums text-slate-700 whitespace-nowrap">
                            {r.serviceDate || '-'}
                          </td>
                          <td className="py-2 px-3 font-mono-nums text-slate-700 whitespace-nowrap">
                            {r.sendDate || '-'}
                          </td>
                          <td className="py-2 px-3 text-slate-900">{r.claimItemType}</td>
                          <td className="py-2 px-3 text-right font-mono-nums whitespace-nowrap">
                            {fmtMoney(r.claimedAmount)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-nums font-semibold text-emerald-700 whitespace-nowrap">
                            {fmtMoney(r.compensatedAmount)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-nums text-red-600 whitespace-nowrap">
                            {fmtMoney(r.uncompensatedAmount)}
                          </td>
                          <td className="py-2 px-3 text-center whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 rounded font-medium text-[11px] ${
                                tone === 'paid'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : tone === 'partial'
                                    ? 'bg-amber-50 text-amber-800'
                                    : 'bg-red-50 text-red-700'
                              }`}
                            >
                              {r.claimStatus}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-600">
                            {r.denyCodeNote || '-'}
                          </td>
                          <td className="py-2 px-3 text-center">
                            <button
                              type="button"
                              onClick={() => onDeleteRecord(r.id)}
                              title="ลบรายการ"
                              className="p-1 text-slate-400 hover:text-red-600 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            /* Summary Analytics View by Claim Item Type & REP No. */
            <div className="space-y-6">
              {itemCategorySummaries.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <h2 className="text-sm font-semibold text-slate-900 mb-1">
                    เปรียบเทียบยอดเรียกเก็บ vs ชดเชยจริงตามประเภทบริการโรคเฉพาะ
                  </h2>
                  <p className="text-xs text-slate-500 mb-4">
                    แสดงเฉพาะรายการในระบบ Seamless For DMIS (Krungthai Digital Health)
                  </p>
                  <div className="h-72 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={itemCategorySummaries.slice(0, 8)}
                        margin={{ top: 10, right: 16, left: 8, bottom: 16 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis
                          dataKey="shortName"
                          tick={{ fontSize: 11, fill: '#475569' }}
                          interval={0}
                        />
                        <YAxis
                          tickFormatter={fmtAxisBaht}
                          tick={{ fontSize: 11, fill: '#475569' }}
                        />
                        <Tooltip
                          formatter={(val, name) => [
                            `฿${fmtMoney(Number(val ?? 0))}`,
                            String(name ?? ''),
                          ]}
                        />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar
                          dataKey="claimedAmount"
                          name="ยอดเรียกเก็บ"
                          fill="#0b5c8a"
                          radius={[4, 4, 0, 0]}
                        />
                        <Bar
                          dataKey="compensatedAmount"
                          name="ยอดชดเชย"
                          fill="#059669"
                          radius={[4, 4, 0, 0]}
                        />
                        <Bar
                          dataKey="uncompensatedAmount"
                          name="ยอดไม่ชดเชย"
                          fill="#dc2626"
                          radius={[4, 4, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Breakdown by Item Category */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
                  <h3 className="text-sm font-semibold text-slate-900">
                    สรุปตามรายการประเภทที่ขอเบิก ({fmtInt(itemCategorySummaries.length)} ประเภท)
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-100 text-slate-700 border-b border-slate-200">
                        <th className="py-2.5 px-4 text-left font-semibold">
                          รายการประเภทที่ขอเบิก
                        </th>
                        <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                          จำนวนรายการ
                        </th>
                        <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                          ผ่าน/ชดเชย
                        </th>
                        <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                          ไม่ชดเชย
                        </th>
                        <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                          ยอดเรียกเก็บ
                        </th>
                        <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                          ยอดชดเชย
                        </th>
                        <th className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                          ยอดไม่ชดเชย
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {itemCategorySummaries.map((cat) => (
                        <tr
                          key={cat.claimItemType}
                          className="border-b border-slate-100 hover:bg-slate-50"
                        >
                          <td className="py-2.5 px-4 text-slate-900 font-medium">
                            {cat.claimItemType}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums">
                            {fmtInt(cat.itemCount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums text-emerald-700">
                            {fmtInt(cat.paidCount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums text-red-600">
                            {fmtInt(cat.deniedCount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums">
                            ฿{fmtMoney(cat.claimedAmount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums font-semibold text-emerald-700">
                            ฿{fmtMoney(cat.compensatedAmount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums text-red-600">
                            ฿{fmtMoney(cat.uncompensatedAmount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Breakdown by REP No. with batch delete */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
                  <h3 className="text-sm font-semibold text-slate-900">
                    สรุปรายงวดเอกสาร REP No. ({fmtInt(repNoSummaries.length)} งวด)
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-100 text-slate-700 border-b border-slate-200">
                        <th className="py-2.5 px-4 text-left font-semibold">REP No.</th>
                        <th className="py-2.5 px-3 text-left font-semibold">เดือน</th>
                        <th className="py-2.5 px-3 text-left font-semibold">กองทุน</th>
                        <th className="py-2.5 px-3 text-left font-semibold">วันส่งข้อมูล</th>
                        <th className="py-2.5 px-3 text-right font-semibold">Trans ID</th>
                        <th className="py-2.5 px-3 text-right font-semibold">รายการเบิก</th>
                        <th className="py-2.5 px-3 text-right font-semibold">เรียกเก็บ</th>
                        <th className="py-2.5 px-3 text-right font-semibold">ชดเชย</th>
                        <th className="py-2.5 px-3 text-right font-semibold">ไม่ชดเชย</th>
                        <th className="py-2.5 px-3 text-center font-semibold">จัดการ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {repNoSummaries.map((rep) => (
                        <tr
                          key={rep.repNo}
                          className="border-b border-slate-100 hover:bg-slate-50"
                        >
                          <td className="py-2.5 px-4 font-mono-nums font-semibold text-[#0b5c8a]">
                            {rep.repNo}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {formatMonthKeyThai(rep.monthKey)}
                          </td>
                          <td className="py-2.5 px-3">{rep.fundName}</td>
                          <td className="py-2.5 px-3 font-mono-nums">{rep.sendDate}</td>
                          <td className="py-2.5 px-3 text-right font-mono-nums">
                            {fmtInt(rep.transCount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums">
                            {fmtInt(rep.itemCount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums">
                            ฿{fmtMoney(rep.claimedAmount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums font-semibold text-emerald-700">
                            ฿{fmtMoney(rep.compensatedAmount)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-nums text-red-600">
                            ฿{fmtMoney(rep.uncompensatedAmount)}
                          </td>
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            {confirmDeleteRep === rep.repNo ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await onDeleteByRepNo(rep.repNo);
                                    setConfirmDeleteRep(null);
                                    onNotify?.(`ลบข้อมูล REP ${rep.repNo} เรียบร้อยแล้ว`);
                                  }}
                                  className="px-2 py-0.5 bg-red-600 text-white rounded text-[11px] font-medium"
                                >
                                  ยืนยัน
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteRep(null)}
                                  className="px-1.5 py-0.5 text-slate-600 text-[11px]"
                                >
                                  ยกเลิก
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRep(rep.repNo)}
                                className="inline-flex items-center gap-1 text-red-600 hover:text-red-700 text-[11px] font-medium"
                              >
                                <Trash2 className="w-3 h-3" />
                                ลบทั้ง REP
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Import & Duplicate Inspection Modal */}
      {importModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  นำเข้าไฟล์ Seamless For DMIS · Krungthai Digital Health (REP Individual)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  รองรับไฟล์ Excel (.xlsx / .xls) และ CSV (.csv) ทั้งแบบตารางแบน แบบจัดกลุ่มหัว-รายการย่อย และหลายชีต
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                aria-label="ปิดหน้าต่าง"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5 flex-1">
              {/* File Input Dropzone */}
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const file = e.dataTransfer.files?.[0];
                  if (file) handleFileSelected(file);
                }}
                className="border border-dashed border-slate-300 bg-slate-50/70 rounded-xl p-6 text-center"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleFileSelected(file);
                    e.target.value = '';
                  }}
                />
                <Upload className="w-7 h-7 text-teal-700 mx-auto mb-2" />
                <div className="text-sm font-medium text-slate-900 mb-1">
                  {parsingFile
                    ? 'กำลังอ่านและวิเคราะห์โครงสร้างไฟล์...'
                    : parsedResult
                      ? `ไฟล์ที่เลือก: ${parsedResult.fileName}`
                      : 'ลากไฟล์มาวางที่นี่ หรือคลิกเพื่อเลือกไฟล์รายงาน DMIS'}
                </div>
                <div className="text-xs text-slate-500 mb-3">
                  รองรับคอลัมน์ REP No., Trans ID, กองทุน, PID (PDPA), ชื่อ-สกุล (PDPA), สิทธิ, วันรับบริการ,
                  วันส่งข้อมูล, รายการประเภทที่ขอเบิก, เรียกเก็บ, ชดเชย, ไม่ชดเชย, สถานะ, หมายเหตุ / DENY CODE
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={parsingFile}
                    className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
                  >
                    เลือกไฟล์ .xlsx / .xls / .csv
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadDmisTemplateExcel()}
                    className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
                  >
                    ดาวน์โหลดไฟล์แม่แบบ (.xlsx)
                  </button>
                </div>
              </div>

              {importError && (
                <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg p-3 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{importError}</span>
                </div>
              )}

              {parsedResult && parsedResult.warnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-lg p-3 space-y-1">
                  {parsedResult.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {parsedResult && duplicateAnalysis && parsedResult.rows.length > 0 && (
                <>
                  {/* Duplicate Detection Banner & Policy Choice */}
                  {(duplicateAnalysis.duplicateExistingCount > 0 ||
                    duplicateAnalysis.duplicateInternalCount > 0) ? (
                    <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-3">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                        <div className="text-xs space-y-1">
                          <div className="font-semibold text-amber-900 text-sm">
                            แจ้งเตือน: ตรวจพบรายการที่มี REP No. / Trans ID ซ้ำกับข้อมูลในระบบ
                          </div>
                          <div className="text-amber-800">
                            พบรายการซ้ำกับฐานข้อมูล{' '}
                            <strong className="font-mono-nums">
                              {duplicateAnalysis.duplicateExistingCount}
                            </strong>{' '}
                            รายการ · ซ้ำภายในไฟล์เดียวกัน{' '}
                            <strong className="font-mono-nums">
                              {duplicateAnalysis.duplicateInternalCount}
                            </strong>{' '}
                            รายการ · รายการใหม่{' '}
                            <strong className="font-mono-nums">
                              {duplicateAnalysis.newCount}
                            </strong>{' '}
                            รายการ
                          </div>
                          {duplicateAnalysis.overlappingRepNos.length > 0 && (
                            <div className="text-amber-800 font-mono-nums">
                              REP No. ที่พบซ้ำ: {duplicateAnalysis.overlappingRepNos.join(', ')}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                        <label
                          className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-colors ${
                            duplicatePolicy === 'skip_duplicates'
                              ? 'bg-white border-teal-600'
                              : 'bg-white/70 border-amber-200 hover:bg-white'
                          }`}
                        >
                          <input
                            type="radio"
                            name="dmisDupPolicy"
                            checked={duplicatePolicy === 'skip_duplicates'}
                            onChange={() => setDuplicatePolicy('skip_duplicates')}
                            className="mt-0.5 accent-teal-700"
                          />
                          <div className="text-xs">
                            <div className="font-semibold text-slate-900">
                              ข้ามรายการซ้ำ (นำเข้าเฉพาะรายการใหม่ {duplicateAnalysis.newCount}{' '}
                              รายการ)
                            </div>
                            <div className="text-slate-500 mt-0.5">
                              คงข้อมูลเดิมที่มีในระบบไว้ ไม่บันทึกซ้ำซ้อน
                            </div>
                          </div>
                        </label>

                        <label
                          className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-colors ${
                            duplicatePolicy === 'overwrite_duplicates'
                              ? 'bg-white border-teal-600'
                              : 'bg-white/70 border-amber-200 hover:bg-white'
                          }`}
                        >
                          <input
                            type="radio"
                            name="dmisDupPolicy"
                            checked={duplicatePolicy === 'overwrite_duplicates'}
                            onChange={() => setDuplicatePolicy('overwrite_duplicates')}
                            className="mt-0.5 accent-teal-700"
                          />
                          <div className="text-xs">
                            <div className="font-semibold text-slate-900">
                              บันทึกทับเฉพาะรายการซ้ำ (อัปเดต{' '}
                              {duplicateAnalysis.duplicateExistingCount} รายการ + เพิ่มใหม่{' '}
                              {duplicateAnalysis.newCount} รายการ)
                            </div>
                            <div className="text-slate-500 mt-0.5">
                              ใช้เมื่อมีไฟล์ปรับปรุงผลการจ่ายชดเชยล่าสุดจาก Krungthai Digital Health
                            </div>
                          </div>
                        </label>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 flex items-center gap-2.5 text-xs text-emerald-800">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span>
                        ตรวจสอบแล้วไม่พบข้อมูลซ้ำในฐานข้อมูล พร้อมนำเข้าทั้งหมด{' '}
                        <strong className="font-mono-nums">{duplicateAnalysis.newCount}</strong>{' '}
                        รายการ (รูปแบบที่ตรวจพบ:{' '}
                        {parsedResult.detectedLayout === 'FLAT_TABLE'
                          ? 'ตารางรายการเดี่ยว'
                          : parsedResult.detectedLayout === 'GROUPED_PARENT_CHILD'
                            ? 'จัดกลุ่ม Trans ID และรายการย่อย'
                            : `หลายชีต (${parsedResult.sheetNamesProcessed.join(', ')})`}
                        )
                      </span>
                    </div>
                  )}

                  {/* Preview Table */}
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">
                        ตัวอย่างข้อมูลที่อ่านได้ ({duplicateAnalysis.rows.length} รายการ)
                      </span>
                      <span className="text-slate-500">
                        แสดงสูงสุด 100 แถวแรกสำหรับการตรวจสอบ
                      </span>
                    </div>
                    <div className="overflow-x-auto max-h-72">
                      <table className="w-full border-collapse text-xs">
                        <thead className="sticky top-0 bg-slate-100 text-slate-700 border-b border-slate-200">
                          <tr>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              สถานะนำเข้า
                            </th>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              REP No.
                            </th>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              Trans ID
                            </th>
                            <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                              ชื่อ-สกุล (PDPA)
                            </th>
                            <th className="py-2 px-3 text-left font-semibold">
                              รายการประเภทที่ขอเบิก
                            </th>
                            <th className="py-2 px-3 text-right font-semibold whitespace-nowrap">
                              เรียกเก็บ
                            </th>
                            <th className="py-2 px-3 text-right font-semibold whitespace-nowrap">
                              ชดเชย
                            </th>
                            <th className="py-2 px-3 text-center font-semibold whitespace-nowrap">
                              สถานะ
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {duplicateAnalysis.rows.slice(0, 100).map((row) => (
                            <tr
                              key={row.rowIndex}
                              className={`border-b border-slate-100 ${
                                row.status !== 'new' ? 'bg-amber-50/40' : ''
                              }`}
                            >
                              <td className="py-2 px-3 whitespace-nowrap">
                                {row.status === 'new' ? (
                                  <span className="text-emerald-700 font-medium">ใหม่</span>
                                ) : row.status === 'duplicate_existing' ? (
                                  <span className="text-amber-700 font-semibold">
                                    {duplicatePolicy === 'overwrite_duplicates'
                                      ? 'ซ้ำ · จะบันทึกทับ'
                                      : 'ซ้ำ · ข้าม'}
                                  </span>
                                ) : (
                                  <span className="text-red-600 font-medium">ซ้ำในไฟล์ · ข้าม</span>
                                )}
                              </td>
                              <td className="py-2 px-3 font-mono-nums whitespace-nowrap">
                                {row.record.repNo}
                              </td>
                              <td className="py-2 px-3 font-mono-nums whitespace-nowrap">
                                {row.record.tranId}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                {row.record.patientName || '-'}
                              </td>
                              <td className="py-2 px-3">{row.record.claimItemType}</td>
                              <td className="py-2 px-3 text-right font-mono-nums">
                                {fmtMoney(row.record.claimedAmount)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-nums text-emerald-700 font-medium">
                                {fmtMoney(row.record.compensatedAmount)}
                              </td>
                              <td className="py-2 px-3 text-center whitespace-nowrap">
                                {row.record.claimStatus}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              <div className="text-xs text-slate-500">
                {duplicateAnalysis
                  ? duplicatePolicy === 'overwrite_duplicates'
                    ? `จะนำเข้าใหม่ ${duplicateAnalysis.newCount} รายการ และบันทึกทับ ${duplicateAnalysis.duplicateExistingCount} รายการ`
                    : `จะนำเข้าใหม่ ${duplicateAnalysis.newCount} รายการ (ข้ามรายการซ้ำ ${duplicateAnalysis.duplicateExistingCount + duplicateAnalysis.duplicateInternalCount} รายการ)`
                  : 'กรุณาเลือกไฟล์ .xlsx, .xls หรือ .csv เพื่อตรวจสอบข้อมูลก่อนบันทึก'}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  disabled={
                    importing ||
                    !duplicateAnalysis ||
                    (duplicateAnalysis.newCount === 0 &&
                      (duplicatePolicy === 'skip_duplicates' ||
                        duplicateAnalysis.duplicateExistingCount === 0))
                  }
                  onClick={handleConfirmImport}
                  className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-40 rounded-lg transition-colors"
                >
                  {importing ? 'กำลังบันทึก...' : 'ยืนยันนำเข้าข้อมูล DMIS'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
