import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSyntheticReportFixture } from './test-support/report-fixtures';
import { coverageDay } from './reporting-periods';

let fixture: ReturnType<typeof createSyntheticReportFixture>;
let baires: typeof import('./baires-report');
let nutripet: typeof import('./nutripet-report');
let prices: typeof import('./product-price-analysis');

beforeAll(async () => {
  fixture = createSyntheticReportFixture('2026-08-03T13:05:02.525Z');
  // La captura real guarda el inicio de consulta como ISO completo.
  const database = new DatabaseSync(fixture.commercial);
  database.prepare("UPDATE report_meta SET value = '2025-01-01T00:00:00.000Z' WHERE key = 'coverage_from'").run();
  database.close();
  process.env.SALICE_SPT_DB_PATH = fixture.commercial;
  process.env.SALICE_PENDING_BALANCES_DB_PATH = fixture.pendingBalances;
  baires = await import('./baires-report');
  nutripet = await import('./nutripet-report');
  prices = await import('./product-price-analysis');
});

afterAll(() => {
  delete process.env.SALICE_SPT_DB_PATH;
  delete process.env.SALICE_PENDING_BALANCES_DB_PATH;
  fixture.cleanup();
});

describe('cobertura documental guardada como ISO completo (H08/H09)', () => {
  it('normaliza el día de cobertura y rechaza valores inválidos sin inventar uno', () => {
    expect(coverageDay('2025-01-01T00:00:00.000Z')).toBe('2025-01-01');
    expect(coverageDay('2025-01-01')).toBe('2025-01-01');
    expect(coverageDay('2025-02-30')).toBe('');
    expect(coverageDay('01/01/2025')).toBe('');
    expect(coverageDay('2025-01-01 basura')).toBe('');
    expect(coverageDay(null)).toBe('');
  });

  it('habilita la comparación interanual cuando la cobertura empieza justo el 1 de enero del año anterior', () => {
    expect(baires.getBairesReportMeta().coverageFrom).toBe('2025-01-01');
    expect(nutripet.getNutriPetReportMeta().coverageFrom).toBe('2025-01-01');
    for (const report of [baires.buildBairesReport({ year: '2026', month: '07' }), nutripet.buildNutriPetReport({ year: '2026', month: '07' })]) {
      expect(report?.comparisonAvailable).toBe(true);
      expect(report?.monthly.length).toBeGreaterThan(0);
      // 2026 tiene base 2025 cubierta; 2025 no tiene base 2024 y debe seguir sin comparación.
      expect(report?.monthly.filter((point) => point.month >= '2026-01').every((point) => point.comparisonAvailable)).toBe(true);
      expect(report?.monthly.filter((point) => point.month < '2026-01').every((point) => !point.comparisonAvailable)).toBe(true);
      expect(report?.quarters.every((point) => point.comparisonAvailable)).toBe(true);
    }
  });

  it('entrega a Precios una fecha de cobertura formateable', () => {
    const payload = prices.buildProductPriceAnalysis([], '2026-08-03T13:05:02.525Z');
    if (payload) expect(payload.coverageFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
