import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Upload,
  X,
} from 'lucide-react';
import { ClaimRecord, ClaimRecordInput, RepTransactionInput } from '../types/report';
import {
  downloadSampleTemplateExcel,
  getSampleRepTransactions,
  getSampleV3Rows,
  ParsedExcelResult,
  parseExcelOrCsvFile,
} from '../utils/excelV3';

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
  existingRecords?: ClaimRecord[];
  existingCount?: number;
  onConfirmImport: (
    rows: ClaimRecordInput[],
    mode: 'append' | 'replace',
    transactions?: RepTransactionInput[]
  ) => Promise<void>;
}

interface RowDuplicateStatus {
  isDupWithDb: boolean;
  isDupInFile: boolean;
  repCode: string;
  matchedLabel: string;
}

function normalizePeriodLabel(raw: string): string {
  return (raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function extractRepCode(raw: string): string {
  const match = (raw || '').match(/\b((?:6\d|7\d)(?:0[1-9]|1[0-2])\d{3,})\b/);
  return match ? match[1] : '';
}

function isMatchingPeriod(
  a: { reportPeriod: string; monthKey: string; seqNo: number },
  b: { reportPeriod: string; monthKey: string; seqNo: number }
): { matched: boolean; repCode: string } {
  const repA = extractRepCode(a.reportPeriod);
  const repB = extractRepCode(b.reportPeriod);

  if (repA && repB) {
    return { matched: repA === repB, repCode: repA === repB ? repA : '' };
  }

  const normA = normalizePeriodLabel(a.reportPeriod);
  const normB = normalizePeriodLabel(b.reportPeriod);
  if (normA && normB && normA === normB) {
    return { matched: true, repCode: repA || repB };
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
    return { matched: true, repCode: '' };
  }

  return { matched: false, repCode: '' };
}

export const ImportModal: React.FC<ImportModalProps> = ({
  open,
  onClose,
  existingRecords = [],
  existingCount,
  onConfirmImport,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<ParsedExcelResult | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [mode, setMode] = useState<'append' | 'replace'>('replace');
  const [duplicateAction, setDuplicateAction] = useState<'skip' | 'allow'>('skip');
  const [confirmDuplicateChecked, setConfirmDuplicateChecked] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const dbCount = existingCount ?? existingRecords.length;

  const duplicateAnalysis = useMemo(() => {
    if (!parsed || parsed.records.length === 0) {
      return {
        statuses: [] as RowDuplicateStatus[],
        dupWithDbCount: 0,
        dupInFileCount: 0,
        uniqueDuplicateLabels: [] as string[],
        uniqueNewCount: 0,
      };
    }

    const statuses: RowDuplicateStatus[] = [];
    const seenInFile: ClaimRecordInput[] = [];
    const dupLabelSet = new Set<string>();
    let dupWithDbCount = 0;
    let dupInFileCount = 0;

    for (const row of parsed.records) {
      let isDupWithDb = false;
      let isDupInFile = false;
      let repCode = extractRepCode(row.reportPeriod);
      let matchedLabel = '';

      for (const dbRow of existingRecords) {
        const res = isMatchingPeriod(row, dbRow);
        if (res.matched) {
          isDupWithDb = true;
          if (res.repCode) repCode = res.repCode;
          matchedLabel = dbRow.reportPeriod || row.reportPeriod;
          break;
        }
      }

      for (const prevRow of seenInFile) {
        const res = isMatchingPeriod(row, prevRow);
        if (res.matched) {
          isDupInFile = true;
          if (res.repCode) repCode = res.repCode;
          if (!matchedLabel) matchedLabel = prevRow.reportPeriod || row.reportPeriod;
          break;
        }
      }

      if (isDupWithDb) dupWithDbCount++;
      if (isDupInFile) dupInFileCount++;
      if (isDupWithDb || isDupInFile) {
        dupLabelSet.add(repCode ? `REP ${repCode}` : row.reportPeriod || `งวดที่ ${row.seqNo}`);
      } else {
        seenInFile.push(row);
      }

      statuses.push({
        isDupWithDb,
        isDupInFile,
        repCode,
        matchedLabel,
      });
    }

    // Count rows that remain after deduplicating according to current mode
    const uniqueNewCount = statuses.filter((st) => {
      if (st.isDupInFile) return false;
      if (mode === 'append' && st.isDupWithDb) return false;
      return true;
    }).length;

    return {
      statuses,
      dupWithDbCount,
      dupInFileCount,
      uniqueDuplicateLabels: Array.from(dupLabelSet),
      uniqueNewCount,
    };
  }, [parsed, existingRecords, mode]);

  if (!open) return null;

  const hasAnyDuplicate =
    duplicateAnalysis.dupWithDbCount > 0 || duplicateAnalysis.dupInFileCount > 0;
  const requiresDuplicateHandling =
    duplicateAnalysis.dupInFileCount > 0 ||
    (mode === 'append' && duplicateAnalysis.dupWithDbCount > 0);

  const effectiveImportCounts = (() => {
    if (!parsed) return { recordsCount: 0 };
    if (!requiresDuplicateHandling || duplicateAction === 'allow') {
      return { recordsCount: parsed.records.length };
    }
    return { recordsCount: duplicateAnalysis.uniqueNewCount };
  })();

  const isSubmitBlockedByDuplicate =
    requiresDuplicateHandling &&
    ((duplicateAction === 'skip' && effectiveImportCounts.recordsCount === 0) ||
      (duplicateAction === 'allow' && !confirmDuplicateChecked));

  const resetFileState = () => {
    setParsed(null);
    setFileName('');
    setDuplicateAction('skip');
    setConfirmDuplicateChecked(false);
    setErrorMsg(null);
  };

  const handleClose = () => {
    resetFileState();
    onClose();
  };

  const handleFile = async (file: File) => {
    setErrorMsg(null);
    setDuplicateAction('skip');
    setConfirmDuplicateChecked(false);
    setFileName(file.name);
    try {
      const result = await parseExcelOrCsvFile(file);
      setParsed(result);
    } catch (err) {
      setParsed(null);
      setErrorMsg(err instanceof Error ? err.message : 'ไม่สามารถอ่านไฟล์ Excel ได้');
    }
  };

  const handleLoadBuiltInSample = () => {
    setErrorMsg(null);
    setDuplicateAction('skip');
    setConfirmDuplicateChecked(false);
    setFileName('ตัวอย่างไฟล์นำเข้า_REP_รพสต.xlsx');
    const sampleTxs = getSampleRepTransactions();
    setParsed({
      records: getSampleV3Rows(),
      transactions: sampleTxs,
      warnings: [],
      detectedFormat: 'NHSO_REP_STATEMENT',
      rawTransactionCount: sampleTxs.length,
      detectedHcode: '01747',
    });
  };

  const handleSubmit = async () => {
    if (!parsed || parsed.records.length === 0 || isSubmitBlockedByDuplicate) return;

    let rowsToImport = parsed.records;
    let transactionsToImport = parsed.transactions;

    if (requiresDuplicateHandling && duplicateAction === 'skip') {
      const keptRecords: ClaimRecordInput[] = [];
      const keptPeriodSet = new Set<string>();

      parsed.records.forEach((row, idx) => {
        const st = duplicateAnalysis.statuses[idx];
        const shouldSkip = st?.isDupInFile || (mode === 'append' && st?.isDupWithDb);
        if (!shouldSkip) {
          keptRecords.push(row);
          keptPeriodSet.add(normalizePeriodLabel(row.reportPeriod));
        }
      });

      rowsToImport = keptRecords;
      if (parsed.transactions && parsed.transactions.length > 0) {
        transactionsToImport = parsed.transactions.filter((tx) =>
          keptPeriodSet.has(normalizePeriodLabel(tx.reportPeriod))
        );
      }
    }

    if (rowsToImport.length === 0) return;

    setImporting(true);
    setErrorMsg(null);
    try {
      await onConfirmImport(rowsToImport, mode, transactionsToImport);
      resetFileState();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'เกิดข้อผิดพลาดระหว่างบันทึกข้อมูล');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full p-6 my-8">
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200 mb-5">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              นำเข้าไฟล์ Excel / CSV (ไฟล์ Statement REP สปสช. และ V.3 5367)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              รองรับไฟล์รายเคส REP (TRAN_ID, HN, เรียกเก็บ, กองทุน IP/HC/AE/PP/FS, ยอดชดเชยทั้งสิ้น) และตารางสรุป V.3 5367
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="ปิดหน้าต่างนำเข้า"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* File Drop Zone */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) handleFile(f);
          }}
          className="border-2 border-dashed border-slate-300 rounded-xl p-6 text-center bg-slate-50/70 mb-4"
        >
          <FileSpreadsheet className="w-8 h-8 text-teal-700 mx-auto mb-2" />
          <p className="text-sm font-medium text-slate-800 mb-1">
            ลากไฟล์ .xlsx, .xls หรือ .csv มาวางที่นี่ หรือเลือกไฟล์จากเครื่อง
          </p>
          <p className="text-xs text-slate-500 mb-4">
            ระบบจะตรวจสอบเลขงวดซ้ำอัตโนมัติ ข้ามแถว &quot;รวม&quot; ท้ายตาราง และแปลงงวดเป็นรายเดือนเพื่อสรุปผล
          </p>

          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
              e.target.value = '';
            }}
          />

          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              เลือกไฟล์ Excel / CSV
            </button>
            <button
              type="button"
              onClick={() => downloadSampleTemplateExcel()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              ดาวน์โหลดไฟล์ตัวอย่าง (.xlsx)
            </button>
            <button
              type="button"
              onClick={handleLoadBuiltInSample}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg whitespace-nowrap shrink-0"
            >
              จำลองข้อมูลตัวอย่าง REP
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-start gap-2.5 p-3 mb-4 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {parsed && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-lg px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>
                  อ่านไฟล์ <strong>{fileName}</strong> สำเร็จ ·{' '}
                  {parsed.rawTransactionCount ? (
                    <>
                      พบ <strong className="font-mono-nums">{parsed.rawTransactionCount}</strong>{' '}
                      ธุรกรรมรายเคส (จัดกลุ่มได้{' '}
                      <strong className="font-mono-nums">{parsed.records.length}</strong> งวด REP)
                    </>
                  ) : (
                    <>
                      พบ <strong className="font-mono-nums">{parsed.records.length}</strong> งวด
                    </>
                  )}
                  {parsed.detectedHcode ? (
                    <> · HCODE <strong className="font-mono-nums">{parsed.detectedHcode}</strong></>
                  ) : null}
                </span>
              </div>
            </div>

            {parsed.warnings.length > 0 && (
              <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                {parsed.warnings.join(' · ')}
              </div>
            )}

            {/* Duplicate Period Warning Banner */}
            {hasAnyDuplicate && (
              <div
                role="alert"
                className={`rounded-lg p-3.5 border text-xs space-y-2 ${
                  requiresDuplicateHandling
                    ? 'bg-red-50 border-red-200 text-red-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      requiresDuplicateHandling ? 'text-red-600' : 'text-amber-600'
                    }`}
                  />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      {duplicateAnalysis.dupInFileCount > 0 && duplicateAnalysis.dupWithDbCount > 0
                        ? `คำเตือน: พบเลขงวดซ้ำในไฟล์ (${duplicateAnalysis.dupInFileCount} รายการ) และซ้ำกับฐานข้อมูลเดิม (${duplicateAnalysis.dupWithDbCount} รายการ)`
                        : duplicateAnalysis.dupInFileCount > 0
                          ? `คำเตือน: พบเลขงวดซ้ำกันเองภายในไฟล์ที่นำเข้า ${duplicateAnalysis.dupInFileCount} รายการ`
                          : mode === 'append'
                            ? `คำเตือน: พบเลขงวดซ้ำกับข้อมูลเดิมในฐานข้อมูล ${duplicateAnalysis.dupWithDbCount} รายการ`
                            : `แจ้งเตือน: พบเลขงวดตรงกับข้อมูลเดิมในฐานข้อมูล ${duplicateAnalysis.dupWithDbCount} รายการ`}
                    </div>
                    <div className="leading-relaxed">
                      รายการงวดที่พบซ้ำ:{' '}
                      <span className="font-mono-nums font-medium">
                        {duplicateAnalysis.uniqueDuplicateLabels.slice(0, 5).join(', ')}
                        {duplicateAnalysis.uniqueDuplicateLabels.length > 5
                          ? ` และอีก ${duplicateAnalysis.uniqueDuplicateLabels.length - 5} งวด`
                          : ''}
                      </span>
                      {mode === 'replace' && duplicateAnalysis.dupInFileCount === 0 && (
                        <span className="block mt-1 text-amber-800">
                          ขณะนี้เลือกโหมด &quot;แทนที่ข้อมูลตารางเดิมทั้งหมด&quot; ระบบจะเขียนทับข้อมูลเดิมด้วยไฟล์นี้
                          (หากต้องการเก็บข้อมูลเดิมไว้ กรุณาตรวจสอบตัวเลือกด้านล่าง)
                        </span>
                      )}
                      {requiresDuplicateHandling && (
                        <span className="block mt-1">
                          การนำเข้าเลขงวดซ้ำซ้อนอาจทำให้ยอดพึงรับ ยอดชดเชย และจำนวนเคสบนแดชบอร์ดถูกนับซ้ำ
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Resolution controls when duplicates can cause double counting */}
                {requiresDuplicateHandling && (
                  <div className="pt-2.5 mt-2 border-t border-red-200/80 space-y-2 pl-6">
                    <div className="font-semibold">เลือกวิธีจัดการเลขงวดที่ซ้ำ:</div>
                    <div className="flex flex-col gap-1.5">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="duplicateResolution"
                          checked={duplicateAction === 'skip'}
                          onChange={() => {
                            setDuplicateAction('skip');
                            setConfirmDuplicateChecked(false);
                          }}
                          className="text-teal-700"
                        />
                        <span>
                          ข้ามงวดที่มีเลขงวดซ้ำ (แนะนำ — นำเข้าเฉพาะงวดใหม่ที่ไม่ซ้ำ{' '}
                          <strong className="font-mono-nums">
                            {duplicateAnalysis.uniqueNewCount}
                          </strong>{' '}
                          จาก <span className="font-mono-nums">{parsed.records.length}</span> งวด)
                        </span>
                      </label>
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="duplicateResolution"
                          checked={duplicateAction === 'allow'}
                          onChange={() => setDuplicateAction('allow')}
                          className="text-red-700"
                        />
                        <span>
                          นำเข้าทั้งหมดรวมงวดที่ซ้ำ ({parsed.records.length} งวด)
                        </span>
                      </label>
                    </div>

                    {duplicateAction === 'allow' && (
                      <label className="inline-flex items-center gap-2 pt-1 text-red-800 font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={confirmDuplicateChecked}
                          onChange={(e) => setConfirmDuplicateChecked(e.target.checked)}
                          className="rounded border-red-400 text-red-700 focus:ring-red-600"
                        />
                        <span>
                          รับทราบคำเตือนและยืนยันบันทึกข้อมูลที่มีเลขงวดซ้ำลงฐานข้อมูล
                        </span>
                      </label>
                    )}

                    {duplicateAction === 'skip' && duplicateAnalysis.uniqueNewCount === 0 && (
                      <div className="text-red-700 font-medium">
                        ไม่พบงวดใหม่ที่ไม่ซ้ำในไฟล์นี้ กรุณาเลือกโหมด &quot;แทนที่ข้อมูลตารางเดิมทั้งหมด&quot; หรือเลือกยืนยันนำเข้าทั้งหมด
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Preview Table */}
            <div className="border border-slate-200 rounded-lg overflow-hidden max-h-60 overflow-y-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-2 text-center border-b border-slate-200">ลำดับ</th>
                    <th className="px-2.5 py-2 text-left border-b border-slate-200">รายงานงวด</th>
                    <th className="px-2.5 py-2 text-center border-b border-slate-200">เดือนสรุป</th>
                    <th className="px-2.5 py-2 text-left border-b border-slate-200">สถานะเลขงวด</th>
                    <th className="px-2.5 py-2 text-right border-b border-slate-200">เคสทั้งหมด</th>
                    <th className="px-2.5 py-2 text-right border-b border-slate-200">เรียกเก็บ</th>
                    <th className="px-2.5 py-2 text-right border-b border-slate-200">ได้รับจริงรวม</th>
                    <th className="px-2.5 py-2 text-right border-b border-slate-200">ยอดพึงจ่าย</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {parsed.records.slice(0, 30).map((row, idx) => {
                    const st = duplicateAnalysis.statuses[idx];
                    const isDup = st?.isDupInFile || st?.isDupWithDb;
                    const willSkip =
                      requiresDuplicateHandling &&
                      duplicateAction === 'skip' &&
                      (st?.isDupInFile || (mode === 'append' && st?.isDupWithDb));

                    return (
                      <tr
                        key={idx}
                        className={
                          willSkip
                            ? 'bg-red-50/50 text-slate-400 line-through decoration-red-300'
                            : isDup
                              ? 'bg-amber-50/50'
                              : ''
                        }
                      >
                        <td className="px-2.5 py-1.5 text-center font-mono-nums">{row.seqNo}</td>
                        <td className="px-2.5 py-1.5 font-medium text-slate-900">
                          {row.reportPeriod}
                        </td>
                        <td className="px-2.5 py-1.5 text-center font-mono-nums text-slate-600">
                          {row.monthKey}
                        </td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap">
                          {st?.isDupInFile ? (
                            <span className="font-semibold text-red-700">
                              ซ้ำภายในไฟล์{willSkip ? ' (จะข้าม)' : ''}
                            </span>
                          ) : st?.isDupWithDb ? (
                            <span
                              className={`font-semibold ${
                                mode === 'append' ? 'text-red-700' : 'text-amber-700'
                              }`}
                            >
                              ซ้ำกับข้อมูลในระบบ{willSkip ? ' (จะข้าม)' : ''}
                            </span>
                          ) : (
                            <span className="font-medium text-emerald-700">งวดใหม่</span>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono-nums">{row.totalCases}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono-nums">
                          {row.claimedAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono-nums text-emerald-700">
                          {row.summaryAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono-nums text-amber-700">
                          {row.payableAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Import Mode */}
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <span className="font-semibold">
                รูปแบบการบันทึก (ปัจจุบันมี {dbCount} งวด):
              </span>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="importMode"
                  checked={mode === 'replace'}
                  onChange={() => {
                    setMode('replace');
                    setConfirmDuplicateChecked(false);
                  }}
                  className="text-teal-700"
                />
                แทนที่ข้อมูลตารางเดิมทั้งหมด
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="importMode"
                  checked={mode === 'append'}
                  onChange={() => {
                    setMode('append');
                    setConfirmDuplicateChecked(false);
                  }}
                  className="text-teal-700"
                />
                เพิ่มต่อท้ายจากข้อมูลเดิม
              </label>
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-5 mt-5 border-t border-slate-200">
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            ปิด
          </button>
          <button
            type="button"
            disabled={
              !parsed ||
              parsed.records.length === 0 ||
              importing ||
              isSubmitBlockedByDuplicate ||
              effectiveImportCounts.recordsCount === 0
            }
            onClick={handleSubmit}
            className="px-5 py-2 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            {importing
              ? 'กำลังนำเข้าข้อมูลลง Firestore...'
              : `ยืนยันนำเข้า ${effectiveImportCounts.recordsCount} รายการ`}
          </button>
        </div>
      </div>
    </div>
  );
};
