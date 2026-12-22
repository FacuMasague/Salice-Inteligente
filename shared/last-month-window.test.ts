import { describe, expect, it } from 'vitest';
import { monthToDateWindows } from './last-month-window';

describe('ventanas del mes en curso (Inicio, 22/12/2026)', () => {
  it('compara el mes en curso con el anterior hasta la misma fecha', () => {
    expect(monthToDateWindows('2026-12-22')).toEqual({ current: { from: '2026-12-01', through: '2026-12-22' }, previous: { from: '2026-11-01', through: '2026-11-22' } });
    expect(monthToDateWindows('2026-12-01')).toEqual({ current: { from: '2026-12-01', through: '2026-12-01' }, previous: { from: '2026-11-01', through: '2026-11-01' } });
  });

  it('cruza el año y lleva un día inexistente al último día del mes', () => {
    expect(monthToDateWindows('2027-01-15')).toEqual({ current: { from: '2027-01-01', through: '2027-01-15' }, previous: { from: '2026-12-01', through: '2026-12-15' } });
    expect(monthToDateWindows('2026-03-31')).toEqual({ current: { from: '2026-03-01', through: '2026-03-31' }, previous: { from: '2026-02-01', through: '2026-02-28' } });
  });
});
