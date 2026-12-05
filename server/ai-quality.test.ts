import { describe, expect, it } from 'vitest';
import { auditAiOutput, auditNarrativeContradictions, citedFiguresSupported } from './ai-quality';

const evidence = {
  reportId: 'general',
  period: '2026-07-01 — 2026-07-24',
  universe: 'Empresa 3, sucursal 3',
  partial: true,
  metrics: [{ id: 'general:metric:completion', value: 62.806, unit: '%' }],
};

describe('control global de calidad de narrativas', () => {
  it('aprueba una afirmación citada y respaldada numéricamente', () => {
    const result = auditAiOutput({
      functionKey: 'report_narrative',
      output: {
        findings: [{ text: 'El cumplimiento es 62,81%.', evidenceIds: ['general:metric:completion'] }],
      },
      evidence,
      evidenceRefs: ['general:metric:completion'],
    });
    expect(result.status).toBe('passed');
  });

  it('interpreta separadores argentinos y abreviaturas de magnitud', () => {
    const result = auditAiOutput({
      functionKey: 'report_narrative',
      output: {
        findings: [
          { text: 'El resultado fue 156.513,32 kg.', evidenceIds: ['general:metric:actual'] },
          { text: 'El objetivo fue 249,2 mil kg.', evidenceIds: ['general:metric:target'] },
        ],
      },
      evidence: {
        ...evidence,
        metrics: [
          { id: 'general:metric:actual', value: 156_513.32, unit: 'kg' },
          { id: 'general:metric:target', value: 249_200, unit: 'kg' },
        ],
      },
      evidenceRefs: ['general:metric:actual', 'general:metric:target'],
    });
    expect(result.status).toBe('passed');
  });

  it('bloquea afirmaciones sin cita, cifras inventadas y períodos parciales declarados completos', () => {
    const result = auditAiOutput({
      functionKey: 'report_narrative',
      output: {
        findings: [{ text: 'El mes completo alcanzó 91,00%.', evidenceIds: [] }],
      },
      evidence,
      evidenceRefs: ['general:metric:completion'],
    });
    expect(result.status).toBe('blocked');
    expect(result.issues.join(' ')).toMatch(/sin evidencia|sin respaldo|parcial/i);
  });

  it('detecta direcciones contradictorias entre narrativas que citan el mismo dato', () => {
    const contradictions = auditNarrativeContradictions([
      {
        artifactId: 'a',
        functionKey: 'report_narrative',
        output: { findings: [{ text: 'La venta aumentó.', evidenceIds: ['metric:sales'] }] },
        evidence: {},
        evidenceRefs: ['metric:sales'],
      },
      {
        artifactId: 'b',
        functionKey: 'executive_summary',
        output: { keyIssues: [{ text: 'La venta cayó.', evidenceIds: ['metric:sales'] }] },
        evidence: {},
        evidenceRefs: ['metric:sales'],
      },
    ]);
    expect(contradictions.get('a')).toHaveLength(1);
    expect(contradictions.get('b')).toHaveLength(1);
  });
});

