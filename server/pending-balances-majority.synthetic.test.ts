import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSyntheticReportFixture } from './test-support/report-fixtures';

let fixture: ReturnType<typeof createSyntheticReportFixture>;
let balances: typeof import('./pending-balances-report');

beforeAll(async () => {
  fixture = createSyntheticReportFixture();
  vi.stubEnv('SALICE_PENDING_BALANCES_DB_PATH', fixture.pendingBalances);
  vi.stubEnv('SALICE_OPERATIONS_DB_PATH', join(fixture.directory, 'operations.sqlite'));
  const database = new DatabaseSync(fixture.pendingBalances);
  database.exec(`
    ALTER TABLE documents ADD COLUMN seller TEXT NOT NULL DEFAULT '';
    DELETE FROM documents WHERE client_id = 1;
  `);
  const insert = database.prepare(`INSERT INTO documents
    (document_id, client_id, document_number, issued_at, due_at, outstanding, credit_term_days, payment_method, status, seller)
    VALUES (?, 1, ?, '2026-01-01', '2026-12-31', ?, 0, 'CONTADO', 'not_due', ?)`);
  // 1000,10 + 1000,20 suma 2000,3000000000002 en binario: el mismo saldo en centavos.
  insert.run('tie:edgardo-1', 'FAC A 0001-00000101', 1_000.1, 'Edgardo Larrea');
  insert.run('tie:edgardo-2', 'FAC A 0001-00000102', 1_000.2, 'Edgardo Larrea');
  insert.run('tie:ana', 'FAC A 0001-00000103', 2_000.3, 'Ana Ottaviano');
  database.close();
  balances = await import('./pending-balances-report');
});

afterAll(() => {
  fixture.cleanup();
  vi.unstubAllEnvs();
});

describe('atribución mayoritaria de Saldos pendientes', () => {
  it('resuelve un empate en centavos por orden alfabético y no por ruido de coma flotante', () => {
    const report = balances.buildPendingBalancesReport({})!;
    const client = report.clients.find((row) => row.clientId === 1)!;
    expect(client.pendingBalance).toBeCloseTo(4_000.6, 2);
    expect(client.seller).toBe('Ana Ottaviano');
  });
});
