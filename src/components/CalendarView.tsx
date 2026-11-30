import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import {
  ClaimRecord,
  computeDashboardKpis,
  computeMonthlySummaries,
  computeRecordReceived,
  formatMonthKeyThai,
  RepTransaction,
  SCHEMA_LIMITS,
} from '../types/report';

interface CalendarViewProps {
  records: ClaimRecord[];
  repTransactions?: RepTransaction[];
  selectedMonth?: string;
  onSelectMonth?: (monthKey: string) => void;
  onNavigateMonthlyReport?: () => void;
}

type ScheduleStatus = 'received' | 'pending' | 'forecast';
type EventFilter = 'all' | 'received' | 'expected' | 'payable';
type LeadTimeAssumption = 'auto' | '15' | '30' | '45';

interface CalendarScheduleEvent {
  id: string;
  dateKey: string; // YYYY-MM-DD (CE)
  monthKey: string; // YYYY-MM (CE)
  day: number;
  title: string;
  subLabel: string;
  repCode: string;
  status: ScheduleStatus;
  claimedAmount: number;
  inflowAmount: number;
  outflowAmount: number;
  netCashflow: number;
  casesCount: number;
  uncompensatedCases: number;
  note: string;
  basisDescription: string;
}

const THAI_WEEKDAYS = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];

const THAI_FULL_MONTHS = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
];

