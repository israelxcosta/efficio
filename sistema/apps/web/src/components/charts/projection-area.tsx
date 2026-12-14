import { ReferenceArea } from 'recharts';

/** The projected periods of a chart, shaded with the word "Projeção" (cash flow, contacts). */
export function ProjectionArea({ from, to }: { from: string; to: string }) {
  return (
    <ReferenceArea
      x1={from}
      x2={to}
      fill="var(--app-chart-accent)"
      fillOpacity={0.06}
      stroke="var(--app-chart-accent)"
      strokeOpacity={0.2}
      strokeDasharray="4 4"
      label={{ value: 'Projeção', position: 'insideTop', fill: 'var(--app-muted)', fontSize: 11 }}
    />
  );
}
