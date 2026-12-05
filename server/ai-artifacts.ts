import type {
  AiCommercialExplanation,
  AiExecutiveBrief,
  AiOperationalBrief,
  AiReportNarrative,
  AiSellerSummary,
  AiStaleArtifactReference,
  AiStoredArtifact,
} from '../shared/ai.js';
import type {
  CommercialInboxPayload,
  DashboardData,
  ExecutiveSummaryPayload,
  VectorKey,
} from '../shared/models.js';
import { VECTOR_KEYS } from '../shared/product-vectors.js';
import {
  commercialDailyBriefJob,
  commercialExplanationHash,
  commercialExplanationMotive,
  commercialInboxClientEvidence,
  executiveBriefHash,
  inboxEvidence,
  productDemandBriefHash,
  reportNarrativeHash,
  sellerEvidence,
  sellerSummaryHash,
  storedExplanationClient,
  type AiReportId,
} from './ai-functions.js';
import { citedFiguresSupported } from './ai-quality.js';
import { AiStore } from './ai-store.js';

interface ProductVectorOutput {
  vector: Record<VectorKey, number>;
  confidence: number;
  evidence: Array<{ dimension: VectorKey; source: string; explanation: string }>;
  warnings: string[];
  declaredCombinations: {
    species: string;
    lifeStage: string;
    petSize: string;
  };
}

function withStore<T>(action: (store: AiStore) => T) {
  const store = new AiStore();
  try {
    return action(store);
  } finally {
    store.close();
  }
}

// Campos del maestro que la IA leyó para clasificar el producto. Si alguno
// cambió, el vector generado describe otro producto y no se aplica.
const PRODUCT_IDENTITY_KEYS = ['name', 'description', 'brand', 'line', 'group', 'pack'] as const;

function sameProductIdentity(input: unknown, product: DashboardData['products'][number]) {
  if (!input || typeof input !== 'object') return false;
  const stored = input as Record<string, unknown>;
  return PRODUCT_IDENTITY_KEYS.every((key) => String(stored[key] ?? '') === String(product[key] ?? ''));
}

export function applyAiProductVectors(snapshot: DashboardData): DashboardData {
  return withStore((store) => ({
    ...snapshot,
    products: snapshot.products.map((product) => {
      const artifact = store.latestArtifact<ProductVectorOutput>({
        functionKey: 'product_vectorization',
        entityType: 'product',
        entityId: product.id,
      });
      if (!artifact || !sameProductIdentity(store.artifactInput(artifact.artifactId), product)) return product;
      const evidence = Object.fromEntries(VECTOR_KEYS.map((key) => [
        key,
        artifact.output.evidence
          .filter((item) => item.dimension === key)
          .map((item) => `IA auditable · ${item.source}: ${item.explanation}`)
          .slice(0, 4),
      ]).filter(([, values]) => (values as string[]).length)) as Partial<Record<VectorKey, string[]>>;
      const declaredCombinations = Object.fromEntries(
        Object.entries(artifact.output.declaredCombinations)
          .filter(([, value]) => value.trim()),
      );
      return {
        ...product,
        vector: artifact.output.vector,
        vectorMeta: {
          ...product.vectorMeta,
          confidence: artifact.output.confidence,
          evidence,
          declaredCombinations,
        },
      };
    }),
  }));
}

export function getReportNarrative(
  reportId: AiReportId,
  payload: unknown,
  snapshotAt: string,
): AiStoredArtifact<AiReportNarrative> | null {
  return withStore((store) => store.latestArtifact<AiReportNarrative>({
    functionKey: 'report_narrative',
    entityType: 'report',
    entityId: reportId,
    snapshotAt,
    inputHash: reportNarrativeHash(reportId, payload),
  }));
}

export function getExecutiveBrief(
  payload: ExecutiveSummaryPayload,
): AiStoredArtifact<AiExecutiveBrief> | null {
  return withStore((store) => store.latestArtifact<AiExecutiveBrief>({
    functionKey: 'executive_summary',
    entityType: 'executive',
    entityId: 'how-are-we',
    snapshotAt: payload.snapshotAt,
    inputHash: executiveBriefHash(payload),
  }));
}

type CommercialExplanationArtifact = AiStoredArtifact<AiCommercialExplanation>;

function clientExplanation(
  artifact: AiStoredArtifact<{ items: AiCommercialExplanation[] }>,
  clientId: number,
): CommercialExplanationArtifact | null {
  const item = artifact.output.items.find((candidate) => candidate.clientId === clientId);
  return item ? { ...artifact, entityType: 'client', entityId: String(clientId), output: item } : null;
}

/**
 * Una explicación sigue vigente con la misma evidencia, o con el mismo motivo
 * (bloqueo, banda de riesgo, deuda) si toda cifra que cita sigue respaldada.
 */
