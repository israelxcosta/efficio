import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Calendar, monthGrid } from './date-picker';
import { Input } from './input';

describe('date picker', () => {
  it('shows 6 weeks starting on Sunday, with the days of the neighbouring months', () => {
    const grid = monthGrid(2026, 11); // dezembro de 2026 starts on a Tuesday
    expect(grid).toHaveLength(42);
    expect(grid[0]).toEqual({ date: '2026-11-29', day: 29, inMonth: false });
    expect(grid[2]).toEqual({ date: '2026-12-01', day: 1, inMonth: true });
    expect(grid.filter((d) => d.inMonth)).toHaveLength(31);
  });

  it('renders the month, marks the chosen day and disables days outside min/max', () => {
    const html = renderToStaticMarkup(<Calendar value="2026-12-15" min="2026-12-10" onSelect={() => {}} />);
    expect(html).toContain('dezembro de 2026');
    expect(html).toMatch(/aria-pressed="true"[^>]*aria-label="15 de dezembro de 2026"/);
    expect(html).toMatch(/disabled=""[^>]*aria-label="9 de dezembro de 2026"/);
    expect(html).toContain('Limpar');
    expect(html).toContain('Hoje');
  });

  it('every <Input type="date"> gets the calendar button; width classes stay on the wrapper', () => {
    const html = renderToStaticMarkup(<Input type="date" className="h-9 w-[150px]" aria-label="De" />);
    expect(html).toContain('aria-label="Abrir calendário"');
    expect(html).toMatch(/<div class="relative w-\[150px\]">/);
    expect(html).toMatch(/type="date"[^>]*class="[^"]*h-9/);
  });
});