describe('puntajes 0–100 presentados como porcentaje (H05)', () => {
  const clientEvidence = {
    weekStart: '2026-10-19', weekEnd: '2026-10-25',
    clients: [{
      clientId: 30310,
      metrics: [
        { id: 'client:30310:metric:collection-risk', label: 'Riesgo de cobranza', value: 57 },
        { id: 'client:30310:metric:review-priority', label: 'Prioridad de revisión', value: 42 },
        { id: 'client:30310:metric:delta', label: 'Variación de ventas', value: -12.5 },
        { id: 'client:30310:metric:debt', label: 'Saldo vencido', value: 120_000 },
      ],
    }],
  };
  const audit = (explanation: string) => auditAiOutput({
    functionKey: 'commercial_inbox_explanation',
    output: { items: [{ clientId: 30310, primaryReason: 'Motivo', secondaryReasons: [], explanation, evidenceIds: ['client:30310:metric:collection-risk'], commercialOpportunity: '', caution: '' }] },
    evidence: clientEvidence,
    evidenceRefs: clientEvidence.clients[0].metrics.map((item) => item.id),
  });

  it('bloquea «riesgo 57%» y «42% de prioridad» cuando el número es un puntaje', () => {
    const first = audit('El riesgo de cobranza llega a 57% y conviene revisarlo.');
    expect(first.status).toBe('blocked');
    expect(first.issues.join(' ')).toContain('Puntaje expresado como porcentaje');
    expect(audit('Tiene 42% de prioridad de revisión.').status).toBe('blocked');
  });

  it('acepta el puntaje como puntos y los porcentajes reales de la evidencia', () => {
    expect(audit('El riesgo de cobranza es 57/100 y la prioridad de revisión 42 puntos.').status).toBe('passed');
    expect(audit('Riesgo de cobranza 57/100; las ventas variaron -12,50% frente al período anterior.').status).toBe('passed');
  });

  it('acepta un porcentaje real de la evidencia aunque coincida con un puntaje', () => {
    const result = auditAiOutput({
      functionKey: 'commercial_inbox_explanation',
      output: { items: [{ clientId: 30310, primaryReason: 'Motivo', secondaryReasons: [], explanation: 'Lectura.', evidenceIds: ['client:30310:opportunity:1'], commercialOpportunity: 'Oportunidad comercial sustentada en que 57,00% de 40 clientes comparables lo compró.', caution: '' }] },
      evidence: { clients: [{ ...clientEvidence.clients[0], opportunities: [{ id: 'client:30310:opportunity:1', reason: '57% de 40 clientes comparables lo compró en los 90 días observables.' }] }] },
      evidenceRefs: ['client:30310:opportunity:1'],
    });
    expect(result.issues.join(' ')).not.toContain('Puntaje expresado como porcentaje');
  });

  it('acepta una variación real negativa junto a una palabra de puntaje', () => {
    const evidence = { clients: [{ metrics: [
      { id: 'a', label: 'Riesgo de cobranza', value: 44 },
      { id: 'b', label: 'Variación de ventas', value: -44 },
    ] }] };
    const result = auditAiOutput({
      functionKey: 'commercial_inbox_explanation',
      output: { items: [{ clientId: 1, primaryReason: 'Motivo', secondaryReasons: [], explanation: 'El riesgo de cobranza es alto y las ventas cayeron 44%.', evidenceIds: ['a'], commercialOpportunity: '', caution: '' }] },
      evidence,
      evidenceRefs: ['a', 'b'],
    });
    expect(result.issues.join(' ')).not.toContain('Puntaje expresado como porcentaje');
  });

  it('no confunde conteos de clientes con puntajes en el brief diario', () => {
    const result = auditAiOutput({
      functionKey: 'commercial_daily_brief',
      output: { findings: [{ text: '18 clientes tienen riesgo de cobranza desde 70, el 50,00% de la bandeja.', evidenceIds: ['commercial-daily:high-collection'] }] },
      evidence: { metrics: [{ id: 'commercial-daily:high-collection', label: 'Clientes con riesgo de cobranza desde 70', value: 18, percentOfClients: 50 }] },
      evidenceRefs: ['commercial-daily:high-collection'],
    });
    expect(result.status).toBe('passed');
  });
});

describe('cifras citadas en una explicación ya generada (P2)', () => {
  const evidence = { metrics: [{ id: 'sales', label: 'Ventas 90 días', value: 2_818_578.4 }, { id: 'debt', label: 'Saldo vencido', value: 1_013_076.43 }, { id: 'delta', label: 'Variación', value: -12 }] };

  it('acepta montos con separadores de miles, redondeo y porcentajes vigentes', () => {
    expect(citedFiguresSupported({ explanation: 'Compró $2.818.578, debe $1.013.076 y las ventas cayeron 12,00%.' }, evidence)).toBe(true);
  });

  it('rechaza un monto o una antigüedad que ya no figuran en la evidencia', () => {
    expect(citedFiguresSupported({ explanation: 'Debe $1.463.076.' }, evidence)).toBe(false);
    expect(citedFiguresSupported({ explanation: 'Hace 138 días.' }, evidence)).toBe(false);
  });
});
