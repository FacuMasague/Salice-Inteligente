import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DashboardData } from '../shared/models';
import { createDemoSnapshot } from './data/demo-snapshot';
import { canonicalJson, sha256 } from './ai-evidence';

let directory: string;
let data: DashboardData;
let artifacts: typeof import('./ai-artifacts');
let aiFunctions: typeof import('./ai-functions');
let AiStore: typeof import('./ai-store').AiStore;
let runId: string | undefined;
const priorOperationsPath = process.env.SALICE_OPERATIONS_DB_PATH;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'salice-ai-vigencia-'));
  mkdirSync(join(directory, 'data'));
  data = createDemoSnapshot();
  writeFileSync(join(directory, 'data/snapshot.json'), JSON.stringify(data));
  process.env.SALICE_OPERATIONS_DB_PATH = join(directory, 'data/operations.sqlite');
  vi.spyOn(process, 'cwd').mockReturnValue(directory);
  vi.resetModules();
  artifacts = await import('./ai-artifacts');
  aiFunctions = await import('./ai-functions');
  ({ AiStore } = await import('./ai-store'));
});

afterAll(() => {
  vi.restoreAllMocks();
  if (priorOperationsPath === undefined) delete process.env.SALICE_OPERATIONS_DB_PATH;
  else process.env.SALICE_OPERATIONS_DB_PATH = priorOperationsPath;
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function withStore<T>(action: (store: InstanceType<typeof AiStore>) => T) {
  const store = new AiStore(join(directory, 'data/operations.sqlite'));
  try { return action(store); } finally { store.close(); }
}

function insertArtifact(input: { functionKey: string; entityType: string; entityId: string; inputHash: string; output: unknown; snapshotAt?: string; input?: unknown }) {
  return withStore((store) => {
    const snapshotAt = input.snapshotAt ?? data.meta.generatedAt;
    runId ??= store.startRun({ snapshotAt: data.meta.generatedAt, bundleId: 'synthetic', trigger: 'manual' });
    return store.createArtifact({
      runId, snapshotAt, bundleId: 'synthetic', functionKey: input.functionKey as never,
      entityType: input.entityType, entityId: input.entityId, model: 'fake-test-provider', effort: 'low',
      promptVersion: 1, schemaVersion: 1, inputHash: input.inputHash, requestHash: `${input.inputHash}:${Math.random()}`,
      inputJson: JSON.stringify(input.input ?? {}), outputJson: JSON.stringify(input.output), evidenceRefs: [], status: 'valid',
    });
  });
}

const explanation = (clientId: number) => ({
  clientId, primaryReason: 'Motivo sintético', secondaryReasons: [], explanation: 'Lectura sintética.',
  evidenceIds: [`client:${clientId}:metric:debt`], commercialOpportunity: '', caution: 'Confirmar.',
});

describe('vigencia de las lecturas de IA frente a la evidencia publicada (H04)', () => {
  it('genera la evidencia de la bandeja sobre los datos publicados aunque reciba el snapshot crudo', async () => {
    const raw: DashboardData = { ...data, clients: data.clients.map((client) => ({ ...client, overdueOutstanding: client.overdueOutstanding + 12_345 })) };
    const store = new AiStore(join(directory, 'data/operations.sqlite'));
    const jobs = await (async () => {
      try {
        const definition = aiFunctions.createAiFunctionDefinitions({ store, snapshotAt: data.meta.generatedAt, servedSnapshot: async () => data })
          .find((item) => item.key === 'commercial_inbox_explanation')!;
        return await definition.buildJobs(raw);
      } finally { store.close(); }
    })();
    expect(jobs.length).toBeGreaterThan(0);
    const { inbox, clients } = aiFunctions.inboxEvidence(data, data.meta.generatedAt);
    const served = clients.find((client) => String(client.clientId) === jobs[0].entityId)!;
    expect(sha256(canonicalJson(jobs[0].evidence))).toBe(aiFunctions.commercialExplanationHash(inbox, served));
  });

  it('muestra la explicación sólo con su evidencia vigente y avisa cuando quedó desactualizada', () => {
    const { inbox, clients } = aiFunctions.inboxEvidence(data, data.meta.generatedAt);
    const target = clients[0];
    const artifactId = insertArtifact({
      functionKey: 'commercial_inbox_explanation', entityType: 'commercial_inbox_client', entityId: String(target.clientId),
      inputHash: aiFunctions.commercialExplanationHash(inbox, target), output: { items: [explanation(target.clientId)] },
    });
    const current = artifacts.attachCommercialExplanations(inbox, data).entries.find((entry) => entry.clientId === target.clientId)!;
    expect(current.aiExplanation?.artifactId).toBe(artifactId);
    expect(current.aiExplanationStale).toBeNull();
    expect(artifacts.getCommercialExplanation(target.clientId, data).artifact?.artifactId).toBe(artifactId);

    const changed: DashboardData = { ...data, clients: data.clients.map((client) => client.id === target.clientId ? { ...client, overdueOutstanding: client.overdueOutstanding + 450_000 } : client) };
    const changedInbox = aiFunctions.inboxEvidence(changed, changed.meta.generatedAt).inbox;
    const stale = artifacts.attachCommercialExplanations(changedInbox, changed).entries.find((entry) => entry.clientId === target.clientId);
    expect(stale).toBeDefined();
    expect(stale!.aiExplanation).toBeNull();
    expect(stale!.aiExplanationStale).toMatchObject({ snapshotAt: data.meta.generatedAt });
    const panel = artifacts.getCommercialExplanation(target.clientId, changed);
    expect(panel.artifact).toBeNull();
    expect(panel.stale).toMatchObject({ snapshotAt: data.meta.generatedAt });
  });

  it('conserva la explicación si el motivo no cambió y sus cifras siguen respaldadas (P2)', () => {
    const { inbox, clients } = aiFunctions.inboxEvidence(data, data.meta.generatedAt);
    const target = clients[1];
    const debt = Number(target.metrics.find((item) => item.id.endsWith(':metric:debt'))?.value ?? 0);
    const money = `$${Math.round(debt).toLocaleString('es-AR')}`;
    const stored = { ...explanation(target.clientId), explanation: `Deuda vencida de ${money}.` };
    insertArtifact({
      functionKey: 'commercial_inbox_explanation', entityType: 'commercial_inbox_client', entityId: String(target.clientId),
      inputHash: aiFunctions.commercialExplanationHash(inbox, target), output: { items: [stored] },
      input: aiFunctions.commercialExplanationEvidence(inbox, target),
    });
    // Cambian sólo las ventas: mismo motivo, otra evidencia.
    const salesChanged: DashboardData = { ...data, clients: data.clients.map((client) => client.id === target.clientId ? { ...client, sales90d: client.sales90d + 7_777 } : client) };
    const salesInbox = aiFunctions.inboxEvidence(salesChanged, salesChanged.meta.generatedAt).inbox;
    const kept = artifacts.attachCommercialExplanations(salesInbox, salesChanged).entries.find((entry) => entry.clientId === target.clientId)!;
    expect(kept.aiExplanation?.output.explanation).toBe(stored.explanation);
    // Mismo motivo, pero el texto cita una cifra que ya no está en la evidencia.
    const outdated = aiFunctions.inboxEvidence(salesChanged, salesChanged.meta.generatedAt);
    const citingTarget = clients[2];
    insertArtifact({
      functionKey: 'commercial_inbox_explanation', entityType: 'commercial_inbox_client', entityId: String(citingTarget.clientId),
      inputHash: 'evidencia-anterior', output: { items: [{ ...explanation(citingTarget.clientId), explanation: 'Compró $9.876.543 hace 4567 días.' }] },
      input: aiFunctions.commercialExplanationEvidence(outdated.inbox, citingTarget),
    });
    const hidden = artifacts.attachCommercialExplanations(salesInbox, salesChanged).entries.find((entry) => entry.clientId === citingTarget.clientId)!;
    expect(hidden.aiExplanation).toBeNull();
    // Cambia la deuda: cambia el motivo, se avisa y la generación la vuelve a pedir.
    const debtChanged: DashboardData = { ...data, clients: data.clients.map((client) => client.id === target.clientId ? { ...client, overdueOutstanding: client.overdueOutstanding + 450_000 } : client) };
    const debtInbox = aiFunctions.inboxEvidence(debtChanged, debtChanged.meta.generatedAt);
    const stale = artifacts.attachCommercialExplanations(debtInbox.inbox, debtChanged).entries.find((entry) => entry.clientId === target.clientId)!;
    expect(stale.aiExplanation).toBeNull();
    const storedClient = withStore((store) => aiFunctions.storedExplanationClient(store, target.clientId));
    const changedClient = debtInbox.clients.find((client) => client.clientId === target.clientId)!;
    expect(aiFunctions.commercialExplanationMotive(storedClient!.client)).not.toBe(aiFunctions.commercialExplanationMotive(changedClient));
  });

  it('no presenta como vigente una explicación heredada por lote, sin borrarla', () => {
    const { inbox, clients } = aiFunctions.inboxEvidence(data, data.meta.generatedAt);
    const target = clients[clients.length - 1];
    const legacyId = insertArtifact({
      functionKey: 'commercial_inbox_explanation', entityType: 'commercial_inbox_batch', entityId: 'legacy-batch',
      inputHash: 'legacy', output: { items: [explanation(target.clientId)] }, snapshotAt: '2026-07-27T16:43:51.397Z',
    });
    const entry = artifacts.attachCommercialExplanations(inbox, data).entries.find((item) => item.clientId === target.clientId)!;
    expect(entry.aiExplanation).toBeNull();
    expect(entry.aiExplanationStale).toMatchObject({ snapshotAt: '2026-07-27T16:43:51.397Z' });
    expect(withStore((store) => store.listArtifacts({ functionKey: 'commercial_inbox_explanation' }).map((item) => item.artifactId))).toContain(legacyId);
  });

  it('aplica un vector de IA sólo mientras el maestro del producto sea el que se clasificó', () => {
    const product = data.products[0];
    const output = {
      vector: { ...product.vector, premium: 77 }, confidence: 0.9, evidence: [], warnings: [],
      declaredCombinations: { species: '', lifeStage: '', petSize: '' },
    };
    insertArtifact({
      functionKey: 'product_vectorization', entityType: 'product', entityId: product.id, inputHash: 'vector', output,
      input: { productId: product.id, name: product.name, description: product.description, brand: product.brand, line: product.line, group: product.group, pack: product.pack },
    });
    expect(artifacts.applyAiProductVectors(data).products[0].vector.premium).toBe(77);
    const renamed = { ...data, products: [{ ...product, name: `${product.name} OTRA PRESENTACIÓN` }, ...data.products.slice(1)] };
    expect(artifacts.applyAiProductVectors(renamed).products[0].vector.premium).toBe(product.vector.premium);
  });

  it('publica resúmenes de vendedores y el brief diario sólo con el hash de la evidencia actual', () => {
    const [seller] = aiFunctions.sellerEvidence(data);
    const summary = { seller: seller.seller, headline: 'Resumen sintético', signals: [], reviewItems: [] };
    insertArtifact({ functionKey: 'seller_summary', entityType: 'seller', entityId: seller.seller, inputHash: 'otra-evidencia', output: { items: [summary] } });
    expect(artifacts.getSellerSummaries(data).map((item) => item.entityId)).not.toContain(seller.seller);
    const currentSeller = insertArtifact({ functionKey: 'seller_summary', entityType: 'seller', entityId: seller.seller, inputHash: aiFunctions.sellerSummaryHash(seller), output: { items: [summary] } });
    expect(artifacts.getSellerSummaries(data).find((item) => item.entityId === seller.seller)?.artifactId).toBe(currentSeller);

    const job = aiFunctions.commercialDailyBriefJob(data, data.meta.generatedAt);
    insertArtifact({ functionKey: 'commercial_daily_brief', entityType: 'commercial_daily', entityId: job.entityId, inputHash: 'otra-evidencia', output: { summary: 'Viejo' } });
    expect(artifacts.getOperationalBrief('commercial_daily_brief', data.meta.generatedAt, data)).toBeNull();
    const brief = insertArtifact({ functionKey: 'commercial_daily_brief', entityType: 'commercial_daily', entityId: job.entityId, inputHash: job.inputHash, output: { summary: 'Vigente' } });
    expect(artifacts.getOperationalBrief('commercial_daily_brief', data.meta.generatedAt, data)?.artifactId).toBe(brief);
  });
});
