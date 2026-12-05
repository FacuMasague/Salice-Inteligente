import { describe, expect, it } from 'vitest';
import { lastMonthWindows } from './last-month-window';

describe('ventanas del último mes (Inicio, 05/11/2026)', () => {
  it('compara hasta el mismo día del mes anterior', () => {
    expect(lastMonthWindows('2026-11-05')).toEqual({ current: { from: '2026-10-06', through: '2026-11-05' }, previous: { from: '2026-09-06', through: '2026-10-05' } });
  });

  it('lleva un día inexistente al último día del mes', () => {
    expect(lastMonthWindows('2026-03-31')).toEqual({ current: { from: '2026-03-01', through: '2026-03-31' }, previous: { from: '2026-02-01', through: '2026-02-28' } });
    expect(lastMonthWindows('2026-01-15')).toEqual({ current: { from: '2025-12-16', through: '2026-01-15' }, previous: { from: '2025-11-16', through: '2025-12-15' } });
  });
});
