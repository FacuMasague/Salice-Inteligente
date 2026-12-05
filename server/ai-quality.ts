import type { AiFunctionKey, AiQualityStatus } from '../shared/ai.js';

export const AI_QUALITY_CHECK_VERSION = 4;

export interface AiQualityAuditResult {
  status: AiQualityStatus;
  issues: string[];
}

export interface AiQualityCandidate {
  artifactId: string;
  functionKey: AiFunctionKey;
  output: unknown;
  evidence: unknown;
  evidenceRefs: string[];
}

interface Claim {
  text: string;
  evidenceIds: string[];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function collectStrings(value: unknown, values: string[] = [], key = ''): string[] {
  if (typeof value === 'string') {
    if (key !== 'evidenceIds' && key !== 'id') values.push(value);
    return values;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectStrings(item, values, key));
    return values;
  }
  if (value && typeof value === 'object') {
    Object.entries(value as Record<string, unknown>)
      .forEach(([childKey, child]) => collectStrings(child, values, childKey));
  }
  return values;
}

function collectNumbers(value: unknown, values: number[] = [], key = ''): number[] {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (!/id$/i.test(key)) values.push(value);
    return values;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectNumbers(item, values, key));
    return values;
  }
  if (value && typeof value === 'object') {
    Object.entries(value as Record<string, unknown>)
      .forEach(([childKey, child]) => collectNumbers(child, values, childKey));
  }
  return values;
}

function collectClaims(value: unknown, claims: Claim[] = []): Claim[] {
  if (Array.isArray(value)) {
    value.forEach((item) => collectClaims(item, claims));
    return claims;
  }
  if (!value || typeof value !== 'object') return claims;
  const item = value as Record<string, unknown>;
  const text = typeof item.text === 'string'
    ? item.text
    : typeof item.answer === 'string'
      ? item.answer
      : '';
  if (text || Object.hasOwn(item, 'evidenceIds')) {
    claims.push({
      text,
      evidenceIds: Array.isArray(item.evidenceIds)
        ? item.evidenceIds.filter((id): id is string => typeof id === 'string')
        : [],
    });
  }
  Object.values(item).forEach((child) => collectClaims(child, claims));
  return claims;
}

function parseLocalizedNumbers(value: string, percentage = false) {
  const compact = value.replace(/\s/g, '').replace('−', '-');
  const lastDot = compact.lastIndexOf('.');
  const lastComma = compact.lastIndexOf(',');
  const index = Math.max(lastDot, lastComma);
  if (index < 0) return [Number(compact)];
  const separators = [...compact].filter((character) => character === '.' || character === ',');
  const fractionLength = compact.length - index - 1;
  const integer = compact.slice(0, index).replace(/[.,]/g, '');
  const decimal = compact.slice(index + 1).replace(/[.,]/g, '');
  const decimalValue = Number(`${integer}.${decimal}`);
  return !percentage && separators.length === 1 && fractionLength === 3
    ? [decimalValue, Number(compact.replace(/[.,]/g, ''))]
    : [decimalValue];
}

function numericClaims(text: string) {
  const values: Array<{ value: number; alternatives: number[]; percentage: boolean }> = [];
  const pattern = /([−-]?\d(?:[\d.,]*\d)?)\s*(mil|k|millones?|M)?\s*(%|kg|ARS|clientes?|cuentas?|facturas?|documentos?)/gi;
  for (const match of text.matchAll(pattern)) {
    const percentage = match[3] === '%';
    const parsed = parseLocalizedNumbers(match[1], percentage);
    const scale = !match[2] ? 1 : /^(mil|k)$/i.test(match[2]) ? 1_000 : 1_000_000;
    const alternatives = parsed.filter(Number.isFinite).map((item) => item * scale);
    if (alternatives.length) values.push({ value: alternatives[0], alternatives, percentage });
  }
  const scorePattern = /\b[CoP]\s*=\s*([−-]?\d(?:[\d.,]*\d)?)/g;
  for (const match of text.matchAll(scorePattern)) {
    const alternatives = parseLocalizedNumbers(match[1]).filter(Number.isFinite);
    if (alternatives.length) values.push({ value: alternatives[0], alternatives, percentage: false });
  }
  return values;
}

const SCORE_WORDS = /riesgo|oportunidad|prioridad|puntaje|score|risk|opportunit|priority/i;
const PERCENT_WORDS = /percent|porcentaje|variaci|delta|share|proporci|participaci|cumplimiento|completion/i;
// Conteos («clientes con riesgo desde 70») no son puntajes.
const COUNT_WORDS = /client|count|cantidad/i;

