import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSyntheticReportFixture } from './test-support/report-fixtures';

let fixture: ReturnType<typeof createSyntheticReportFixture>;
let dashboard: typeof import('./receivables-dashboard');
let balances: typeof import('./pending-balances-report');

beforeAll(async () => {
  fixture = createSyntheticReportFixture();
  vi.stubEnv('SALICE_PENDING_BALANCES_DB_PATH', fixture.pendingBalances);
  vi.stubEnv('SALICE_OPERATIONS_DB_PATH', join(fixture.directory, 'operations.sqlite'));
  const database = new DatabaseSync(fixture.pendingBalances);
  database.exec(`
    ALTER TABLE documents ADD COLUMN seller TEXT NOT NULL DEFAULT '';
    UPDATE documents SET seller = (SELECT seller FROM clients WHERE clients.client_id = documents.client_id);
  `);
  const insert = database.prepare(`INSERT INTO documents
    (document_id, client_id, document_number, issued_at, due_at, outstanding, credit_term_days, payment_method, status, seller)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insert.run('synthetic:mixed', 1, 'FAC A 0001-00000006', '2026-01-01', '2026-01-01', 3_000, 0, 'CONTADO', 'overdue', 'Ana Ottaviano');
  insert.run('synthetic:invalid-seller', 1, 'FAC A 0001-00000007', '2026-01-01', '2026-01-01', 9_000, 0, 'CONTADO', 'overdue', 'Sin vendedor');
  database.close();
  dashboard = await import('./receivables-dashboard');
  balances = await import('./pending-balances-report');
});

afterAll(() => {
  fixture.cleanup();
  vi.unstubAllEnvs();
});

describe('seguimiento de cobranzas con documentos de varios vendedores', () => {
  it('mantiene el vendedor documental en conteos y bandas del filtro simple', () => {
    const report = dashboard.buildReceivablesDashboard({ seller: 'Edgardo Larrea' })!;
    expect(report).toMatchObject({ pendingBalance: 15_000, openDocuments: 2, overdueDocuments: 1 });
    expect(report.aging.reduce((sum, band) => sum + band.amount, 0)).toBe(report.pendingBalance);
    expect(report.aging.find((band) => band.key === 'overdue_90')).toMatchObject({ amount: 0, documents: 0 });
  });

  it('no usa la deuda de otro vendedor para incluir un cliente por antigüedad', () => {
    const report = dashboard.buildReceivablesDashboard({ seller: 'Edgardo Larrea', aging: 'overdue_90' })!;
    expect(report).toMatchObject({ pendingBalance: 0, clientsWithBalance: 0, openDocuments: 0 });
    expect(report.rows).toEqual([]);
  });

  it('conserva todo el saldo del vendedor seleccionado para el cliente elegible', () => {
    const report = dashboard.buildReceivablesDashboard({ seller: ['Edgardo Larrea', 'Ana Ottaviano'], aging: 'overdue_90' })!;
    expect(report).toMatchObject({ pendingBalance: 18_000, clientsWithBalance: 1, openDocuments: 3 });
    expect(report.aging.find((band) => band.key === 'overdue_90')?.amount).toBe(3_000);
    expect(report.aging.find((band) => band.key === 'not_due')?.amount).toBe(5_000);
  });

  it('conserva el total empresarial y las exclusiones de mínimo, cliente y vendedor', () => {
    const report = dashboard.buildReceivablesDashboard({})!;
    const base = balances.buildPendingBalancesReport({})!;
    expect(report).toMatchObject({ pendingBalance: 26_000, openDocuments: 4, clientsWithBalance: 2 });
    expect(report.pendingBalance).toBe(base.pendingBalance);
    expect(report.openDocuments).toBe(base.openDocuments);
    expect(report.aging.reduce((sum, band) => sum + band.amount, 0)).toBe(base.pendingBalance);
  });
});
