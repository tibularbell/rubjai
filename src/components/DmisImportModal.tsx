import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Upload,
  X,
} from 'lucide-react';
import {
  DmisDuplicatePolicy,
  DmisRepRecord,
  DmisRepRecordInput,
  UnitProfile,
} from '../types/report';
import {
  analyzeDmisDuplicates,
  applyFacilityToDmisRows,
  DmisDuplicateAnalysis,
  downloadDmisTemplateExcel,
  ParsedDmisFileResult,
  parseDmisRepFile,
} from '../utils/dmisImport';

export interface KnownFacilityOption {
  code: string;
  name: string;
}

interface DmisImportModalProps {
  open: boolean;
  onClose: () => void;
  unitProfile: UnitProfile | null;
  existingRecords: DmisRepRecord[];
  knownFacilities?: KnownFacilityOption[];
  initialFile?: File | null;
  onImportDmis: (params: {
    recordsToCreate: DmisRepRecordInput[];
    recordsToOverwrite: { existingId: string; data: DmisRepRecordInput }[];
  }) => Promise<void>;
  onNotify?: (msg: string) => void;
}

function fmtMoney(n: number): string {
  return n.toLocaleString('th-TH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export const DmisImportModal: React.FC<DmisImportModalProps> = ({
  open,
  onClose,
  unitProfile,
  existingRecords,
  knownFacilities = [],
  initialFile,
  onImportDmis,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [parsingFile, setParsingFile] = useState(false);
  const [parsedResult, setParsedResult] = useState<ParsedDmisFileResult | null>(null);
  const [facilityCodeInput, setFacilityCodeInput] = useState<string>(
    unitProfile?.unitCode || '05447'
  );
  const [facilityNameInput, setFacilityNameInput] = useState<string>(
    unitProfile?.unitName || 'รพ.สต. ไผ่หลิ่ว บ้านรี่ หมู่ที่ 03'
  );
  const [forceOverrideFacility, setForceOverrideFacility] = useState<boolean>(false);
  const [duplicatePolicy, setDuplicatePolicy] =
    useState<DmisDuplicatePolicy>('skip_duplicates');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const facilityQuickOptions = useMemo(() => {
    const map = new Map<string, string>();
    if (unitProfile?.unitCode) {
      map.set(unitProfile.unitCode, unitProfile.unitName || `สถานบริการ ${unitProfile.unitCode}`);
    }
    for (const opt of knownFacilities) {
      if (opt.code && !map.has(opt.code)) {
        map.set(opt.code, opt.name || `สถานบริการ ${opt.code}`);
      }
    }
    for (const r of existingRecords) {
      if (r.facilityCode && !map.has(r.facilityCode)) {
        map.set(r.facilityCode, r.facilityName || `สถานบริการ ${r.facilityCode}`);
      }
    }
    return Array.from(map.entries())
      .map(([code, name]) => ({ code, name }))
      .sort((a, b) => a.code.localeCompare(b.code));
  }, [unitProfile, knownFacilities, existingRecords]);

  const handleFileSelected = async (file: File) => {
    setImportError(null);
    setParsingFile(true);
    try {
      const defaultFac = {
        facilityCode: facilityCodeInput || unitProfile?.unitCode || '05447',
        facilityName: facilityNameInput || unitProfile?.unitName || 'รพ.สต.',
      };
      const parsed = await parseDmisRepFile(file, defaultFac);
      setParsedResult(parsed);

      if (parsed.detectedFacilityCode) {
        setFacilityCodeInput(parsed.detectedFacilityCode);
      }
      if (parsed.detectedFacilityName) {
        setFacilityNameInput(parsed.detectedFacilityName);
      }
      setForceOverrideFacility(false);
      setDuplicatePolicy('skip_duplicates');
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'ไม่สามารถอ่านไฟล์ DMIS ที่เลือกได้'
      );
    } finally {
      setParsingFile(false);
    }
  };

  useEffect(() => {
    if (open && initialFile) {
      handleFileSelected(initialFile);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialFile]);

  const resolvedRows = useMemo(() => {
    if (!parsedResult) return [];
    return applyFacilityToDmisRows(
      parsedResult.rows,
      facilityCodeInput,
      facilityNameInput,
      forceOverrideFacility || !parsedResult.hasFacilityColumn
    );
  }, [parsedResult, facilityCodeInput, facilityNameInput, forceOverrideFacility]);

  const duplicateAnalysis: DmisDuplicateAnalysis | null = useMemo(() => {
    if (!parsedResult || resolvedRows.length === 0) return null;
    return analyzeDmisDuplicates(resolvedRows, existingRecords);
  }, [parsedResult, resolvedRows, existingRecords]);

  const resolvedFacilityCount = useMemo(() => {
    return new Set(resolvedRows.map((r) => r.facilityCode).filter(Boolean)).size;
  }, [resolvedRows]);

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
      onClose();
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'เกิดข้อผิดพลาดขณะบันทึกข้อมูล DMIS'
      );
    } finally {
      setImporting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              นำเข้าไฟล์ Seamless For DMIS · Krungthai Digital Health (REP Individual)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              รองรับไฟล์ Excel (.xlsx / .xls) และ CSV (.csv) ทั้งแบบไฟล์เดียวหลายสถานบริการหรือแยกทีละสถานบริการ
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
            aria-label="ปิดหน้าต่าง"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {/* File Dropzone */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer.files?.[0];
              if (file) handleFileSelected(file);
            }}
            className="border border-dashed border-slate-300 bg-slate-50/70 rounded-xl p-5 text-center"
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
            <Upload className="w-6 h-6 text-teal-700 mx-auto mb-2" />
            <div className="text-sm font-medium text-slate-900 mb-1">
              {parsingFile
                ? 'กำลังอ่านและวิเคราะห์โครงสร้างไฟล์...'
                : parsedResult
                  ? `ไฟล์ที่เลือก: ${parsedResult.fileName}`
                  : 'ลากไฟล์มาวางที่นี่ หรือคลิกเพื่อเลือกไฟล์รายงาน DMIS'}
            </div>
            <div className="text-xs text-slate-500 mb-3">
              อ่านคอลัมน์สถานบริการ (รหัส/ชื่อ รพ.สต.), REP No., Trans ID, กองทุน, PID (PDPA), ชื่อ-สกุล, สิทธิ,
              วันรับบริการ, รายการประเภทที่ขอเบิก, เรียกเก็บ, ชดเชย, ไม่ชดเชย, สถานะ, หมายเหตุ / DENY CODE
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

          {/* Facility Assignment / Override Box */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <Building2 className="w-4 h-4 text-teal-700" />
                <span>กำหนดสถานบริการสำหรับไฟล์ที่นำเข้า (รพ.สต. / หน่วยบริการ)</span>
              </div>
              {parsedResult && (
                <span className="text-xs font-medium text-teal-800">
                  {parsedResult.hasFacilityColumn
                    ? `ตรวจพบคอลัมน์สถานบริการในไฟล์ (${parsedResult.detectedFacilityCount} แห่ง)`
                    : 'ไม่พบคอลัมน์สถานบริการในตาราง — ใช้ค่าที่ระบุนี้กับทุกแถว'}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  รหัสสถานบริการ (HCODE / รหัส รพ.สต.)
                </label>
                <input
                  type="text"
                  value={facilityCodeInput}
                  onChange={(e) => setFacilityCodeInput(e.target.value)}
                  placeholder="เช่น 05447"
                  maxLength={20}
                  className="w-full px-3 py-1.5 text-xs font-mono-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  ชื่อสถานบริการ
                </label>
                <input
                  type="text"
                  value={facilityNameInput}
                  onChange={(e) => setFacilityNameInput(e.target.value)}
                  placeholder="เช่น รพ.สต. ไผ่หลิ่ว บ้านรี่ หมู่ที่ 03"
                  maxLength={200}
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
                />
              </div>
            </div>

            {facilityQuickOptions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-500 mr-1">เลือกด่วน:</span>
                {facilityQuickOptions.map((opt) => (
                  <button
                    key={opt.code}
                    type="button"
                    onClick={() => {
                      setFacilityCodeInput(opt.code);
                      setFacilityNameInput(opt.name);
                    }}
                    className={`px-2 py-1 rounded border transition-colors ${
                      facilityCodeInput === opt.code
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <span className="font-mono-nums font-semibold mr-1">{opt.code}</span>
                    {opt.name}
                  </button>
                ))}
              </div>
            )}

            {parsedResult?.hasFacilityColumn && (
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={forceOverrideFacility}
                  onChange={(e) => setForceOverrideFacility(e.target.checked)}
                  className="accent-teal-700"
                />
                <span>ใช้รหัสและชื่อสถานบริการด้านบนเขียนทับทุกแถวในไฟล์นี้</span>
              </label>
            )}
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

          {parsedResult && duplicateAnalysis && resolvedRows.length > 0 && (
            <>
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
                    รายการ · แยกเป็น{' '}
                    <strong className="font-mono-nums">{resolvedFacilityCount}</strong> สถานบริการ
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
                <div className="overflow-x-auto max-h-64">
                  <table className="w-full border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-100 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                          สถานะนำเข้า
                        </th>
                        <th className="py-2 px-3 text-left font-semibold whitespace-nowrap">
                          สถานบริการ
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
                          <td className="py-2 px-3 whitespace-nowrap">
                            <span className="font-mono-nums font-semibold text-teal-800 mr-1">
                              {row.record.facilityCode}
                            </span>
                            <span className="text-slate-600 truncate max-w-[140px] inline-block align-bottom">
                              {row.record.facilityName}
                            </span>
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
              onClick={onClose}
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
  );
};