/** Valores de puntajes 0–100 y de porcentajes reales presentes en la evidencia. */
function scoreAndPercentValues(value: unknown, scores: number[] = [], percents: number[] = [], key = '') {
  if (Array.isArray(value)) {
    value.forEach((item) => scoreAndPercentValues(item, scores, percents, key));
  } else if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>;
    const label = `${typeof item.label === 'string' ? item.label : ''} ${typeof item.id === 'string' ? item.id : ''} ${typeof item.unit === 'string' ? item.unit : ''}`;
    if (typeof item.value === 'number') {
      const counted = COUNT_WORDS.test(typeof item.label === 'string' ? item.label : '');
      if (SCORE_WORDS.test(label) && !PERCENT_WORDS.test(label) && !counted && item.unit !== '%') scores.push(item.value);
      if (PERCENT_WORDS.test(label) || item.unit === '%') percents.push(item.value);
    }
    Object.entries(item).forEach(([childKey, child]) => {
      if (childKey === 'value' && typeof child === 'number') return;
      if (typeof child === 'number') {
        if (SCORE_WORDS.test(childKey) && !PERCENT_WORDS.test(childKey) && !COUNT_WORDS.test(childKey)) scores.push(child);
        if (PERCENT_WORDS.test(childKey)) percents.push(child);
      } else scoreAndPercentValues(child, scores, percents, childKey);
    });
  }
  return { scores, percents };
}

/**
 * Un puntaje de 0 a 100 no es una probabilidad: «riesgo 57%» presenta un
 * puntaje como porcentaje. Se bloquea cuando el número junto a la palabra del
 * puntaje coincide con un puntaje de la evidencia y con ningún porcentaje real.
 */
function scoresWrittenAsPercent(outputText: string, evidence: unknown) {
  const { scores, percents } = scoreAndPercentValues(evidence);
  if (!scores.length) return [];
  // Porcentajes reales escritos en la evidencia («63% de 40 clientes comparables»).
  for (const match of collectStrings(evidence).join(' ').matchAll(/([−-]?\d+(?:[.,]\d+)?)\s*%/g)) {
    percents.push(Number(match[1].replace('−', '-').replace(',', '.')));
  }
  const matches = [
    ...outputText.matchAll(/(riesgo|oportunidad|prioridad|puntaje)[^.;%\d]{0,45}?(\d+(?:[.,]\d+)?)\s*%/gi),
    ...outputText.matchAll(/(\d+(?:[.,]\d+)?)\s*%\s*(?:de\s+)?(riesgo|oportunidad|prioridad|puntaje)/gi),
  ];
  const issues: string[] = [];
  for (const match of matches) {
    const raw = /\d/.test(match[2] ?? '') ? match[2] : match[1];
    const number = Number(raw.replace(',', '.'));
    const isScore = scores.some((score) => Math.abs(score - number) < 0.5);
    // El texto dice «cayeron 44%» y la evidencia guarda −44: se compara sin signo.
    const isPercent = percents.some((percent) => Math.abs(Math.abs(percent) - number) < 0.011);
    if (isScore && !isPercent) issues.push(`Puntaje expresado como porcentaje: «${match[0].trim()}». Los puntajes 0–100 no son probabilidades.`);
  }
  return issues;
}

// «2.818.578» son miles, no decimales: con dos o más grupos de tres no hay duda.
const figureValues = (figure: string) => (/^\d{1,3}([.,]\d{3}){2,}$/.test(figure) ? [Number(figure.replace(/[.,]/g, ''))] : parseLocalizedNumbers(figure));
const numbersInText = (value: string) => [...value.matchAll(/\d(?:[\d.,]*\d)?/g)].flatMap((match) => figureValues(match[0]));

/**
 * Comprueba que toda cifra de un texto ya generado (montos, porcentajes, días,
 * cantidades) siga presente en la evidencia actual, salvo redondeo a enteros.
 */
export function citedFiguresSupported(output: unknown, evidence: unknown) {
  const available = [...collectNumbers(evidence), ...numbersInText(collectStrings(evidence).join(' '))].map(Math.abs);
  return collectStrings(output).every((text) => {
    const cited = [...text.matchAll(/\d(?:[\d.,]*\d)?/g)];
    return cited.every((match) => figureValues(match[0]).some((value) => available.some((candidate) => Math.abs(candidate - value) <= 1)));
  });
}

function hasComparableEvidence(evidence: unknown) {
  const serialized = JSON.stringify(evidence).toLocaleLowerCase('es');
  return /compar|anterior|variación|diferencia|objetivo|previous|comparison/.test(serialized);
}