function currentClientExplanation(store: AiStore, client: ReturnType<typeof commercialInboxClientEvidence>[number], inputHash: string) {
  const exact = store.latestArtifact<{ items: AiCommercialExplanation[] }>({
    functionKey: 'commercial_inbox_explanation',
    entityType: 'commercial_inbox_client',
    entityId: String(client.clientId),
    inputHash,
  });
  if (exact) return clientExplanation(exact, client.clientId);
  const stored = storedExplanationClient(store, client.clientId);
  if (!stored || commercialExplanationMotive(stored.client) !== commercialExplanationMotive(client)) return null;
  const explanation = clientExplanation(stored.artifact, client.clientId);
  if (!explanation) return null;
  const currentRefs = new Set([...client.metrics, ...client.signals, ...client.opportunities].map((item) => item.id));
  const { clientId: _clientId, evidenceIds, ...texts } = explanation.output;
  return evidenceIds.every((id) => currentRefs.has(id)) && citedFiguresSupported(texts, client) ? explanation : null;
}

/** Última explicación guardada por cliente, vigente o no; sólo se usa para avisar que quedó desactualizada. */
function latestExplanationsByClient(store: AiStore) {
  const byClient = new Map<number, CommercialExplanationArtifact>();
  store.listArtifacts<{ items: AiCommercialExplanation[] }>({ functionKey: 'commercial_inbox_explanation' })
    .forEach((artifact) => artifact.output.items.forEach((item) => {
      if (!byClient.has(item.clientId)) byClient.set(item.clientId, clientExplanation(artifact, item.clientId)!);
    }));
  return byClient;
}

function staleReference(artifact: CommercialExplanationArtifact | undefined): AiStaleArtifactReference | null {
  return artifact ? { generatedAt: artifact.generatedAt, snapshotAt: artifact.snapshotAt } : null;
}

/**
 * Adjunta sólo explicaciones generadas con la misma evidencia que hoy publica
 * la bandeja. Una explicación anterior no se presenta como actual: se informa
 * su fecha para que la oficina sepa que existe y quedó desactualizada.
 */
export function attachCommercialExplanations(
  payload: CommercialInboxPayload,
  data: DashboardData,
): CommercialInboxPayload {
  const evidence = new Map(commercialInboxClientEvidence(data, payload).map((client) => [client.clientId, client]));
  return withStore((store) => {
    const latest = latestExplanationsByClient(store);
    return {
      ...payload,
      entries: payload.entries.map((entry) => {
        const client = evidence.get(entry.clientId);
        const current = client ? currentClientExplanation(store, client, commercialExplanationHash(payload, client)) : null;
        return {
          ...entry,
          aiExplanation: current,
          aiExplanationStale: current ? null : staleReference(latest.get(entry.clientId)),
        };
      }),
    };
  });
}

export function getCommercialExplanation(clientId: number, data: DashboardData) {
  const { inbox, clients } = inboxEvidence(data, data.meta.generatedAt, clientId);
  const client = clients.find((item) => item.clientId === clientId);
  return withStore((store) => {
    const artifact = client ? currentClientExplanation(store, client, commercialExplanationHash(inbox, client)) : null;
    return {
      artifact,
      stale: artifact ? null : staleReference(latestExplanationsByClient(store).get(clientId)),
    };
  });
}

export function getSellerSummaries(data: DashboardData) {
  return withStore((store) => sellerEvidence(data).flatMap((seller) => {
    const artifact = store.latestArtifact<{ items: AiSellerSummary[] }>({
      functionKey: 'seller_summary',
      entityType: 'seller',
      entityId: seller.seller,
      inputHash: sellerSummaryHash(seller),
    });
    const item = artifact?.output.items.find((candidate) => candidate.seller === seller.seller);
    return artifact && item
      ? [{ ...artifact, entityType: 'seller', entityId: seller.seller, output: item } satisfies AiStoredArtifact<AiSellerSummary>]
      : [];
  }).sort((left, right) => left.entityId.localeCompare(right.entityId, 'es')));
}

export function getOperationalBrief(
  functionKey: 'commercial_daily_brief' | 'product_demand_brief',
  snapshotAt: string,
  data?: DashboardData,
) {
  if (functionKey === 'product_demand_brief') {
    const inputHash = data ? productDemandBriefHash(data) : null;
    if (!inputHash) return null;
    return withStore((store) => store.latestArtifact<AiOperationalBrief>({
      functionKey, entityType: 'product_demand', entityId: '90-days', snapshotAt, inputHash,
    }));
  }
  if (!data) return null;
  const job = commercialDailyBriefJob(data, snapshotAt);
  return withStore((store) => store.latestArtifact<AiOperationalBrief>({
    functionKey, entityType: 'commercial_daily', entityId: job.entityId, inputHash: job.inputHash,
  }));
}
