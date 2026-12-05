import { describe, expect, it } from 'vitest';
import { productGroupLabel } from './product-group-labels';
import { sqliteUpper } from '../server/report-universes';

describe('grupos de artículos (05/11/2026)', () => {
  it('muestra el grupo Provet de GESI como Nutrición Profesional', () => {
    expect(productGroupLabel('Provet')).toBe('Nutrición Profesional');
    expect(productGroupLabel(' PROVET ')).toBe('Nutrición Profesional');
    expect(productGroupLabel('Baires SPT')).toBe('Baires SPT');
    expect(productGroupLabel('')).toBe('');
  });

  it('pasa a mayúsculas igual que SQLite, sin tocar las letras acentuadas', () => {
    expect(sqliteUpper('Nutrición Profesional')).toBe('NUTRICIóN PROFESIONAL');
  });
});
