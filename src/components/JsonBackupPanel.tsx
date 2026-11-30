import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  DatabaseBackup,
  Download,
  FileJson,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  ClaimRecord,
  RepTransaction,
  SsoSubmission,
  UnitProfile,
} from '../types/report';
import {
  downloadJsonBackup,
  ParsedJsonBackup,
  parseJsonBackupFile,
  RphstBackupPayload,
} from '../utils/jsonBackup';

interface JsonBackupPanelProps {
  unitProfile: UnitProfile | null;
  records: ClaimRecord[];
  repTransactions: RepTransaction[];
  submissions: SsoSubmission[];
  onRestoreBackup: (
    payload: RphstBackupPayload,
    options: { mode: 'replace' | 'append'; restoreUnitProfile: boolean }
  ) => Promise<void>;
  onNotify?: (msg: string) => void;
}

function fmtMoney(n: number): string {
  return n.toLocaleString('th-TH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('th-TH');
  } catch {
    return iso;
  }
}

export const JsonBackupPanel: React.FC<JsonBackupPanelProps> = ({
  unitProfile,
  records,
  repTransactions,
  submissions,
  onRestoreBackup,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [parsedBackup, setParsedBackup] = useState<ParsedJsonBackup | null>(null);
  const [selectedFileName, setSelectedFileName] = useState<string>('');
  const [restoreMode, setRestoreMode] = useState<'replace' | 'append'>('replace');
  const [restoreUnitProfile, setRestoreUnitProfile] = useState<boolean>(true);
  const [restoring, setRestoring] = useState<boolean>(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreSuccess, setRestoreSuccess] = useState<string | null>(null);

  const handleExportBackup = () => {
    setBackupMsg(null);
    const res = downloadJsonBackup({
      unitProfile,
      claimRecords: records,
      repTransactions,
      ssoSubmissions: submissions,
    });
    const kb = (res.byteSize / 1024).toFixed(1);
    const msg = `สร้างไฟล์สำรองข้อมูลเรียบร้อย: ${res.filename} (${res.recordCount} งวด, ${res.txCount} รายการรายเคส, ${kb} KB)`;
    setBackupMsg(msg);
    onNotify?.(`ดาวน์โหลดไฟล์สำรอง .json เรียบร้อย: ${res.filename}`);
  };

  const handleSelectFile = async (file: File) => {
    setRestoreError(null);
    setRestoreSuccess(null);
    setSelectedFileName(file.name);
    try {
      const parsed = await parseJsonBackupFile(file);
      setParsedBackup(parsed);
      setRestoreUnitProfile(Boolean(parsed.payload.unitProfile));
    } catch (err) {
      setParsedBackup(null);
      setRestoreError(err instanceof Error ? err.message : 'ไม่สามารถอ่านไฟล์สำรอง .json ได้');
    }
  };

  const handleConfirmRestore = async () => {
    if (!parsedBackup || restoring) return;
    setRestoring(true);
    setRestoreError(null);
    setRestoreSuccess(null);
    try {
      await onRestoreBackup(parsedBackup.payload, {
        mode: restoreMode,
        restoreUnitProfile,
      });
      const msg = `กู้คืนข้อมูลจาก ${selectedFileName} สำเร็จ (${parsedBackup.summary.recordCount} งวด, ${parsedBackup.summary.txCount} รายการรายเคส)`;
      setRestoreSuccess(msg);
      setParsedBackup(null);
      setSelectedFileName('');
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      onNotify?.(msg);
    } catch (err) {
      setRestoreError(
        err instanceof Error ? err.message : 'เกิดข้อผิดพลาดระหว่างนำข้อมูลกลับมาใช้'
      );
    } finally {
      setRestoring(false);
    }
  };

  return (
    <section
      id="json-backup-section"
      aria-label="ระบบสำรองและการนำกลับมาใช้แบบ .json"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
            <DatabaseBackup className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              ระบบสำรองและการนำกลับมาใช้แบบไฟล์ .json (Backup &amp; Restore)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              สำรองข้อมูลทั้งหน่วยงาน (ตั้งค่า รพ.สต., ตาราง V.3 5367 และรายการ REP รายเคส) เก็บไว้ที่เครื่องหรือย้ายข้ามบัญชีได้อย่างปลอดภัย
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Left: Export JSON Backup */}
        <div className="border border-slate-200 rounded-xl p-5 bg-slate-50/50 space-y-4">
          <div className="flex items-center gap-2">
            <FileJson className="w-4 h-4 text-teal-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              1. สำรองข้อมูลระบบออกเป็นไฟล์ .json
            </h3>
          </div>

          <div className="grid grid-cols-3 gap-3 bg-white border border-slate-200 rounded-lg p-3.5 text-xs">
            <div>
              <div className="text-slate-500">รหัสหน่วยบริการ</div>
              <div className="font-mono-nums font-semibold text-slate-900 mt-0.5">
                {unitProfile?.unitCode || '-'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">จำนวนงวด V.3</div>
              <div className="font-mono-nums font-semibold text-slate-900 mt-0.5">
                {records.length.toLocaleString('th-TH')} งวด
              </div>
            </div>
            <div>
              <div className="text-slate-500">รายการรายเคส REP</div>
              <div className="font-mono-nums font-semibold text-slate-900 mt-0.5">
                {repTransactions.length.toLocaleString('th-TH')} รายการ
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-600 leading-relaxed">
            ไฟล์สำรองจะเก็บรักษาข้อมูลตั้งค่า รพ.สต., ยอดพึงรับ-พึงจ่ายรายงวด, หมายเหตุ และข้อมูลผู้ป่วยส่วนปกติ/อุทธรณ์ครบถ้วน
            (ไม่รวมรหัส API Key เพื่อความปลอดภัย)
          </p>

          {backupMsg && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-3 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{backupMsg}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleExportBackup}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            ดาวน์โหลดไฟล์สำรองข้อมูล (.json)
          </button>
        </div>

        {/* Right: Restore from JSON Backup */}
        <div className="border border-slate-200 rounded-xl p-5 bg-slate-50/50 space-y-4">
          <div className="flex items-center gap-2">
            <RotateCcw className="w-4 h-4 text-sky-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              2. นำข้อมูลจากไฟล์ .json กลับมาใช้งาน (Restore)
            </h3>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleSelectFile(f);
            }}
          />

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) handleSelectFile(f);
            }}
            className="border-2 border-dashed border-slate-300 rounded-lg p-4 text-center bg-white"
          >
            <p className="text-xs text-slate-600 mb-3">
              ลากไฟล์สำรอง <span className="font-mono font-medium">.json</span> มาวางที่นี่ หรือเลือกไฟล์จากเครื่อง
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              เลือกไฟล์สำรอง (.json)
            </button>
          </div>

          {restoreError && (
            <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{restoreError}</span>
            </div>
          )}

          {restoreSuccess && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-3 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{restoreSuccess}</span>
            </div>
          )}

          {parsedBackup && (
            <div className="bg-white border border-sky-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 text-xs">
                <span className="font-semibold text-slate-900">
                  ตรวจสอบไฟล์: {selectedFileName}
                </span>
                <span className="font-mono-nums text-slate-500">
                  สำรองเมื่อ {fmtDateTime(parsedBackup.summary.exportedAt)}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                <div>
                  <span className="text-slate-500 block">หน่วยงาน</span>
                  <span className="font-medium text-slate-900 font-mono-nums">
                    {parsedBackup.summary.unitCode} · {parsedBackup.summary.unitName}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">งวด / รายเคส REP</span>
                  <span className="font-semibold text-slate-900 font-mono-nums">
                    {parsedBackup.summary.recordCount} งวด · {parsedBackup.summary.txCount} เคส
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">ยอดรับจริงรวม</span>
                  <span className="font-semibold text-emerald-700 font-mono-nums">
                    ฿{fmtMoney(parsedBackup.summary.totalReceived)}
                  </span>
                </div>
              </div>

              {parsedBackup.warnings.length > 0 && (
                <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
                  {parsedBackup.warnings.join(' · ')}
                </div>
              )}

              <div className="space-y-2 pt-1 text-xs text-slate-700">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="font-semibold">รูปแบบการกู้คืน:</span>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="restoreMode"
                      checked={restoreMode === 'replace'}
                      onChange={() => setRestoreMode('replace')}
                    />
                    แทนที่ข้อมูลเดิมทั้งหมด
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="restoreMode"
                      checked={restoreMode === 'append'}
                      onChange={() => setRestoreMode('append')}
                    />
                    เพิ่มต่อท้ายข้อมูลเดิม
                  </label>
                </div>

                {parsedBackup.payload.unitProfile && (
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={restoreUnitProfile}
                      onChange={(e) => setRestoreUnitProfile(e.target.checked)}
                    />
                    กู้คืนข้อมูลตั้งค่าหน่วยงาน (HCODE / ชื่อ รพ.สต. / สสอ.) จากไฟล์ด้วย
                  </label>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={restoring}
                  onClick={() => {
                    setParsedBackup(null);
                    setSelectedFileName('');
                    if (fileInputRef.current) fileInputRef.current.value = '';
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  disabled={restoring}
                  onClick={handleConfirmRestore}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {restoring ? 'กำลังนำข้อมูลกลับเข้า Firestore...' : 'ยืนยันนำข้อมูลกลับมาใช้'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
