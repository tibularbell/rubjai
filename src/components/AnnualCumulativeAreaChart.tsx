import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ClaimRecord,
  computeAggregateTotals,
  formatMonthKeyThai,
  getThaiFiscalYearBE,
  SCHEMA_LIMITS,
} from '../types/report';

interface AnnualCumulativeAreaChartProps {
  records: ClaimRecord[];
  selectedMonth?: string;
  onSelectMonth?: (monthKey: string) => void;
  showTableByDefault?: boolean;
}

type YearBasis = 'calendar' | 'fiscal';

interface CumulativePoint {
  monthKey: string;
  shortLabel: string;
  fullLabel: string;
  monthlyReceivable: number;
  monthlyReceived: number;
  cumulativeReceivable: number;
  cumulativeReceived: number;
  cumulativeGap: number;
  cumulativeRecoveryPct: number;
  recordCount: number;
}

const THAI_MONTH_SHORT = [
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

function fmtCurrency(val: number): string {
  return val.toLocaleString('th-TH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtYAxisBaht(val: number): string {
  if (val === 0) return '฿0';
  if (val >= 1_000_000) return `฿${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `฿${(val / 1_000).toFixed(val % 1_000 === 0 ? 0 : 1)}k`;
  return `฿${Math.round(val).toLocaleString('th-TH')}`;
}

interface AreaTooltipProps {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: CumulativePoint }>;
}

const CumulativeTooltip: React.FC<AreaTooltipProps> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-md p-3.5 text-xs min-w-[265px]">
      <div className="font-semibold text-slate-900 pb-2 mb-2 border-b border-slate-100 flex items-center justify-between gap-3">
        <span>ณ สิ้นเดือน {point.fullLabel}</span>
        <span className="font-mono-nums text-slate-500 font-normal">
          {point.recordCount > 0 ? `+${point.recordCount} งวดในเดือน` : 'ไม่มีงวดเพิ่ม'}
        </span>
      </div>

      <div className="space-y-2 font-mono-nums">
        <div>
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 font-sans text-slate-700 font-medium">
              <span className="w-2.5 h-2.5 rounded-sm bg-sky-700 inline-block" />
              ยอดพึงรับสะสม
            </span>
            <span className="font-semibold text-sky-800">
              ฿{fmtCurrency(point.cumulativeReceivable)}
            </span>
          </div>
          <div className="text-[11px] text-slate-400 text-right">
            (เดือนนี้ +฿{fmtCurrency(point.monthlyReceivable)})
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 font-sans text-slate-700 font-medium">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600 inline-block" />
              ยอดชดเชยจริงสะสม
            </span>
            <span className="font-semibold text-emerald-700">
              ฿{fmtCurrency(point.cumulativeReceived)}
            </span>
          </div>
          <div className="text-[11px] text-slate-400 text-right">
            (เดือนนี้ +฿{fmtCurrency(point.monthlyReceived)})
          </div>
        </div>

        <div className="pt-2 mt-1 border-t border-slate-100 flex items-center justify-between gap-4 text-[11px]">
          <span className="font-sans text-slate-500">ส่วนต่างสะสม / Recovery สะสม</span>
          <span className="text-slate-800 font-medium">
            ฿{fmtCurrency(point.cumulativeGap)} ({point.cumulativeRecoveryPct.toFixed(1)}%)
          </span>
        </div>
      </div>
    </div>
  );
};

export const AnnualCumulativeAreaChart: React.FC<AnnualCumulativeAreaChartProps> = ({
  records,
  selectedMonth = 'ALL',
  onSelectMonth,
  showTableByDefault = false,
}) => {
  const [basis, setBasis] = useState<YearBasis>('calendar');
  const [selectedYearBE, setSelectedYearBE] = useState<number | null>(null);
  const [showTable, setShowTable] = useState<boolean>(showTableByDefault);

  const availableYearsBE = useMemo(() => {
    const years = new Set<number>();
    for (const r of records) {
      if (!SCHEMA_LIMITS.MONTH_KEY_REGEX.test(r.monthKey)) continue;
      if (basis === 'fiscal') {
        const fy = getThaiFiscalYearBE(r.monthKey);
        if (fy) years.add(fy);
      } else {
        const rawY = Number(r.monthKey.slice(0, 4));
        const be = rawY < 2400 ? rawY + 543 : rawY;
        years.add(be);
      }
    }
    if (years.size === 0) {
      const nowY = new Date().getFullYear() + 543;
      years.add(nowY);
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [records, basis]);

  const activeYearBE =
    selectedYearBE && availableYearsBE.includes(selectedYearBE)
      ? selectedYearBE
      : availableYearsBE[0];

  const monthSequence = useMemo(() => {
    const activeCE = activeYearBE - 543;
    if (basis === 'fiscal') {
      // Thai fiscal year: Oct (activeCE - 1) -> Sep (activeCE)
      const seq: { monthKey: string; shortLabel: string }[] = [];
      for (let m = 10; m <= 12; m++) {
        seq.push({
          monthKey: `${activeCE - 1}-${String(m).padStart(2, '0')}`,
          shortLabel: `${THAI_MONTH_SHORT[m - 1]} ${String(activeYearBE - 1).slice(-2)}`,
        });
      }
      for (let m = 1; m <= 9; m++) {
        seq.push({
          monthKey: `${activeCE}-${String(m).padStart(2, '0')}`,
          shortLabel: `${THAI_MONTH_SHORT[m - 1]} ${String(activeYearBE).slice(-2)}`,
        });
      }
      return seq;
    }

    // Calendar year: Jan -> Dec
    return THAI_MONTH_SHORT.map((shortLabel, idx) => ({
      monthKey: `${activeCE}-${String(idx + 1).padStart(2, '0')}`,
      shortLabel,
    }));
  }, [activeYearBE, basis]);

  const cumulativeSeries: CumulativePoint[] = useMemo(() => {
    const byMonth = new Map<string, ClaimRecord[]>();
    for (const r of records) {
      const list = byMonth.get(r.monthKey) ?? [];
      list.push(r);
      byMonth.set(r.monthKey, list);
    }

    let runningReceivable = 0;
    let runningReceived = 0;

    return monthSequence.map(({ monthKey, shortLabel }) => {
      const monthRecords = byMonth.get(monthKey) ?? [];
      const totals = computeAggregateTotals(monthRecords);

      runningReceivable += totals.claimedAmount;
      runningReceived += totals.summaryAmount;

      const cumulativeGap = Math.max(0, runningReceivable - runningReceived);
      const cumulativeRecoveryPct =
        runningReceivable > 0
          ? Math.min(100, (runningReceived / runningReceivable) * 100)
          : 0;

      return {
        monthKey,
        shortLabel,
        fullLabel: formatMonthKeyThai(monthKey),
        monthlyReceivable: Number(totals.claimedAmount.toFixed(2)),
        monthlyReceived: Number(totals.summaryAmount.toFixed(2)),
        cumulativeReceivable: Number(runningReceivable.toFixed(2)),
        cumulativeReceived: Number(runningReceived.toFixed(2)),
        cumulativeGap: Number(cumulativeGap.toFixed(2)),
        cumulativeRecoveryPct,
        recordCount: totals.recordCount,
      };
    });
  }, [records, monthSequence]);

  const finalPoint = cumulativeSeries[cumulativeSeries.length - 1];
  const activeMonthsCount = cumulativeSeries.filter((p) => p.recordCount > 0).length;
  const totalPeriodsCount = cumulativeSeries.reduce((s, p) => s + p.recordCount, 0);

  return (
    <section
      aria-label="สรุปผลภาพรวมสะสมรายปี"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
    >
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            สรุปผลภาพรวมรายปี: การสะสมของยอดพึงรับเทียบยอดชดเชยจริง (
            {basis === 'fiscal' ? `ปีงบประมาณ ${activeYearBE}` : `ปี พ.ศ. ${activeYearBE}`})
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            แสดงยอดสะสมต่อเนื่องทั้ง 12 เดือน ({basis === 'fiscal' ? 'ต.ค. – ก.ย.' : 'ม.ค. – ธ.ค.'})
            · มีข้อมูล {activeMonthsCount} เดือน ({totalPeriodsCount} งวด)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg">
            <button
              type="button"
              onClick={() => setBasis('calendar')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                basis === 'calendar'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ปีปฏิทิน (ม.ค.–ธ.ค.)
            </button>
            <button
              type="button"
              onClick={() => setBasis('fiscal')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                basis === 'fiscal'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ปีงบประมาณ (ต.ค.–ก.ย.)
            </button>
          </div>

          {availableYearsBE.length > 1 ? (
            <select
              value={activeYearBE}
              onChange={(e) => setSelectedYearBE(Number(e.target.value))}
              aria-label="เลือกปีสำหรับกราฟสะสมรายปี"
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
            >
              {availableYearsBE.map((y) => (
                <option key={y} value={y}>
                  {basis === 'fiscal' ? `ปีงบฯ ${y}` : `ปี พ.ศ. ${y}`}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs font-medium text-slate-600 px-2.5 py-1.5 bg-slate-100 rounded-lg font-mono-nums">
              {basis === 'fiscal' ? `ปีงบฯ ${activeYearBE}` : `พ.ศ. ${activeYearBE}`}
            </span>
          )}

          <button
            type="button"
            onClick={() => setShowTable((prev) => !prev)}
            className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors whitespace-nowrap"
          >
            {showTable ? 'ซ่อนตารางสะสม' : 'ดูตารางยอดสะสม 12 เดือน'}
          </button>
        </div>
      </div>

      {/* Annual Cumulative KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-slate-50/80 border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-slate-500">ยอดพึงรับสะสมทั้งปี</div>
          <div className="text-lg font-semibold text-sky-700 font-mono-nums mt-1">
            ฿{fmtCurrency(finalPoint?.cumulativeReceivable ?? 0)}
          </div>
        </div>
        <div className="bg-slate-50/80 border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-slate-500">ยอดชดเชยจริงสะสมทั้งปี</div>
          <div className="text-lg font-semibold text-emerald-700 font-mono-nums mt-1">
            ฿{fmtCurrency(finalPoint?.cumulativeReceived ?? 0)}
          </div>
        </div>
        <div className="bg-slate-50/80 border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-slate-500">ส่วนต่างสะสมเทียบเรียกเก็บ</div>
          <div className="text-lg font-semibold text-amber-700 font-mono-nums mt-1">
            ฿{fmtCurrency(finalPoint?.cumulativeGap ?? 0)}
          </div>
        </div>
        <div className="bg-slate-50/80 border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Recovery Rate สะสมทั้งปี</div>
          <div className="text-lg font-semibold text-teal-700 font-mono-nums mt-1">
            {(finalPoint?.cumulativeRecoveryPct ?? 0).toFixed(2)}%
          </div>
        </div>
      </div>

      {/* Recharts Area Chart */}
      <div className="w-full h-[320px] min-w-0">
        <ResponsiveContainer width="100%" height={320}>
          <AreaChart
            data={cumulativeSeries}
            margin={{ top: 10, right: 16, left: 4, bottom: 4 }}
            onClick={(state) => {
              if (!onSelectMonth) return;
              const label = state?.activeLabel;
              if (!label) return;
              const matched = cumulativeSeries.find((p) => p.shortLabel === label);
              if (matched && matched.recordCount > 0) {
                onSelectMonth(selectedMonth === matched.monthKey ? 'ALL' : matched.monthKey);
              }
            }}
          >
            <defs>
              <linearGradient id="gradCumulativeReceivable" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#0369a1" stopOpacity={0.28} />
                <stop offset="95%" stopColor="#0369a1" stopOpacity={0.03} />
              </linearGradient>
              <linearGradient id="gradCumulativeReceived" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#059669" stopOpacity={0.34} />
                <stop offset="95%" stopColor="#059669" stopOpacity={0.04} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
            <XAxis
              dataKey="shortLabel"
              tick={{ fontSize: 12, fill: '#475569' }}
              axisLine={{ stroke: '#cbd5e1' }}
              tickLine={false}
              dy={6}
            />
            <YAxis
              tickFormatter={fmtYAxisBaht}
              tick={{ fontSize: 11, fill: '#64748b' }}
              axisLine={false}
              tickLine={false}
              width={68}
            />
            <Tooltip content={(props) => <CumulativeTooltip {...props} />} />
            <Legend
              verticalAlign="top"
              align="right"
              height={32}
              iconType="rect"
              wrapperStyle={{ fontSize: '12px', color: '#475569' }}
            />
            <Area
              type="monotone"
              dataKey="cumulativeReceivable"
              name="ยอดพึงรับสะสม (เรียกเก็บ)"
              stroke="#0369a1"
              strokeWidth={2.5}
              fillOpacity={1}
              fill="url(#gradCumulativeReceivable)"
              activeDot={{ r: 5.5, fill: '#0369a1', stroke: '#ffffff', strokeWidth: 2 }}
            />
            <Area
              type="monotone"
              dataKey="cumulativeReceived"
              name="ยอดชดเชยจริงสะสม"
              stroke="#059669"
              strokeWidth={2.5}
              fillOpacity={1}
              fill="url(#gradCumulativeReceived)"
              activeDot={{ r: 5.5, fill: '#059669', stroke: '#ffffff', strokeWidth: 2 }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>

      {/* Optional Cumulative 12-Month Breakdown Table */}
      {showTable && (
        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-700 border-b border-slate-200">
                <th className="px-3 py-2.5 text-left font-semibold border-r border-slate-200">
                  เดือน
                </th>
                <th className="px-3 py-2.5 text-right font-semibold border-r border-slate-200">
                  งวด
                </th>
                <th className="px-3 py-2.5 text-right font-semibold border-r border-slate-200">
                  พึงรับประจำเดือน
                </th>
                <th className="px-3 py-2.5 text-right font-semibold border-r border-slate-200">
                  ชดเชยจริงประจำเดือน
                </th>
                <th className="px-3 py-2.5 text-right font-semibold border-r border-slate-200 bg-sky-50/70 text-sky-900">
                  ยอดพึงรับสะสม
                </th>
                <th className="px-3 py-2.5 text-right font-semibold border-r border-slate-200 bg-emerald-50/70 text-emerald-900">
                  ยอดชดเชยจริงสะสม
                </th>
                <th className="px-3 py-2.5 text-right font-semibold border-r border-slate-200">
                  ส่วนต่างสะสม
                </th>
                <th className="px-3 py-2.5 text-right font-semibold">
                  Recovery สะสม
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {cumulativeSeries.map((row) => (
                <tr
                  key={row.monthKey}
                  className={
                    row.recordCount > 0 ? 'hover:bg-slate-50' : 'text-slate-400 bg-slate-50/40'
                  }
                >
                  <td className="px-3 py-2 font-medium text-slate-800 border-r border-slate-100 whitespace-nowrap">
                    {row.fullLabel}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-nums border-r border-slate-100">
                    {row.recordCount}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-nums border-r border-slate-100">
                    {fmtCurrency(row.monthlyReceivable)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-nums border-r border-slate-100">
                    {fmtCurrency(row.monthlyReceived)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-nums font-medium text-sky-800 border-r border-slate-100">
                    {fmtCurrency(row.cumulativeReceivable)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-nums font-semibold text-emerald-700 border-r border-slate-100">
                    {fmtCurrency(row.cumulativeReceived)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-nums text-amber-700 border-r border-slate-100">
                    {fmtCurrency(row.cumulativeGap)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-nums font-medium">
                    {row.cumulativeRecoveryPct.toFixed(1)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
