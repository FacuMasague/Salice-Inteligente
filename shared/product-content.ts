import type { ContentPolicyVersion, DeliveryInvoice, EstimatedKiloDataStatus, ProductContentEvidence } from './models.js';

/** Cambia cuando una regla altera qué contenidos se reconocen; invalida estimaciones previas. */
export const CONTENT_POLICY_VERSION: ContentPolicyVersion = 'net-content-3';

export function validateDeliveryContent(invoice: DeliveryInvoice): DeliveryInvoice {
  if (invoice.kiloDataStatus === 'available') return invoice;
  if (invoice.kiloDataStatus === 'estimated' && invoice.kiloCalculationVersion === CONTENT_POLICY_VERSION) return invoice;
  return {
    ...invoice,
    kilos: undefined,
    kiloDataStatus: 'unavailable',
    kiloDataReason: invoice.kiloDataReason || (invoice.kiloDataStatus === 'estimated'
      ? 'La estimación heredada no acredita el contenido de sus renglones; requiere reconstrucción desde el detalle.'
      : 'El comprobante no tiene una conversión a kilos verificable.'),
  };
}

export function estimatedKiloStatus(withConversion: number, withoutConversion: number): EstimatedKiloDataStatus {
  return withoutConversion === 0 ? 'estimated' : withConversion > 0 ? 'partial' : 'unavailable';
}

export interface ProductContentInput {
  unit1?: string;
  unit2?: string;
  unit2PerUnit1?: number | null;
  descriptions: (string | undefined)[];
  /** Código del artículo: el sufijo -BB identifica bolsas bonificadas. */
  sku?: string;
  /** Familia del maestro: POP y Bonificados no son unidades vendibles con contenido comercial. */
  family?: string;
}

/**
 * Unidad vendible de los SKU cuyo nombre contradice la relación U2/U1 (P1,
 * decisión de Facundo del 30/10/2026): se eligió caja o unidad según el precio
 * por kilo y, cuando existe, la ficha del fabricante. Billiken 800 g y Quimya
 * no tienen evidencia suficiente y siguen sin peso.
 */
const CONFIRMED_SALE_UNIT_KG: Record<string, number> = {
  CREAMYPA: 0.576, CREAMYSQ: 0.576, VAUQAV24G: 1.8,
  TRLBAN80: 0.08, TRLGUS80: 0.08, TRLOSO80: 0.08, TRLTIB80: 0.08,
  BONDB78L: 0.078, VAUQCRV70: 0.07, NUTEL140: 0.14, TWXCAR50: 0.0507,
  OPAS030: 3, RBCPC030: 0.03,
};

/** Coincidencia entre una masa y la relación U2/U1 del maestro. */
const agrees = (mass: number, ratioKg: number | null, tolerance = 0.01) => ratioKg != null && Math.abs(ratioKg - mass) / ratioKg <= tolerance;
/**
 * Margen con que la conversión a kilos de GESI confirma la masa del nombre
 * (decisión de Facundo del 03/11/2026): dentro de él vale la conversión de GESI.
 */
const GESI_CONVERSION_TOLERANCE = 0.05;

const clean = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/,/g, '.').replace(/×/g, 'x').replace(/\s+/g, ' ').trim();
// Un entero con cero inicial ("0102G") es un código de artículo, no una masa.
const massExpression = /(?<![\d.])(?!0\d)(\d+(?:\.\d+)?)\s*(kg|kgs|kgr|kilos?|grs?|gramos?|g)\b/g;
const kiloUnits = ['kg', 'kgs', 'kgr', 'kilo', 'kilos'];
const gramUnits = ['g', 'gr', 'grs', 'gramo', 'gramos'];
const volumeExpression = /\b\d+(?:\.\d+)?\s*(?:ml|cc|l|litros?)\b/;

/**
 * Reconoce una declaración simple de masa de la presentación. Una relación
 * contable U2/U1 no acredita por sí sola masa neta física. No multiplica packs,
 * convierte volumen ni conserva estimaciones heredadas sin esta evidencia.
 */
