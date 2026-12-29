import { ResponsiveContainer, LineChart, Line, CartesianGrid, XAxis, YAxis, Tooltip, ReferenceLine } from 'recharts';
import { month, nf } from '../utils/core';
import { rafModelColor, rafModelLabel, type RafModel, type RafPoint } from '../data/raf';

/** Synthetic demonstration demand with the test-window forecasts (Jul-Dec 2002) and the 6-month projection. */
export function RafForecastChart({ data, show, testStart, projectionStart, compact = false }: { data: RafPoint[]; show: RafModel[]; testStart: string; projectionStart: string; compact?: boolean; }) {
  const points = compact ? data.slice(-30) : data;
  return (
    <div className={`chart-box forecast-chart ${compact ? 'compact' : ''}`} role="img" aria-label="Synthetic monthly demand history with test-window forecasts and a six-month projection. See the table view for exact values.">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 24, right: 30, left: 0, bottom: 2 }}>
          <CartesianGrid stroke="var(--chart-grid, #EAEBD8)" vertical={false} />
          <XAxis dataKey="month" tickFormatter={month} fontSize={11} tick={{ fill: 'var(--chart-tick, #616856)' }} tickLine={false} axisLine={false} minTickGap={compact ? 30 : 42} />
          <YAxis width={38} fontSize={11} tick={{ fill: 'var(--chart-tick, #616856)' }} axisLine={false} tickLine={false} allowDecimals={false} />
          <Tooltip contentStyle={{ borderRadius: 14, border: '1px solid var(--border)', background: 'var(--card)', fontSize: 12 }} labelFormatter={value => month(String(value))} formatter={(value, name) => [nf(Number(value), 2), name]} />
          <Line type="linear" dataKey="actual" stroke="var(--chart-actual, #34382F)" strokeWidth={1.8} dot={false} name="Actual demand" isAnimationActive={false} />
          {show.map(m => <Line key={m} type="linear" dataKey={m} stroke={rafModelColor[m]} strokeWidth={2.4} strokeDasharray={({ naive: '3 4', croston: '9 4 2 4', tsb: '7 4', gbm: '2 2' } as const)[m]} dot={false} connectNulls={false} name={rafModelLabel[m]} isAnimationActive={false} />)}
          <ReferenceLine x={testStart} stroke="#8E9979" strokeDasharray="3 4" label={{ value: 'Test →', position: 'insideTopRight', fontSize: 10, fill: 'var(--chart-tick, #616856)' }} />
          <ReferenceLine x={projectionStart} stroke="#8E9979" strokeDasharray="3 4" label={{ value: 'Projection', position: 'top', fontSize: 10, fill: 'var(--chart-tick, #616856)' }} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
