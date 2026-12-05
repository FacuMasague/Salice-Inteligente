import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DashboardData } from '../shared/models';
import { createDemoSnapshot } from './data/demo-snapshot';
import { createSyntheticReportFixture } from './test-support/report-fixtures';

let directory: string;
let fixture: ReturnType<typeof createSyntheticReportFixture>;
let snapshot: DashboardData;
let store: typeof import('./store');
let operations: typeof import('./operational-store');
let artifacts: typeof import('./ai-artifacts');
let aiFunctions: typeof import('./ai-functions');
let AiStore: typeof import('./ai-store').AiStore;
const priorOperationsPath = process.env.SALICE_OPERATIONS_DB_PATH;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'salice-content-integration-'));
  mkdirSync(join(directory, 'data'));
  fixture = createSyntheticReportFixture();
  const commercial = join(directory, 'data/spt-gesi.sqlite');
  copyFileSync(fixture.commercial, commercial);
  const database = new DatabaseSync(commercial);
  const template = database.prepare('SELECT * FROM movements LIMIT 1').get()!;
  const row = { ...template, product_id: 'drug', product_name: 'POWER GOLD x1comp. (1MES) 20 a 40 Kg.', units: 2, kilos: 0, net_amount: 1234, sale_date: '2026-07-19', source_document_key: 'synthetic-content-drug' };
  const columns = Object.keys(template);
  database.prepare(`INSERT INTO movements (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...columns.map((column) => row[column as keyof typeof row] ?? template[column]));
  database.close();
  snapshot = createDemoSnapshot();
  const base = snapshot.products[0];
  const drug = { ...base, id: 'drug', sku: 'drug', name: 'POWER GOLD x1comp. (1MES) 20 a 40 Kg.', description: '', pack: 'UN', unit: 'UN', contentKg: 40, stock: 15 };
  const food = { ...base, id: 'food', sku: 'food', name: 'Alimento perro adulto 15 kg', description: '', pack: 'UN', unit: 'UN', contentKg: 15 };
  const cohort = Array.from({ length: 12 }, (_, index) => ({
    ...food, id: `price-${index}`, sku: `price-${index}`, name: 'Alimento perro adulto 1 kg',
    contentKg: 1, price: (index + 4) * 1000, masterStatus: 'active' as const,
    vector: { ...food.vector, perros: 100, gatos: 0, alimento_seco: 100, promocional: 0, premium: 0, economico: 0 },
    vectorMeta: { ...food.vectorMeta, evidence: {} },
  }));
  const client = { ...snapshot.clients[0], seller: 'Edgardo Larrea', invoices: [], purchases: [
    { productId: 'drug', date: '2026-07-19', quantity: 2, total: 1234 },
    { productId: 'food', date: '2026-07-19', quantity: 3, total: 9000 },
  ] };
  snapshot.products = [drug, food, ...cohort];
  snapshot.clients = [client];
  snapshot.logistics = { ...snapshot.logistics, sheets: [], invoices: [{
    id: 'synthetic-delivery', clientId: client.id, number: 'Sintético', issuedAt: '2026-07-19',
    suggestedDeliveryAt: '2026-07-20', amount: 1234, kilos: 80, kiloDataStatus: 'estimated',
    deliveryAddress: 'Domicilio sintético', locality: 'Localidad sintética', assignmentStatus: 'unknown', sheet: null,
  }, {
    id: 'synthetic-delivery-new', clientId: client.id, number: 'Sintético nuevo', issuedAt: '2026-07-19',
    suggestedDeliveryAt: '2026-07-20', amount: 9000, kilos: 45, kiloDataStatus: 'estimated', kiloCalculationVersion: 'net-content-3',
    deliveryAddress: 'Domicilio sintético', locality: 'Localidad sintética', assignmentStatus: 'unknown', sheet: null,
  }] };
  writeFileSync(join(directory, 'data/snapshot.json'), JSON.stringify(snapshot));
  process.env.SALICE_OPERATIONS_DB_PATH = join(directory, 'data/operations.sqlite');
  vi.spyOn(process, 'cwd').mockReturnValue(directory);
  vi.resetModules();
  operations = await import('./operational-store');
  operations.saveClientNote(client.id, 'Nota humana preservada', 'Autor sintético');
  operations.saveProductVectorCorrection('price-11', { key: 'premium', value: 4, reason: 'Revisión humana', actor: 'Autor sintético' });
  store = await import('./store');
  artifacts = await import('./ai-artifacts');
  aiFunctions = await import('./ai-functions');
  ({ AiStore } = await import('./ai-store'));
});

afterAll(() => {
  vi.restoreAllMocks();
  if (priorOperationsPath === undefined) delete process.env.SALICE_OPERATIONS_DB_PATH;
  else process.env.SALICE_OPERATIONS_DB_PATH = priorOperationsPath;
  fixture?.cleanup();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

describe('contenido físico en la carga real aislada', () => {
  it('revalida el peso heredado sin reponerlo ni cambiar ventas, unidades o stock', async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const data = await store.loadSnapshot();
      expect(data.products.find((product) => product.id === 'drug')).toMatchObject({
        contentKg: null, referencePricePerKg: null, units90d: 2, sales90d: 1234, stock: 15,
        kiloDataStatus: 'unavailable', contentEvidence: { status: 'ambiguous', version: 'net-content-3' },
      });
      expect(data.products.find((product) => product.id === 'food')).toMatchObject({ contentKg: 15, units90d: 3, sales90d: 9000, kilos90d: 45 });
    }
    const preserved = JSON.parse(readFileSync(join(directory, 'data/snapshot.json'), 'utf8')) as DashboardData;
    expect(preserved.products.find((product) => product.id === 'drug')?.contentKg).toBe(40);
  });

  it('mantiene la nota y la corrección humana por encima de la posición automática de precios', async () => {
    const data = await store.loadSnapshot();
    expect(data.clients[0].note).toBe('Nota humana preservada');
    expect(data.products.find((product) => product.id === 'price-11')?.vector.premium).toBe(4);
    const evidence = data.products.find((product) => product.id === 'price-11')?.vectorMeta.evidence.premium ?? [];
    expect(evidence.filter((item) => item === 'Corrección de oficina: Revisión humana')).toHaveLength(1);
  });

  it('genera y sirve el brief de Demanda con el mismo hash cuando el snapshot ya usa la política vigente', async () => {
    const data = await store.loadSnapshot();
    const raw = JSON.parse(readFileSync(join(directory, 'data/snapshot.json'), 'utf8')) as DashboardData;
    const normalized = { ...raw, products: raw.products.map((product) => ({ ...product, contentKg: data.products.find((item) => item.id === product.id)?.contentKg ?? null })) };
    expect(aiFunctions.productDemandBriefHash(normalized)).toBe(aiFunctions.productDemandBriefHash(data));
  });

  it('no publica una carga heredada sin trazabilidad como masa verificada', async () => {
    const data = await store.loadSnapshot();
    expect(data.logistics.invoices[0]).toMatchObject({ amount: 1234, deliveryAddress: 'Domicilio sintético', kiloDataStatus: 'unavailable' });
    expect(data.logistics.invoices[0].kilos).toBeUndefined();
    expect(data.logistics.invoices[1]).toMatchObject({ amount: 9000, kilos: 45, kiloDataStatus: 'estimated', kiloCalculationVersion: 'net-content-3' });
  });

  it('oculta el brief con evidencia de kilos anterior, sin borrar ni regenerar artefactos', async () => {
    const data = await store.loadSnapshot();
    const oldData = { ...data, products: data.products.map((product) => product.id === 'drug' ? { ...product, contentKg: 40 } : product) };
    const oldHash = aiFunctions.productDemandBriefHash(oldData)!;
    const currentHash = aiFunctions.productDemandBriefHash(data)!;
    expect(oldHash).not.toBe(currentHash);
    const ai = new AiStore(join(directory, 'data/operations.sqlite'));
    try {
      const runId = ai.startRun({ snapshotAt: data.meta.generatedAt, bundleId: 'synthetic', trigger: 'manual' });
      const insert = (inputHash: string) => ai.createArtifact({
        runId, snapshotAt: data.meta.generatedAt, bundleId: 'synthetic', functionKey: 'product_demand_brief',
        entityType: 'product_demand', entityId: '90-days', model: 'fake-test-provider', effort: 'low',
        promptVersion: 1, schemaVersion: 1, inputHash, requestHash: inputHash, inputJson: '{}',
        outputJson: '{"summary":"Artefacto sintético de selección"}', evidenceRefs: [], status: 'valid',
      });
      const prior = insert(oldHash);
      expect(artifacts.getOperationalBrief('product_demand_brief', data.meta.generatedAt, data)).toBeNull();
      expect(ai.listArtifacts({ functionKey: 'product_demand_brief' }).map((artifact) => artifact.artifactId)).toContain(prior);
      const current = insert(currentHash);
      expect(artifacts.getOperationalBrief('product_demand_brief', data.meta.generatedAt, data)?.artifactId).toBe(current);
    } finally { ai.close(); }
  });
});