export function auditAiOutput(input: Omit<AiQualityCandidate, 'artifactId'>): AiQualityAuditResult {
  const blocking: string[] = [];
  const warnings: string[] = [];
  const allowedRefs = new Set(input.evidenceRefs);
  const claims = collectClaims(input.output);
  const outputText = collectStrings(input.output).join(' ');
  const evidenceNumbers = collectNumbers(input.evidence);
  const evidenceTextNumbers = numericClaims(collectStrings(input.evidence).join(' '))
    .flatMap((item) => item.alternatives);

  for (const claim of claims) {
    if (claim.text && !claim.evidenceIds.length) {
      blocking.push('Afirmación verificable sin evidencia citada.');
      continue;
    }
    const invalid = claim.evidenceIds.filter((id) => !allowedRefs.has(id));
    if (invalid.length) blocking.push(`Evidencia inexistente: ${invalid.slice(0, 3).join(', ')}.`);
  }

  for (const numeric of numericClaims(outputText)) {
    const tolerance = numeric.percentage ? 0.011 : 1;
    const supported = numeric.alternatives.some((claimed) => (
      [...evidenceNumbers, ...evidenceTextNumbers]
        .some((candidate) => (
          Math.abs(candidate - claimed) <= tolerance
          || Math.abs(Math.abs(candidate) - Math.abs(claimed)) <= tolerance
        ))
    ));
    if (!supported) blocking.push(`Cifra sin respaldo numérico en la evidencia: ${numeric.value}${numeric.percentage ? '%' : ''}.`);
  }

  blocking.push(...scoresWrittenAsPercent(outputText, input.evidence));

  const evidenceRecord = record(input.evidence);
  if (input.functionKey === 'report_narrative' && Object.hasOwn(evidenceRecord, 'reportId')) {
    if (!String(evidenceRecord.period ?? '').trim()) blocking.push('El universo narrativo no declara un período verificable.');
    if (!String(evidenceRecord.universe ?? '').trim()) blocking.push('El universo narrativo no declara su alcance.');
    if (
      evidenceRecord.partial === true
      && /(?:período|mes) (?:actual|seleccionado) (?:está |es )?completo|datos definitivos al cierre|cierre definitivo del período/i.test(outputText)
    ) {
      blocking.push('La narrativa presenta como completo un período marcado como parcial.');
    }
    if (
      /comparado|comparación|frente a|versus|\bvs\.?\b|creci|aument|disminu|cayó|caída|variación/i.test(outputText)
      && !hasComparableEvidence(input.evidence)
    ) {
      blocking.push('La narrativa compara períodos sin una comparación equivalente en la evidencia.');
    }
  }

  if (!claims.length && ['report_narrative', 'executive_summary', 'seller_summary'].includes(input.functionKey)) {
    warnings.push('La salida no contiene afirmaciones estructuradas para auditar individualmente.');
  }

  return {
    status: blocking.length ? 'blocked' : warnings.length ? 'warning' : 'passed',
    issues: [...new Set([...blocking, ...warnings])],
  };
}

function directionalClaims(candidate: AiQualityCandidate) {
  return collectClaims(candidate.output).flatMap((claim) => {
    const normalized = claim.text.toLocaleLowerCase('es');
    const direction = /crec|aument|mejor|subi|superior|favorable/.test(normalized)
      ? 'positive'
      : /cay|caíd|dismin|baj|retro|inferior|negativ/.test(normalized)
        ? 'negative'
        : null;
    return direction ? claim.evidenceIds.map((evidenceId) => ({
      artifactId: candidate.artifactId,
      evidenceId,
      direction,
    })) : [];
  });
}

export function auditNarrativeContradictions(candidates: AiQualityCandidate[]) {
  const byEvidence = new Map<string, Array<{ artifactId: string; direction: string }>>();
  candidates.flatMap(directionalClaims).forEach((claim) => {
    byEvidence.set(claim.evidenceId, [...(byEvidence.get(claim.evidenceId) ?? []), claim]);
  });
  const issues = new Map<string, string[]>();
  for (const [evidenceId, claims] of byEvidence) {
    const artifacts = new Set(claims.map((claim) => claim.artifactId));
    const directions = new Set(claims.map((claim) => claim.direction));
    if (artifacts.size < 2 || directions.size < 2) continue;
    claims.forEach((claim) => issues.set(claim.artifactId, [
      ...(issues.get(claim.artifactId) ?? []),
      `Contradicción entre narrativas sobre ${evidenceId}.`,
    ]));
  }
  return issues;
}
