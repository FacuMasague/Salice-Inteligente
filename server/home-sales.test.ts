import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const directory = mkdtempSync(join(tmpdir(), 'salice-home-sales-'));
const path = join(directory, 'spt.sqlite');
let explorer: typeof import('./sales-explorer');

beforeAll(async () => {
  const database = new DatabaseSync(path);
  database.exec(`
    CREATE TABLE report_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO report_meta VALUES ('captured_at', '2026-12-05T19:00:00.000Z');
    CREATE TABLE movements (
      sale_date TEXT, product_id TEXT, product_name TEXT, client_name TEXT, client_id INTEGER, brand TEXT, category TEXT,
      product_group TEXT, channel TEXT, zone TEXT, units REAL, kilos REAL, net_amount REAL, company_id INTEGER, branch_id INTEGER,
      issuer_name TEXT, client_status TEXT, seller TEXT, branch_seller TEXT, series TEXT, point_of_sale_id INTEGER, invoice_number INTEGER,
      source_document_key TEXT, source_kind TEXT
    );
  `);
  const insert = database.prepare(`INSERT INTO movements VALUES (?, ?, ?, ?, ?, ?, 'Alimentos', 'Grupo', 'Canal', 'Zona', 1, ?, ?, ?, 3, 'Salice Distribuciones S.A.', 'Activo', ?, ?, 'A', 1, ?, ?, ?)`);
  let number = 0;
  const add = (day: string, client: number, product: string, brand: string, seller: string, net: number, options: { name?: string; company?: number } = {}) => {
    number += 1;
    insert.run(day, product, `Producto ${product}`, options.name ?? `Cliente ${client}`, client, brand, net / 10, net, options.company ?? 3, seller, seller, number, `doc-${number}`, net < 0 ? 'credit_note' : 'invoice');
  };
  add('2026-12-01', 1, 'P1', 'Raza', 'Andres Dominguez', 1000);
  add('2026-12-04', 1, 'P1', 'Raza', 'Andres Dominguez', -200); // la nota de crédito resta
  add('2026-12-02', 2, 'P2', 'Whiskas', 'Edgardo Larrea', 500);
  add('2026-12-02', 3, 'P2', 'Whiskas', 'Edgardo Larrea', 300);
  add('2026-12-03', 3, 'P2', 'Whiskas', 'Edgardo Larrea', -300); // compra anulada: no es comprador
  add('2026-12-03', 4, 'P2', 'Whiskas', 'Edgardo Larrea', -50); // sólo nota de crédito: no es comprador
  add('2026-12-03', 5, 'P1', 'Raza', 'Andres Dominguez', 9000, { name: 'Consumidor Final' });
  add('2026-12-03', 6, 'P1', 'Raza', 'Andres Dominguez', 9000, { company: 7 });
  add('2026-12-03', 7, 'P1', 'Raza', 'Telemarketing', 9000);
  add('2026-11-05', 1, 'P1', 'Raza', 'Andres Dominguez', 400);
  add('2026-11-06', 2, 'P2', 'Whiskas', 'Edgardo Larrea', 9000); // después de la misma fecha
  database.close();
  vi.stubEnv('SALICE_SPT_DB_PATH', path);
  explorer = await import('./sales-explorer');
});

afterAll(() => { vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }); });

describe('ventas de Inicio', () => {
  it('usa importe neto, resta notas de crédito y compara hasta la misma fecha', () => {
    const sales = explorer.buildHomeSales()!;
    expect(sales.current).toEqual({ from: '2026-12-01', through: '2026-12-05', netAmount: 1250, kilos: 125, buyers: 2 });
    expect(sales.previous).toEqual({ from: '2026-11-01', through: '2026-11-05', netAmount: 400, kilos: 40, buyers: 1 });
    expect(sales.topBrands).toEqual([{ name: 'Raza', netAmount: 800, previousNetAmount: 400 }, { name: 'Whiskas', netAmount: 450, previousNetAmount: 0 }]);
    expect(sales.topSellers.map((row) => row.name)).toEqual(['Andres Dominguez', 'Edgardo Larrea']);
    expect(sales.topProducts[0]).toEqual({ name: 'Producto P1', netAmount: 800, previousNetAmount: 400 });
  });

  it('da el mismo total que el Explorador de Ventas en el mismo período', () => {
    const sales = explorer.buildHomeSales()!;
    const report = explorer.buildSalesExplorer({ from: '2026-12-01', to: '2026-12-05' })!;
    expect(sales.current.netAmount).toBeCloseTo(report.summary.netAmount, 6);
    expect(sales.current.kilos).toBeCloseTo(report.summary.kilos, 6);
  });
});