function fmtCurrency(val: number): string {
  return val.toLocaleString('th-TH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtCompactBaht(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `฿${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `฿${(abs / 1_000).toFixed(0)}k`;
  if (abs >= 1_000) return `฿${(abs / 1_000).toFixed(1)}k`;
  return `฿${Math.round(abs).toLocaleString('th-TH')}`;
}

function fmtInt(val: number): string {
  return Math.round(val).toLocaleString('th-TH');
}

function normalizeAdMonthKey(rawMonthKey: string): { year: number; month: number; key: string } | null {
  if (!SCHEMA_LIMITS.MONTH_KEY_REGEX.test(rawMonthKey)) return null;
  const rawY = Number(rawMonthKey.slice(0, 4));
  const m = Number(rawMonthKey.slice(5, 7));
  if (!Number.isFinite(rawY) || !Number.isFinite(m) || m < 1 || m > 12) return null;
  const adY = rawY >= 2400 ? rawY - 543 : rawY;
  return { year: adY, month: m, key: `${adY}-${String(m).padStart(2, '0')}` };
}

function addMonthsToKey(monthKey: string, offset: number): string {
  const parsed = normalizeAdMonthKey(monthKey);
  const now = new Date();
  const baseY = parsed?.year ?? now.getFullYear();
  const baseM = parsed?.month ?? now.getMonth() + 1;
  const d = new Date(baseY, baseM - 1 + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatFullThaiMonthHeader(monthKey: string): string {
  const parsed = normalizeAdMonthKey(monthKey);
  if (!parsed) return monthKey;
  const name = THAI_FULL_MONTHS[parsed.month - 1] ?? '';
  return `${name} พ.ศ. ${parsed.year + 543}`;
}

function formatThaiDateLabel(dateKey: string): string {
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateKey;
  const [y, m, d] = parts;
  const mName = THAI_FULL_MONTHS[m - 1] ?? '';
  return `${d} ${mName} ${y + 543}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toDateKey(year: number, month1to12: number, day: number): string {
  return `${year}-${pad2(month1to12)}-${pad2(day)}`;
}

function daysInMonth(year: number, month1to12: number): number {
  return new Date(year, month1to12, 0).getDate();
}

function addDaysToDate(year: number, month1to12: number, day: number, addDays: number): Date {
  return new Date(year, month1to12 - 1, day + addDays);
}

function extractRepCode(text: string): string {
  const match = (text || '').match(/\b((?:6\d|7\d)(?:0[1-9]|1[0-2])\d{3,})\b/);
  return match ? match[1] : '';
}

function extractExplicitDay(text: string, targetYear: number, targetMonth: number): number | null {
  const s = (text || '').trim();
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  const iso = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    let y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (y >= 2400) y -= 543;
    if (y === targetYear && m === targetMonth && d >= 1 && d <= daysInMonth(targetYear, targetMonth)) {
      return d;
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = s.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    let y = Number(dmy[3]);
    if (y >= 2400) y -= 543;
    if (y === targetYear && m === targetMonth && d >= 1 && d <= daysInMonth(targetYear, targetMonth)) {
      return d;
    }
  }

  return null;
}

function resolveBatchDay(index: number, totalInMonth: number, maxDay: number): number {
  if (totalInMonth <= 1) return Math.min(25, maxDay);
  if (totalInMonth === 2) {
    return index === 0 ? Math.min(15, maxDay) : Math.min(28, maxDay);
  }
  if (totalInMonth === 3) {
    const slots = [10, 20, Math.min(28, maxDay)];
    return slots[index] ?? Math.min(28, maxDay);
  }
  const step = Math.max(2, Math.floor((maxDay - 5) / Math.max(1, totalInMonth - 1)));
  return Math.min(maxDay, 4 + index * step);
}

function parseVisitDate(raw: string): Date | null {
  const s = (raw || '').trim();
  if (!s) return null;
  const iso = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    let y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (y >= 2400) y -= 543;
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return new Date(y, m - 1, d);
  }
  const dmy = s.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    let y = Number(dmy[3]);
    if (y >= 2400) y -= 543;
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return new Date(y, m - 1, d);
  }
  return null;
}

export const CalendarView: React.FC<CalendarViewProps> = ({
  records,
  repTransactions = [],
  selectedMonth = 'ALL',
  onSelectMonth,
  onNavigateMonthlyReport,
}) => {
  const kpis = useMemo(
    () => computeDashboardKpis(records, repTransactions),
    [records, repTransactions]
  );

  const monthlySummaries = useMemo(() => computeMonthlySummaries(records), [records]);

  const [leadAssumption, setLeadAssumption] = useState<LeadTimeAssumption>('auto');
  const [eventFilter, setEventFilter] = useState<EventFilter>('all');
  const [includeForecast, setIncludeForecast] = useState<boolean>(true);
  const [userMonthOverride, setUserMonthOverride] = useState<string | null>(null);
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null);

  const effectiveLeadDays = useMemo(() => {
    if (leadAssumption === '15') return 15;
    if (leadAssumption === '30') return 30;
    if (leadAssumption === '45') return 45;
    if (kpis.avgCompensationDays !== null && kpis.avgCompensationDays >= 5) {
      return Math.round(kpis.avgCompensationDays);
    }
    return 30;
  }, [leadAssumption, kpis.avgCompensationDays]);

  const recoveryFactor = useMemo(() => {
    if (kpis.recoveryRatePct > 0) {
      return Math.min(1, Math.max(0.1, kpis.recoveryRatePct / 100));
    }
    return 0.75;
  }, [kpis.recoveryRatePct]);

  // Build deterministic calendar events from actual ClaimRecords, RepTransactions & rolling liquidity forecasts
  const allEvents = useMemo<CalendarScheduleEvent[]>(() => {
    const events: CalendarScheduleEvent[] = [];
    const byMonth = new Map<string, ClaimRecord[]>();

    for (const rec of records) {
      const norm = normalizeAdMonthKey(rec.monthKey);
      if (!norm) continue;
      const list = byMonth.get(norm.key) ?? [];
      list.push(rec);
      byMonth.set(norm.key, list);
    }

    // Index transactions by monthKey + reportPeriod for earliest/latest service date hints
    const txByPeriod = new Map<string, RepTransaction[]>();
    for (const tx of repTransactions) {
      const norm = normalizeAdMonthKey(tx.monthKey);
      if (!norm) continue;
      const k = `${norm.key}__${tx.reportPeriod}`;
      const list = txByPeriod.get(k) ?? [];
      list.push(tx);
      txByPeriod.set(k, list);
    }

    const sortedMonthKeys = Array.from(byMonth.keys()).sort((a, b) => a.localeCompare(b));

    for (const mKey of sortedMonthKeys) {
      const parsed = normalizeAdMonthKey(mKey);
      if (!parsed) continue;
      const monthRecs = [...(byMonth.get(mKey) ?? [])].sort((a, b) =>
        a.seqNo !== b.seqNo ? a.seqNo - b.seqNo : a.reportPeriod.localeCompare(b.reportPeriod)
      );
      const maxD = daysInMonth(parsed.year, parsed.month);

      monthRecs.forEach((rec, idx) => {
        const repCode = extractRepCode(rec.reportPeriod) || extractRepCode(rec.note);
        const explicitDay =
          extractExplicitDay(rec.reportPeriod, parsed.year, parsed.month) ??
          extractExplicitDay(rec.note, parsed.year, parsed.month);
        const received = computeRecordReceived(rec);
        const claimed = rec.claimedAmount || 0;
        const payable = rec.payableAmount || 0;
        const uncompCases =
          (rec.normalUncompensatedCases || 0) + (rec.appealUncompensatedCases || 0);

        if (received > 0) {
          const settledDay = explicitDay ?? resolveBatchDay(idx, monthRecs.length, maxD);
          const dateKey = toDateKey(parsed.year, parsed.month, settledDay);

          events.push({
            id: `settled_${rec.id}`,
            dateKey,
            monthKey: mKey,
            day: settledDay,
            title: rec.reportPeriod || `งวดที่ ${rec.seqNo}`,
            subLabel: repCode ? `REP ${repCode} · ปิดงวดโอนเข้า` : `งวดที่ ${rec.seqNo} · ปิดงวดโอนเข้า`,
            repCode,
            status: 'received',
            claimedAmount: claimed,
            inflowAmount: received,
            outflowAmount: payable,
            netCashflow: received - payable,
            casesCount: rec.totalCases || 0,
            uncompensatedCases: uncompCases,
            note: rec.note || '',
            basisDescription: 'ยอดรับชดเชยจริงและยอดพึงจ่ายตามงวดรายงาน V.3',
          });
        } else if (claimed > 0 || payable > 0) {
          // Pending claim without settled payout yet -> project expected payout using visitDate or month midpoint + leadDays
          const matchingTxs = txByPeriod.get(`${mKey}__${rec.reportPeriod}`) ?? [];
          let anchorDate = new Date(parsed.year, parsed.month - 1, explicitDay ?? 15);
          if (matchingTxs.length > 0) {
            const validDates = matchingTxs
              .map((t) => parseVisitDate(t.visitDate))
              .filter((d): d is Date => d !== null)
              .sort((a, b) => b.getTime() - a.getTime());
            if (validDates.length > 0) {
              anchorDate = validDates[0];
            }
          }
          const expectedDate = addDaysToDate(
            anchorDate.getFullYear(),
            anchorDate.getMonth() + 1,
            anchorDate.getDate(),
            effectiveLeadDays
          );
          const expY = expectedDate.getFullYear();
          const expM = expectedDate.getMonth() + 1;
          const expD = expectedDate.getDate();
          const expMonthKey = `${expY}-${pad2(expM)}`;
          const expectedInflow = Number((claimed * recoveryFactor).toFixed(2));

          events.push({
            id: `pending_${rec.id}`,
            dateKey: toDateKey(expY, expM, expD),
            monthKey: expMonthKey,
            day: expD,
            title: rec.reportPeriod || `งวดที่ ${rec.seqNo}`,
            subLabel: `รอชดเชย · คาดเข้า ${effectiveLeadDays} วัน`,
            repCode,
            status: 'pending',
            claimedAmount: claimed,
            inflowAmount: expectedInflow,
            outflowAmount: payable,
            netCashflow: expectedInflow - payable,
            casesCount: rec.totalCases || 0,
            uncompensatedCases: uncompCases,
            note: rec.note || '',
            basisDescription: `คาดการณ์รับเงิน (${(recoveryFactor * 100).toFixed(1)}% ของยอดเรียกเก็บ ฿${fmtCurrency(claimed)}) ตามรอบ ${effectiveLeadDays} วัน`,
          });
        }
      });
    }

    // Generate next 2 months of rolling liquidity forecasts based on recent 3-month average (when enabled)
    if (includeForecast && monthlySummaries.length > 0) {
      const recentMonths = monthlySummaries.slice(-3);
      const count = recentMonths.length;
      const avgReceived =
        recentMonths.reduce((s, m) => s + m.summaryAmount, 0) / count;
      const avgClaimed =
        recentMonths.reduce((s, m) => s + m.claimedAmount, 0) / count;
      const avgPayable =
        recentMonths.reduce((s, m) => s + m.payableAmount, 0) / count;
      const avgCases = Math.round(
        recentMonths.reduce((s, m) => s + m.totalCases, 0) / count
      );

      // Total recent uncompensated gap eligible for potential appeal recovery follow-up
      const latestMonth = monthlySummaries[monthlySummaries.length - 1];
      const latestKey = normalizeAdMonthKey(latestMonth.monthKey)?.key;

      if (latestKey && (avgReceived > 0 || avgPayable > 0)) {
        // Project Round 1 (Day 15) & Round 2 (Day 28) for +1 month and +2 months ahead of latest data
        for (let offset = 1; offset <= 2; offset++) {
          const targetMonthKey = addMonthsToKey(latestKey, offset);
          // Skip generating synthetic forecast if real records already exist in targetMonthKey
          if (byMonth.has(targetMonthKey)) continue;

          const parsedTarget = normalizeAdMonthKey(targetMonthKey);
          if (!parsedTarget) continue;
          const maxD = daysInMonth(parsedTarget.year, parsedTarget.month);

          // Split into standard NHSO bi-monthly payout windows: 45% mid-month (day 15), 55% month-end (day 28)
          const cycle1Inflow = Number((avgReceived * 0.45).toFixed(2));
          const cycle1Outflow = Number((avgPayable * 0.4).toFixed(2));
          const cycle1Claimed = Number((avgClaimed * 0.45).toFixed(2));

          const cycle2Inflow = Number((avgReceived * 0.55).toFixed(2));
          const cycle2Outflow = Number((avgPayable * 0.6).toFixed(2));
          const cycle2Claimed = Number((avgClaimed * 0.55).toFixed(2));

          const d1 = Math.min(15, maxD);
          const d2 = Math.min(28, maxD);

          events.push({
            id: `forecast_${targetMonthKey}_r1`,
            dateKey: toDateKey(parsedTarget.year, parsedTarget.month, d1),
            monthKey: targetMonthKey,
            day: d1,
            title: `คาดการณ์โอนงวดกลางเดือน (${formatMonthKeyThai(targetMonthKey)})`,
            subLabel: `รอบโอน สปสช. กลางเดือน (45% ของค่าเฉลี่ย)`,
            repCode: '',
            status: 'forecast',
            claimedAmount: cycle1Claimed,
            inflowAmount: cycle1Inflow,
            outflowAmount: cycle1Outflow,
            netCashflow: cycle1Inflow - cycle1Outflow,
            casesCount: Math.round(avgCases * 0.45),
            uncompensatedCases: 0,
            note: '',
            basisDescription: `ประมาณการจากค่าเฉลี่ย ${count} เดือนล่าสุด (รอบนำส่ง ${effectiveLeadDays} วัน)`,
          });

          events.push({
            id: `forecast_${targetMonthKey}_r2`,
            dateKey: toDateKey(parsedTarget.year, parsedTarget.month, d2),
            monthKey: targetMonthKey,
            day: d2,
            title: `คาดการณ์โอนงวดสิ้นเดือน (${formatMonthKeyThai(targetMonthKey)})`,
            subLabel: `รอบปิดบัญชี สปสช. สิ้นเดือน (55% ของค่าเฉลี่ย)`,
            repCode: '',
            status: 'forecast',
            claimedAmount: cycle2Claimed,
            inflowAmount: cycle2Inflow,
            outflowAmount: cycle2Outflow,
            netCashflow: cycle2Inflow - cycle2Outflow,
            casesCount: Math.max(0, avgCases - Math.round(avgCases * 0.45)),
            uncompensatedCases: 0,
            note: '',
            basisDescription: `ประมาณการจากค่าเฉลี่ย ${count} เดือนล่าสุด (รวมยอดพึงจ่ายปลายเดือน)`,
          });
        }
      }
    }

    return events.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  }, [
    records,
    repTransactions,
    monthlySummaries,
    effectiveLeadDays,
    recoveryFactor,
    includeForecast,
  ]);

  // Available months sorted chronologically across actual records + forecast months
  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const e of allEvents) {
      set.add(e.monthKey);
    }
    if (set.size === 0) {
      const now = new Date();
      set.add(`${now.getFullYear()}-${pad2(now.getMonth() + 1)}`);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allEvents]);

  const latestActualMonthKey = useMemo(() => {
    if (monthlySummaries.length > 0) {
      const last = monthlySummaries[monthlySummaries.length - 1];
      return normalizeAdMonthKey(last.monthKey)?.key ?? availableMonths[availableMonths.length - 1];
    }
    return availableMonths[availableMonths.length - 1];
  }, [monthlySummaries, availableMonths]);

  // Sync with parent dashboard selectedMonth when changed explicitly, unless user navigates inside calendar
  useEffect(() => {
    if (selectedMonth && selectedMonth !== 'ALL') {
      const norm = normalizeAdMonthKey(selectedMonth);
      if (norm) {
        setUserMonthOverride(norm.key);
      }
    }
  }, [selectedMonth]);

  const activeMonthKey = useMemo(() => {
    if (userMonthOverride && SCHEMA_LIMITS.MONTH_KEY_REGEX.test(userMonthOverride)) {
      return userMonthOverride;
    }
    return latestActualMonthKey;
  }, [userMonthOverride, latestActualMonthKey]);

  const activeMonthParsed = useMemo(
    () =>
      normalizeAdMonthKey(activeMonthKey) ?? {
        year: new Date().getFullYear(),
        month: new Date().getMonth() + 1,
        key: activeMonthKey,
      },
    [activeMonthKey]
  );

  // Filter events for the active calendar month
  const monthEvents = useMemo(() => {
    return allEvents.filter((e) => {
      if (e.monthKey !== activeMonthKey) return false;
      if (eventFilter === 'received') return e.status === 'received';
      if (eventFilter === 'expected') return e.status === 'pending' || e.status === 'forecast';
      if (eventFilter === 'payable') return e.outflowAmount > 0;
      return true;
    });
  }, [allEvents, activeMonthKey, eventFilter]);

  const eventsByDateKey = useMemo(() => {
    const map = new Map<string, CalendarScheduleEvent[]>();
    for (const ev of monthEvents) {
      const list = map.get(ev.dateKey) ?? [];
      list.push(ev);
      map.set(ev.dateKey, list);
    }
    return map;
  }, [monthEvents]);

  // Auto-select first event day when changing month so right panel immediately shows actionable info
  useEffect(() => {
    if (monthEvents.length > 0) {
      if (!selectedDateKey || !selectedDateKey.startsWith(activeMonthKey)) {
        setSelectedDateKey(monthEvents[0].dateKey);
      }
    } else {
      setSelectedDateKey(toDateKey(activeMonthParsed.year, activeMonthParsed.month, 1));
    }
  }, [activeMonthKey, monthEvents, activeMonthParsed.year, activeMonthParsed.month, selectedDateKey]);

  // Build 7-column calendar cells for the active month
  const calendarCells = useMemo(() => {
    const { year, month } = activeMonthParsed;
    const firstWeekday = new Date(year, month - 1, 1).getDay(); // 0=Sun..6=Sat
    const totalDays = daysInMonth(year, month);
    const cells: Array<{ day: number | null; dateKey: string | null }> = [];

    for (let i = 0; i < firstWeekday; i++) {
      cells.push({ day: null, dateKey: null });
    }
    for (let d = 1; d <= totalDays; d++) {
      cells.push({ day: d, dateKey: toDateKey(year, month, d) });
    }
    while (cells.length % 7 !== 0) {
      cells.push({ day: null, dateKey: null });
    }
    return cells;
  }, [activeMonthParsed]);

  // Monthly liquidity metrics (across filtered/active month events)
  const monthStats = useMemo(() => {
    let settledInflow = 0;
    let projectedInflow = 0;
    let totalOutflow = 0;
    let totalClaimed = 0;
    let totalCases = 0;

    for (const ev of monthEvents) {
      if (ev.status === 'received') {
        settledInflow += ev.inflowAmount;
      } else {
        projectedInflow += ev.inflowAmount;
      }
      totalOutflow += ev.outflowAmount;
      totalClaimed += ev.claimedAmount;
      totalCases += ev.casesCount;
    }

    const totalInflow = settledInflow + projectedInflow;
    const netLiquidity = totalInflow - totalOutflow;
    const pendingGap = Math.max(0, totalClaimed - settledInflow);

    return {
      settledInflow,
      projectedInflow,
      totalInflow,
      totalOutflow,
      netLiquidity,
      pendingGap,
      totalCases,
    };
  }, [monthEvents]);

  // Chronological running cumulative liquidity timeline for the month
  const timelineWithRunningNet = useMemo(() => {
    let running = 0;
    return monthEvents.map((ev) => {
      running += ev.netCashflow;
      return { ...ev, runningNet: running };
    });
  }, [monthEvents]);

  const selectedDayEvents = useMemo(() => {
    if (!selectedDateKey) return [];
    return eventsByDateKey.get(selectedDateKey) ?? [];
  }, [selectedDateKey, eventsByDateKey]);

  const todayKey = useMemo(() => {
    const now = new Date();
    return toDateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }, []);

  const handleStepMonth = (delta: number) => {
    const next = addMonthsToKey(activeMonthKey, delta);
    setUserMonthOverride(next);
  };

  return (
    <section
      aria-label="ปฏิทินกำหนดการรับเงินชดเชยและวางแผนสภาพคล่อง"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
    >
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <CalendarDays className="w-4 h-4 text-teal-700 shrink-0" />
            <h3 className="text-base font-semibold text-slate-900">
              ปฏิทินกำหนดการรับเงินชดเชยและวางแผนสภาพคล่อง (Calendar View)
            </h3>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            แสดงรอบการรับเงินชดเชย สปสช. ตามงวดรายงาน · คาดการณ์กระแสเงินสดรับ-พึงจ่ายล่วงหน้าสำหรับบริหารสภาพคล่องหน่วยบริการ
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={includeForecast}
              onChange={(e) => setIncludeForecast(e.target.checked)}
              className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            <span>แสดงคาดการณ์งวดถัดไป</span>
          </label>

          <select
            value={leadAssumption}
            onChange={(e) => setLeadAssumption(e.target.value as LeadTimeAssumption)}
            aria-label="สมมติฐานรอบการชดเชย สปสช."
            className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
          >
            <option value="auto">
              รอบโอน: ค่าเฉลี่ยจริง ({effectiveLeadDays} วัน)
            </option>
            <option value="15">รอบโอน: เร็ว (15 วัน)</option>
            <option value="30">รอบโอน: มาตรฐาน สปสช. (30 วัน)</option>
            <option value="45">รอบโอน: เผื่อความเสี่ยง (45 วัน)</option>
          </select>

          {onNavigateMonthlyReport && (
            <button
              type="button"
              onClick={onNavigateMonthlyReport}
              className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              ดูรายงานรายเดือน
            </button>
          )}
        </div>
      </div>

      {/* Month Navigation & Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 py-3 border-y border-slate-200">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleStepMonth(-1)}
            aria-label="เดือนก่อนหน้า"
            className="p-1.5 text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <div className="text-sm font-semibold text-slate-900 min-w-[155px] text-center font-mono-nums">
            {formatFullThaiMonthHeader(activeMonthKey)}
          </div>

          <button
            type="button"
            onClick={() => handleStepMonth(1)}
            aria-label="เดือนถัดไป"
            className="p-1.5 text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          <select
            value={availableMonths.includes(activeMonthKey) ? activeMonthKey : ''}
            onChange={(e) => {
              if (e.target.value) setUserMonthOverride(e.target.value);
            }}
            aria-label="เลือกเดือนที่มีกำหนดการ"
            className="px-2.5 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
          >
            <option value="" disabled>
              ข้ามไปยังเดือน...
            </option>
            {availableMonths.map((m) => (
              <option key={m} value={m}>
                {formatFullThaiMonthHeader(m)}
                {m === latestActualMonthKey ? ' (งวดข้อมูลล่าสุด)' : ''}
              </option>
            ))}
          </select>

          {activeMonthKey !== latestActualMonthKey && (
            <button
              type="button"
              onClick={() => setUserMonthOverride(latestActualMonthKey)}
              className="px-2.5 py-1.5 text-xs font-medium text-teal-700 hover:underline whitespace-nowrap shrink-0"
            >
              กลับเดือนข้อมูลล่าสุด
            </button>
          )}
        </div>

        {/* Interactive Event Filters */}
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg overflow-x-auto max-w-full">
          {(
            [
              { id: 'all', label: 'ทั้งหมด' },
              { id: 'received', label: 'รับเงินแล้ว' },
              { id: 'expected', label: 'คาดการณ์/รอชดเชย' },
              { id: 'payable', label: 'มีภาระพึงจ่าย' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setEventFilter(tab.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                eventFilter === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 4-Column Monthly Liquidity Strip (Single-level hairline divided grid) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border border-slate-200 rounded-lg bg-slate-50/50">
        <div className="p-4">
          <div className="text-xs font-medium text-slate-500">
            เงินรับเข้าในเดือน (จริง + คาดการณ์)
          </div>
          <div className="text-xl font-semibold text-emerald-700 font-mono-nums mt-1">
            ฿{fmtCurrency(monthStats.totalInflow)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono-nums">
            รับแล้ว ฿{fmtCurrency(monthStats.settledInflow)} · คาดการณ์ ฿
            {fmtCurrency(monthStats.projectedInflow)}
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs font-medium text-slate-500">
            ภาระยอดพึงจ่ายในเดือน (Outflow)
          </div>
          <div className="text-xl font-semibold text-amber-700 font-mono-nums mt-1">
            ฿{fmtCurrency(monthStats.totalOutflow)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono-nums">
            จาก {monthEvents.length} กำหนดการ ({fmtInt(monthStats.totalCases)} เคส)
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs font-medium text-slate-500">
            กระแสเงินสดสุทธิเพื่อสภาพคล่อง
          </div>
          <div
            className={`text-xl font-semibold font-mono-nums mt-1 ${
              monthStats.netLiquidity >= 0 ? 'text-teal-700' : 'text-red-600'
            }`}
          >
            {monthStats.netLiquidity >= 0 ? '+฿' : '-฿'}
            {fmtCurrency(Math.abs(monthStats.netLiquidity))}
          </div>
          <div className="text-[11px] text-slate-600 mt-1 font-medium">
            {monthStats.netLiquidity >= 0
              ? 'สถานะ: สภาพคล่องเกินดุล (พร้อมจัดสรร)'
              : 'สถานะ: ต้องเตรียมเงินหมุนเวียนสำรอง'}
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs font-medium text-slate-500">
            ส่วนต่างเรียกเก็บที่รอติดตามในเดือน
          </div>
          <div className="text-xl font-semibold text-sky-700 font-mono-nums mt-1">
            ฿{fmtCurrency(monthStats.pendingGap)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            อ้างอิงรอบชดเชย สปสช. เฉลี่ย {effectiveLeadDays} วัน
          </div>
        </div>
      </div>

      {/* Main Calendar Split: 7-Column Calendar Grid (8 cols) + Liquidity Detail Panel (4 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: 7-Column Monthly Grid */}
        <div className="lg:col-span-8 flex flex-col justify-between">
          <div>
            {/* Legend (clean unboxed indicators) */}
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3 text-xs text-slate-600">
              <div className="flex flex-wrap items-center gap-4">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block" />
                  ปิดงวดรับเงินแล้ว
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-sky-600 inline-block" />
                  รอรับ / คาดการณ์ล่วงหน้า
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-amber-600 inline-block" />
                  มีภาระยอดพึงจ่าย
                </span>
              </div>
              <span className="text-[11px] text-slate-400">
                คลิกวันที่ในปฏิทินเพื่อดูรายละเอียดและวางแผนเงินสด
              </span>
            </div>

            <div className="border border-slate-200 rounded-lg overflow-hidden">
              {/* Weekday Header */}
              <div className="grid grid-cols-7 bg-slate-100 border-b border-slate-200">
                {THAI_WEEKDAYS.map((wd, idx) => (
                  <div
                    key={wd}
                    className={`py-2 text-center text-xs font-semibold border-r last:border-r-0 border-slate-200 ${
                      idx === 0 || idx === 6 ? 'text-slate-500' : 'text-slate-700'
                    }`}
                  >
                    {wd}
                  </div>
                ))}
              </div>

              {/* Calendar Day Cells */}
              <div className="grid grid-cols-7 bg-white">
                {calendarCells.map((cell, idx) => {
                  if (!cell.day || !cell.dateKey) {
                    return (
                      <div
                        key={`empty_${idx}`}
                        className="min-h-[88px] sm:min-h-[96px] bg-slate-50/60 border-b border-r border-slate-100 last:border-r-0"
                      />
                    );
                  }

                  const dayEvents = eventsByDateKey.get(cell.dateKey) ?? [];
                  const isSelected = selectedDateKey === cell.dateKey;
                  const isToday = cell.dateKey === todayKey;
                  const isWeekend = idx % 7 === 0 || idx % 7 === 6;

                  return (
                    <button
                      key={cell.dateKey}
                      type="button"
                      onClick={() => setSelectedDateKey(cell.dateKey)}
                      className={`min-h-[88px] sm:min-h-[96px] p-1.5 text-left align-top flex flex-col justify-between border-b border-r border-slate-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600 ${
                        isSelected
                          ? 'bg-teal-50/70 ring-2 ring-inset ring-teal-600'
                          : isWeekend
                            ? 'bg-slate-50/40 hover:bg-slate-50'
                            : 'bg-white hover:bg-slate-50/80'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span
                          className={`text-xs font-mono-nums font-semibold px-1 py-0.5 rounded ${
                            isToday
                              ? 'bg-teal-700 text-white'
                              : isSelected
                                ? 'text-teal-800'
                                : 'text-slate-700'
                          }`}
                        >
                          {cell.day}
                        </span>
                        {dayEvents.length > 0 && (
                          <span className="text-[10px] font-mono-nums text-slate-400">
                            {dayEvents.length} งวด
                          </span>
                        )}
                      </div>

                      <div className="space-y-1 w-full mt-1">
                        {dayEvents.slice(0, 2).map((ev) => (
                          <div
                            key={ev.id}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono-nums truncate ${
                              ev.status === 'received'
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200/80'
                                : 'bg-sky-50 text-sky-800 border border-sky-200/80'
                            }`}
                            title={`${ev.title} · รับ ฿${fmtCurrency(ev.inflowAmount)} · จ่าย ฿${fmtCurrency(ev.outflowAmount)}`}
                          >
                            <div className="truncate font-sans font-medium">
                              {ev.status === 'received' ? 'รับ ' : 'คาด '}
                              {fmtCompactBaht(ev.inflowAmount)}
                            </div>
                            {ev.outflowAmount > 0 && (
                              <div className="text-[9px] text-amber-700 truncate">
                                จ่าย -{fmtCompactBaht(ev.outflowAmount)}
                              </div>
                            )}
                          </div>
                        ))}
                        {dayEvents.length > 2 && (
                          <div className="text-[10px] text-slate-500 font-medium pl-1">
                            +{dayEvents.length - 2} รายการ
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {onSelectMonth && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span>
                ต้องการกรองการ์ด KPIs ด้านบนให้ตรงกับเดือนนี้หรือไม่?
              </span>
              <button
                type="button"
                onClick={() =>
                  onSelectMonth(selectedMonth === activeMonthKey ? 'ALL' : activeMonthKey)
                }
                className="text-xs font-medium text-teal-700 hover:underline whitespace-nowrap shrink-0"
              >
                {selectedMonth === activeMonthKey
                  ? 'แสดงทุกเดือนบนแดชบอร์ด'
                  : `กรองแดชบอร์ดเฉพาะ ${formatMonthKeyThai(activeMonthKey)}`}
              </button>
            </div>
          )}
        </div>

        {/* Right: Selected Day Inspector & Monthly Schedule Timeline */}
        <div className="lg:col-span-4 border border-slate-200 rounded-lg p-4 flex flex-col justify-between bg-slate-50/30">
          <div className="space-y-4">
            <div className="pb-3 border-b border-slate-200">
              <div className="text-xs text-slate-500">รายละเอียดกำหนดการประจำวัน</div>
              <div className="text-sm font-semibold text-slate-900 mt-0.5 font-mono-nums">
                {selectedDateKey ? formatThaiDateLabel(selectedDateKey) : 'เลือกวันที่ในปฏิทิน'}
              </div>
            </div>

            {selectedDayEvents.length === 0 ? (
              <div className="py-6 text-center space-y-2">
                <Clock className="w-5 h-5 text-slate-400 mx-auto" />
                <div className="text-xs font-medium text-slate-700">
                  ไม่มีกำหนดการโอนเงินชดเชยในวันที่เลือก
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  {monthEvents.length > 0
                    ? 'คลิกเลือกวันที่มีตัวเลขรับเงินในปฏิทิน หรือเลือกจากรายการกำหนดการด้านล่าง'
                    : 'ยังไม่มีงวดข้อมูลหรือประมาณการในเดือนนี้ ลองกด "เดือนถัดไป" หรือเปิดแสดงคาดการณ์งวดถัดไป'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {selectedDayEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="py-3 first:pt-0 last:pb-0 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate" title={ev.title}>
                          {ev.title}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{ev.subLabel}</div>
                      </div>
                      <span
                        className={`text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                          ev.status === 'received'
                            ? 'text-emerald-700'
                            : ev.status === 'pending'
                              ? 'text-amber-700'
                              : 'text-sky-700'
                        }`}
                      >
                        {ev.status === 'received'
                          ? 'รับชดเชยแล้ว'
                          : ev.status === 'pending'
                            ? 'รอชดเชย'
                            : 'คาดการณ์'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 text-xs font-mono-nums">
                      <div>
                        <div className="text-[10px] font-sans text-slate-500">
                          {ev.status === 'received' ? 'ยอดได้รับชดเชย' : 'คาดการณ์เงินเข้า'}
                        </div>
                        <div
                          className={`font-semibold ${
                            ev.status === 'received' ? 'text-emerald-700' : 'text-sky-700'
                          }`}
                        >
                          +฿{fmtCurrency(ev.inflowAmount)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] font-sans text-slate-500">ยอดพึงจ่าย (Outflow)</div>
                        <div className="font-semibold text-amber-700">
                          -฿{fmtCurrency(ev.outflowAmount)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                      <span className="text-slate-500">กระแสเงินสดสุทธิ</span>
                      <span
                        className={`font-mono-nums font-semibold ${
                          ev.netCashflow >= 0 ? 'text-teal-700' : 'text-red-600'
                        }`}
                      >
                        {ev.netCashflow >= 0 ? '+฿' : '-฿'}
                        {fmtCurrency(Math.abs(ev.netCashflow))}
                      </span>
                    </div>

                    <div className="text-[11px] text-slate-500 leading-relaxed pt-1 border-t border-slate-100">
                      <div>{ev.basisDescription}</div>
                      <div className="font-mono-nums mt-0.5 text-slate-600">
                        เคสทั้งหมด {fmtInt(ev.casesCount)} เคส
                        {ev.uncompensatedCases > 0 && ` · รอติดตาม ${fmtInt(ev.uncompensatedCases)} เคส`}
                      </div>
                      {ev.note && (
                        <div className="mt-0.5 text-slate-600">หมายเหตุ: {ev.note}</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Monthly Cashflow Timeline List */}
          <div className="mt-5 pt-4 border-t border-slate-200">
            <div className="flex items-center justify-between mb-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <Wallet className="w-3.5 h-3.5 text-teal-700" />
                <span>กำหนดการในเดือน ({timelineWithRunningNet.length} รอบ)</span>
              </div>
              <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                <TrendingUp className="w-3 h-3 text-teal-700" />
                สุทธิสะสม
              </span>
            </div>

            {timelineWithRunningNet.length === 0 ? (
              <div className="text-xs text-slate-400 py-2">
                ไม่พบรายการตามตัวกรองในเดือนนี้
              </div>
            ) : (
              <div className="divide-y divide-slate-200 border-t border-slate-200 max-h-[220px] overflow-y-auto grid-scroll">
                {timelineWithRunningNet.map((ev) => {
                  const isActiveDay = selectedDateKey === ev.dateKey;
                  return (
                    <button
                      key={`tl_${ev.id}`}
                      type="button"
                      onClick={() => setSelectedDateKey(ev.dateKey)}
                      className={`w-full py-2 px-1.5 text-left flex items-center justify-between gap-2 transition-colors ${
                        isActiveDay ? 'bg-teal-50/70' : 'hover:bg-slate-100/70'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-800 truncate">
                          <span className="font-mono-nums text-teal-800 mr-1.5">
                            วันที่ {ev.day}
                          </span>
                          {ev.title}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {ev.status === 'received'
                            ? 'รับแล้ว'
                            : ev.status === 'pending'
                              ? 'รอชดเชย'
                              : 'คาดการณ์'}
                          {' · '}
                          รับ {fmtCompactBaht(ev.inflowAmount)} / จ่าย{' '}
                          {fmtCompactBaht(ev.outflowAmount)}
                        </div>
                      </div>
                      <div className="text-right font-mono-nums shrink-0">
                        <div
                          className={`text-xs font-semibold ${
                            ev.runningNet >= 0 ? 'text-teal-700' : 'text-red-600'
                          }`}
                        >
                          {ev.runningNet >= 0 ? '+' : '-'}
                          {fmtCompactBaht(ev.runningNet)}
                        </div>
                        <div className="text-[10px] text-slate-400">สุทธิสะสม</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