export function assessProductContent(input: ProductContentInput): { contentKg: number | null; evidence: ProductContentEvidence } {
  const source = [...new Set(input.descriptions.filter((value): value is string => Boolean(value)).map(clean))].join(' | ');
  const result = (status: ProductContentEvidence['status'], reason: string, contentKg: number | null = null, declaration: string | null = null) => ({
    contentKg,
    evidence: { version: CONTENT_POLICY_VERSION, status, source: 'presentation' as const, reason, declaration },
  });
  const confirmed = CONFIRMED_SALE_UNIT_KG[input.sku ?? ''];
  if (confirmed) return result('recognized', 'Unidad vendible definida por decisión comercial documentada (P1).', confirmed, `${confirmed} kg`);
  const masses = [...source.matchAll(massExpression)];
  const unit2 = clean(input.unit2 ?? '');
  const ratio = Number(input.unit2PerUnit1 ?? 0);
  const ratioKg = ratio > 0 && kiloUnits.includes(unit2) ? ratio : ratio > 0 && gramUnits.includes(unit2) ? ratio / 1000 : null;
  const hasVolume = volumeExpression.test(source);
  const dose = /\b(?:mg|mcg|ug|dosis|dosificacion|principio activo|comp(?:rimidos?)?|tabletas?|pipetas?|spot\s*on|fluralaner)\b/;
  const bodyRange = /(?:\bh\s*[-/]?\s*\d|\bhasta\s+\d|\bmas\s+de\s+\d|\b\d+(?:\.\d+)?\s*(?:a|-|\/)\s*\d+(?:\.\d+)?\s*kg|\+\s*\d+(?:\.\d+)?\s*kg)/;
  if (masses.length && ['pop', 'bonificados', 'promociones'].includes(clean(input.family ?? ''))) {
    return result('ambiguous', 'Artículo POP o bonificado: no es una unidad vendible con contenido comercial verificable.');
  }
  if (/\bcollar(?:es)?\b/.test(source)) {
    return result('ambiguous', 'Los collares se venden por unidad: su peso no es contenido comercial.');
  }
  const promotional = /\b(?:promo\w*|gratis|muestras?|descuento|regalos?|combos?)\b/.test(source);
  // Bolsa bonificada «15 + 3 kg»: la U1 son los kilos de base + bono (P4.2) si
  // el maestro informa esa suma.
  const bonus = source.match(/(?<![\d.])(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)\s*(?:kg|kgs|kgr|kilos?)\b/);
  const bonusKg = bonus ? Number(bonus[1]) + Number(bonus[2]) : null;
  if (!promotional && bonusKg != null && agrees(bonusKg, ratioKg)) {
    return result('recognized', 'Bolsa bonificada: base + bono coincide con la relación U2/U1 del maestro.', bonusKg, bonus![0]);
  }
  const bonusSku = /-bb$/i.test(input.sku ?? '');
  if (masses.length && (promotional || /\b(?:bonif\w*|bonos?)\b/.test(source) || /\d\s*\+\s*\d/.test(source)
    || (bonusSku && !masses.some((match) => agrees(Number(match[1]) / (match[2].startsWith('k') ? 1 : 1000), ratioKg))))) {
    return result('ambiguous', 'Promoción o bonificación sin contrato de la U1 vendible.');
  }
  if (bodyRange.test(source) || dose.test(source) || (masses.some((match) => match[2].startsWith('k')) && /\bantiparasitari\w*\b/.test(source))) {
    return result('ambiguous', 'El texto expresa aptitud corporal, dosis o principio activo; no acredita masa neta por U1.');
  }
  if (hasVolume) {
    return result(masses.length ? 'ambiguous' : 'unknown', 'El volumen no determina masa neta sin densidad y presentación verificadas.');
  }
  if (!masses.length) return result('unknown', 'No hay una declaración verificable de masa neta en la presentación.');
  if (/\b(?:agujas?|butterfly|calibre|gasas?|cateter)\b/.test(source)) {
    return result('ambiguous', 'La notación técnica puede expresar calibre o dimensión, no masa neta.');
  }
  if (/\b(?:bin|cann?ister|contenedor|recipiente|comedero|bebedero|tolva|dispensador|balde|jaula|capacidad)\b/.test(source)) {
    return result('ambiguous', 'La masa puede describir capacidad del recipiente, no contenido neto vendido.');
  }
  const multipleUnits = [...source.matchAll(/(?:\b|(?<=x))(\d+(?:\.\d+)?)\s*(?:unidades?|unid\w*|uds?|un|u|sobres?|pouches?|packs?)\b/g)].some((match) => Number(match[1]) > 1);
  // «Senior +7 x 15 kg»: un número precedido por «+» es edad, no un conteo.
  const countFirst = /(?<![\d.]|\+\s?)\d+(?:\.\d+)?\s*(?:u|un|unidades?|sobres?)?\s*x\s*\d+(?:\.\d+)?\s*(?:kg|kgs|kgr|kilos?|grs?|gramos?|g)\b/.test(source);
  // «bolsa x 2», «(x24)» y «dos bolsas»: conteos sin unidad de masa detrás.
  const bareCount = [...source.matchAll(/(?:^|[\s(])x\s*(\d+)\b(?!\s*(?:\.\d+)?\s*(?:kg|kgs|kgr|kilos?|grs?|gramos?|g)\b)/g)].some((match) => Number(match[1]) > 1);
  const wordCount = /\b(?:dos|tres|cuatro|cinco|seis|ocho|diez|doce)\s+(?:bolsas?|unidades?|packs?|sobres?|latas?)\b/.test(source);
  const pack = multipleUnits || bareCount || wordCount || /\b(?:cajas?|packs?|displays?)\b/.test(source)
    || countFirst || /\d+(?:\.\d+)?\s*(?:kg|kgs|kgr|kilos?|grs?|gramos?|g)\s*x\s*\d/.test(source);
  // «Unidad» es el valor que la normalización pone cuando el maestro no informa U1 (P4.5).
  if (input.unit1 === 'Unidad') return result('ambiguous', 'El maestro no informa la unidad primaria.');
  const values = masses.map((match) => Number(match[1]) / (match[2].startsWith('k') ? 1 : 1000));
  const distinct = [...new Set(values)];
  const unit1 = clean(input.unit1 ?? '');
  if (unit1 && !['un', 'u', 'unidad', 'unidades'].includes(unit1)) {
    // Una U1 que no es «unidad» (p. ej. bolsa) sólo se acepta si la conversión
    // de GESI confirma la única masa del nombre.
    if (!pack && distinct.length === 1 && agrees(distinct[0], ratioKg, GESI_CONVERSION_TOLERANCE)) {
      return result('recognized', 'La conversión a kilos de GESI coincide con la masa del nombre para la unidad primaria informada.', ratioKg, masses[0][0]);
    }
    return result('ambiguous', 'La presentación no establece masa por la unidad primaria informada.');
  }
  if (distinct.length !== 1 || !Number.isFinite(distinct[0]) || distinct[0] <= 0) {
    return result('ambiguous', 'Las declaraciones de masa no identifican un único contenido por U1.');
  }
  if (pack) {
    // Un pack se vende como caja completa (P4.1): vale si el nombre declara N y
    // la conversión a kilos de GESI confirma N × masa; el contenido es el de GESI.
    const declared = [...source.matchAll(/(?<![\d.])(\d{1,3})(?![\d.]|\s*(?:kg|kgs|kgr|kilos?|grs?|gramos?|g)\b)/g)].map((match) => Number(match[1]));
    // Sin conteo declarado se admite 1; si el nombre declara N, el total debe ser ese N.
    const count = (declared.length ? declared : [1]).find((value) => value >= 1 && agrees(value * distinct[0], ratioKg, GESI_CONVERSION_TOLERANCE));
    if (count == null) return result('ambiguous', 'Masa y múltiples unidades sin relación inequívoca con la U1 vendible.');
    return result('recognized', 'Pack vendido como caja: la conversión a kilos de GESI coincide con N × masa del nombre.', ratioKg, `${count} x ${masses[0][0]}`);
  }
  // La relación U2/U1 no reemplaza a la presentación, pero si la contradice no
  // se sabe cuál describe la unidad vendible (p. ej. bolsa de 80 g y caja de 15).
  if (ratioKg != null && Math.abs(ratioKg - distinct[0]) / distinct[0] > 0.05) {
    return result('contradictory', `La presentación declara ${masses[0][0]} y la relación U2/U1 informa ${ratio} ${unit2} por U1; no se elige entre ambas sin confirmar la unidad vendible.`, null, masses[0][0]);
  }
  return result('recognized', 'Masa explícita simple de la presentación; no equivale a una certificación física.', distinct[0], masses[0][0]);
}
