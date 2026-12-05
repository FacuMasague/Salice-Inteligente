import { describe, expect, it } from 'vitest';
import { compactDate, longDate, shortDate } from './format';

describe('formatos de fecha', () => {
  it('mantiene el día calendario en fechas sin hora', () => {
    expect(longDate('2026-07-17')).toContain('17 de julio de 2026');
  });
});

describe('fechas de cobertura y datos inválidos (H09)', () => {
  it('formatea el día de un ISO con hora sin desplazarlo por zona horaria', () => {
    expect(compactDate('2025-01-01T00:00:00.000Z')).toBe(compactDate('2025-01-01'));
    expect(compactDate('2025-01-01')).toContain('01/01');
    expect(shortDate('2026-10-21T18:01:03.878Z')).toBe(shortDate('2026-10-21'));
  });

  it('muestra «Sin dato» en lugar de romper la pantalla o usar la fecha actual', () => {
    for (const value of ['', 'basura', '2025-13-45', '21/10/2026']) {
      expect(() => compactDate(value)).not.toThrow();
      expect(compactDate(value)).toBe('Sin dato');
      expect(shortDate(value)).toBe('Sin dato');
      expect(longDate(value)).toBe('Sin dato');
    }
  });
});
