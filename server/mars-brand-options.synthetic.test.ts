import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSyntheticReportFixture } from './test-support/report-fixtures';

let fixture: ReturnType<typeof createSyntheticReportFixture>;
let mars: typeof import('./mars-report');

beforeAll(async () => {
  fixture = createSyntheticReportFixture('2026-08-03T13:05:02.525Z');
  const database = new DatabaseSync(fixture.commercial);
  const template = database.prepare("SELECT * FROM movements WHERE product_group = 'Pet Nutrition' AND sale_date >= '2026-07-01' LIMIT 1").get()!;
  const columns = Object.keys(template);
  const row = { ...template, brand: 'Temptation', product_id: 'TEMPT', product_name: 'Temptations sintético', source_document_key: 'mars-brand-option:1' };
  database.prepare(`INSERT INTO movements (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...columns.map((column) => row[column as keyof typeof row] ?? template[column]));
  database.close();
  process.env.SALICE_SPT_DB_PATH = fixture.commercial;
  process.env.SALICE_PENDING_BALANCES_DB_PATH = fixture.pendingBalances;
  mars = await import('./mars-report');
});

afterAll(() => {
  delete process.env.SALICE_SPT_DB_PATH;
  delete process.env.SALICE_PENDING_BALANCES_DB_PATH;
  fixture.cleanup();
});

describe('opciones de marca de Mars (H11)', () => {
  it('ofrece en el selector toda marca que aparece en el desglose, incluida Temptation', () => {
    const meta = mars.getMarsReportMeta();
    const report = mars.buildMarsReport({})!;
    expect(report.brands.map((row) => row.brand)).toContain('Temptation');
    for (const row of report.brands) expect(meta.options.brand).toContain(row.brand);
    const filtered = mars.buildMarsReport({ brand: 'Temptation' })!;
    expect(filtered.filters.brand).toBe('Temptation');
    expect(filtered.brands.map((row) => row.brand)).toEqual(['Temptation']);
  });
});
