import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

let directory: string;
let buildReportEvidence: typeof import('./ai-functions').buildReportEvidence;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'salice-narrative-evidence-'));
  vi.stubEnv('SALICE_OPERATIONS_DB_PATH', join(directory, 'operations.sqlite'));
  ({ buildReportEvidence } = await import('./ai-functions'));
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

describe('período declarado a la IA en narrativas de reportes (H07)', () => {
  it('marca como parcial un mes de Ventas Comercial cortado al 21 aunque tenga comparación', () => {
    const base = { periodStart: '2026-10-01', comparisonAvailable: true, current: {}, comparison: {} };
    expect(buildReportEvidence('commercial-sales', { ...base, periodEnd: '2026-10-21' }).partial).toBe(true);
    expect(buildReportEvidence('commercial-sales', { ...base, periodEnd: '2026-09-30' }).partial).toBe(false);
    expect(buildReportEvidence('commercial-sales', { ...base, periodEnd: '2026-09-30', comparisonAvailable: false }).partial).toBe(true);
  });

  it('declara la cartera de Saldos como estado al corte y no como la ventana de ventas', () => {
    const evidence = buildReportEvidence('pending-balances', { salesWindowFrom: '2026-09-22', sourceMaxDate: '2026-10-21' });
    expect(evidence.period).toBe('Cartera al 2026-10-21');
    expect(evidence.warnings.map((item) => item.text).join(' ')).toContain('no son el período de la cartera');
  });
});
