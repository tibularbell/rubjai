import React, { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ClaimRecord, computeAggregateTotals, formatMonthKeyThai } from '../types/report';

interface SixMonthComparisonBarChartProps {
  records: ClaimRecord[];
  selectedMonth: string;
  onSelectMonth: (monthKey: string) => void;
}

interface SixMonthPoint {
  monthKey: string;
  shortLabel: string;
  expectedIncome: number; // ยอดพึงรับ
  actualIncome: number; // ยอดชดเชยจริง
  gapAmount: number;
  compensationRatePct: number;
  recordCount: number;
}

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

function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [yStr, mStr] = monthKey.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = new Date(y, m - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function buildLastSixMonthKeys(records: ClaimRecord[]): string[] {
  const now = new Date();
  const todayMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const validKeys = records
    .map((r) => r.monthKey)
    .filter((k) => /^\d{4}-\d{2}$/.test(k))
    .sort((a, b) => a.localeCompare(b));

  let anchor = todayMonthKey;
  if (validKeys.length > 0) {
    const latestDataKey = validKeys[validKeys.length - 1];
    const windowStartFromToday = shiftMonthKey(todayMonthKey, -5);
    if (latestDataKey > todayMonthKey) {
      anchor = latestDataKey;
    } else if (latestDataKey < windowStartFromToday) {
      // Fall back to the latest 6-month window containing archived data
      anchor = latestDataKey;
    }
  }

  return Array.from({ length: 6 }, (_, idx) => shiftMonthKey(anchor, idx - 5));
}

interface BarTooltipProps {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: SixMonthPoint }>;
}

const SixMonthTooltip: React.FC<BarTooltipProps> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-md p-3 text-xs min-w-[235px]">
      <div className="font-semibold text-slate-900 pb-2 mb-2 border-b border-slate-100 flex items-center justify-between gap-3">
        <span>เดือน {point.shortLabel}</span>
        <span className="font-mono-nums text-slate-500 font-normal">
          {point.recordCount > 0 ? `${point.recordCount} งวด` : 'ไม่มีข้อมูล'}
        </span>
      </div>
      <div className="space-y-1.5 font-mono-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 font-sans text-slate-600">
            <span className="w-2.5 h-2.5 rounded-sm bg-sky-700 inline-block" />
            ยอดพึงรับ
          </span>
          <span className="font-semibold text-slate-900">฿{fmtCurrency(point.expectedIncome)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 font-sans text-slate-600">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600 inline-block" />
            ยอดชดเชยจริง
          </span>
          <span className="font-semibold text-emerald-700">
            ฿{fmtCurrency(point.actualIncome)}
          </span>
        </div>
        <div className="pt-1.5 mt-1.5 border-t border-slate-100 flex items-center justify-between gap-4 text-[11px]">
          <span className="font-sans text-slate-500">ส่วนต่าง / อัตราชดเชย</span>
          <span className="text-slate-700">
            ฿{fmtCurrency(point.gapAmount)} ({point.compensationRatePct.toFixed(1)}%)
          </span>
        </div>
      </div>
    </div>
  );
};

export const SixMonthComparisonBarChart: React.FC<SixMonthComparisonBarChartProps> = ({
  records,
  selectedMonth,
  onSelectMonth,
}) => {
  const sixMonthKeys = useMemo(() => buildLastSixMonthKeys(records), [records]);

  const series: SixMonthPoint[] = useMemo(() => {
    const byMonth = new Map<string, ClaimRecord[]>();
    for (const r of records) {
      const list = byMonth.get(r.monthKey) ?? [];
      list.push(r);
      byMonth.set(r.monthKey, list);
    }

    return sixMonthKeys.map((monthKey) => {
      const items = byMonth.get(monthKey) ?? [];
      const totals = computeAggregateTotals(items);
      return {
        monthKey,
        shortLabel: formatMonthKeyThai(monthKey),
        expectedIncome: Number(totals.claimedAmount.toFixed(2)),
        actualIncome: Number(totals.summaryAmount.toFixed(2)),
        gapAmount: Number(totals.claimGap.toFixed(2)),
        compensationRatePct: totals.compensationRatePct,
        recordCount: totals.recordCount,
      };
    });
  }, [records, sixMonthKeys]);

  const sixMonthTotals = useMemo(() => {
    const expected = series.reduce((s, p) => s + p.expectedIncome, 0);
    const actual = series.reduce((s, p) => s + p.actualIncome, 0);
    const rate = expected > 0 ? Math.min(100, (actual / expected) * 100) : 0;
    return { expected, actual, rate };
  }, [series]);

  const rangeLabel =
    series.length === 6
      ? `${series[0].shortLabel} – ${series[5].shortLabel}`
      : '6 เดือนล่าสุด';

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            เปรียบเทียบยอดพึงรับและยอดชดเชยจริง (6 เดือนล่าสุด)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            ช่วง {rangeLabel} · คลิกแท่งกราฟเพื่อกรองข้อมูลรายเดือน
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs font-mono-nums">
          <div>
            <span className="text-slate-500 mr-1.5 font-sans">พึงรับ 6 เดือน:</span>
            <span className="font-semibold text-sky-700">
              ฿{fmtCurrency(sixMonthTotals.expected)}
            </span>
          </div>
          <div>
            <span className="text-slate-500 mr-1.5 font-sans">ชดเชยจริง:</span>
            <span className="font-semibold text-emerald-700">
              ฿{fmtCurrency(sixMonthTotals.actual)} ({sixMonthTotals.rate.toFixed(1)}%)
            </span>
          </div>
        </div>
      </div>

      <div className="w-full h-[300px] min-w-0">
        <ResponsiveContainer width="100%" height={300}>
          <BarChart
            data={series}
            margin={{ top: 10, right: 16, left: 4, bottom: 4 }}
            barGap={6}
            barCategoryGap="24%"
            onClick={(state) => {
              const label = state?.activeLabel;
              if (!label) return;
              const matched = series.find((p) => p.shortLabel === label);
              if (matched && matched.recordCount > 0) {
                onSelectMonth(selectedMonth === matched.monthKey ? 'ALL' : matched.monthKey);
              }
            }}
          >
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
              width={66}
            />
            <Tooltip
              cursor={{ fill: '#f8fafc' }}
              content={(props) => <SixMonthTooltip {...props} />}
            />
            <Legend
              verticalAlign="top"
              align="right"
              height={32}
              iconType="square"
              wrapperStyle={{ fontSize: '12px', color: '#475569' }}
            />
            <Bar
              dataKey="expectedIncome"
              name="ยอดพึงรับ"
              fill="#0369a1"
              radius={[4, 4, 0, 0]}
              maxBarSize={32}
            >
              {series.map((entry) => (
                <Cell
                  key={`exp-${entry.monthKey}`}
                  fill={
                    selectedMonth === 'ALL' || selectedMonth === entry.monthKey
                      ? '#0369a1'
                      : '#bae6fd'
                  }
                  className={entry.recordCount > 0 ? 'cursor-pointer' : undefined}
                />
              ))}
            </Bar>
            <Bar
              dataKey="actualIncome"
              name="ยอดชดเชยจริง"
              fill="#059669"
              radius={[4, 4, 0, 0]}
              maxBarSize={32}
            >
              {series.map((entry) => (
                <Cell
                  key={`act-${entry.monthKey}`}
                  fill={
                    selectedMonth === 'ALL' || selectedMonth === entry.monthKey
                      ? '#059669'
                      : '#a7f3d0'
                  }
                  className={entry.recordCount > 0 ? 'cursor-pointer' : undefined}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};
