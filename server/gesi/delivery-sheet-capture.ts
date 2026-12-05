import { GesiHttpError, type GesiClient } from './client.js';
import type { GesiRow } from './types.js';

/** Prefijo del aviso de captura cuando GetComprobantesNoAsignados fue rechazado. */
export const UNASSIGNED_ENDPOINT_REJECTED = 'Comprobantes sin foja: el endpoint específico fue rechazado';

const date = (value: unknown) => String(value ?? '').slice(0, 10);

export function deliverySheetId(row: GesiRow) {
  return Number(row.fojaID);
}

export function deliverySheetStartsAt(row: GesiRow) {
  return date(row.desde ?? row.fecha);
}

export function deliverySheetEndsAt(row: GesiRow) {
  return date(row.hasta ?? row.desde ?? row.fecha);
}

export function deliverySheetIsClosed(row: GesiRow) {
  const status = String(row.estado ?? '').trim().toUpperCase();
  return status === '2' || status === 'C' || Boolean(date(row.fechaCerrada));
}

export function deliverySheetOverlapsCoverage(row: GesiRow, coverageFrom: string) {
  const end = deliverySheetEndsAt(row);
  return Boolean(end && end >= coverageFrom.slice(0, 10));
}

/**
 * GESI pagina cabeceras sin una clave compuesta adicional. Por eso cualquier
 * ID inválido, repetido o ajeno debe bloquearse antes de mezclar el histórico:
 * deduplicarlo primero ocultaría una captura incompleta o fuera de alcance.
 */
export function assertDeliverySheetHeaders(
  rows: GesiRow[],
  label: string,
  expectedCompanyId = 3,
) {
  const seen = new Set<number>();
  for (const row of rows) {
    const id = deliverySheetId(row);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(`${label}: GESI devolvió una foja sin fojaID entero positivo.`);
    }
    if (Number(row.empresaID) !== expectedCompanyId) {
      throw new Error(`${label}: la foja ${id} pertenece a empresa ${Number(row.empresaID) || 'no informada'}; se esperaba ${expectedCompanyId}.`);
    }
    if (seen.has(id)) throw new Error(`${label}: GESI devolvió fojaID ${id} más de una vez.`);
    seen.add(id);
  }
}

export function assertDeliverySheetDetail(row: GesiRow) {
  const id = deliverySheetId(row);
  if (!Array.isArray(row.listaDeComprobantesAsignados)) {
    throw new Error(`La foja ${Number.isInteger(id) && id > 0 ? id : 'sin ID'} no incluye una lista de comprobantes válida.`);
  }
}

/**
 * GetItem representa algunas fojas sin comprobantes con `null`, aun cuando la
 * propiedad está presente. El capturador confirma esa señal con tres lecturas
 * antes de llamar a esta función. Sólo se normaliza un estado logístico conocido
 * y sin contradecir un detalle aprobado anterior. Una propiedad ausente o un
 * valor malformado siguen siendo respuestas incompletas y bloquean el paquete.
 */
export function normalizeNullDeliverySheetAssignments(row: GesiRow, previous?: GesiRow) {
  if (row.listaDeComprobantesAsignados !== null) return row;
  const id = deliverySheetId(row);
  const status = String(row.estado ?? '').trim().toUpperCase();
  if (!deliverySheetIsClosed(row) && status !== '1' && status !== 'A') {
    throw new Error(`La foja ${Number.isInteger(id) && id > 0 ? id : 'sin ID'} devolvió null con un estado logístico no verificable.`);
  }
  const previousAssignments = previous?.listaDeComprobantesAsignados;
  if (Array.isArray(previousAssignments) && previousAssignments.length > 0) {
    throw new Error(`La foja ${id} devolvió null pero el detalle aprobado anterior contenía ${previousAssignments.length} comprobante(s).`);
  }
  return { ...row, listaDeComprobantesAsignados: [] };
}

/**
 * Una captura aprobada también funciona como control de continuidad. Las
 * fojas que estaban dentro de la ventana que acabamos de volver a consultar
 * no pueden desaparecer silenciosamente de GetList: una respuesta paginada
 * parcial produciría un paquete formalmente válido, pero incompleto.
 */
export function assertDeliverySheetContinuity(
  previousRows: GesiRow[],
  fetchedRows: GesiRow[],
  coverageFrom: string,
  fetchFrom: string,
) {
  const missingRows = deliverySheetContinuityGaps(previousRows, fetchedRows, coverageFrom, fetchFrom);
  if (missingRows.length) {
    const missingIds = missingRows.map(deliverySheetId);
    const sample = missingIds.slice(0, 10).join(', ');
    throw new Error(`GESI omitió ${missingIds.length} foja(s) que estaban en la captura aprobada y debían volver a consultarse: ${sample}${missingIds.length > 10 ? ', …' : ''}.`);
  }
}

export function deliverySheetContinuityGaps(
  previousRows: GesiRow[],
  fetchedRows: GesiRow[],
  coverageFrom: string,
  fetchFrom: string,
) {
  const fetchDate = fetchFrom.slice(0, 10);
  const expectedRows = previousRows
    .filter((row) => deliverySheetOverlapsCoverage(row, coverageFrom))
    .filter((row) => deliverySheetStartsAt(row) >= fetchDate);
  const fetchedIds = new Set(fetchedRows.map(deliverySheetId));
  return expectedRows.filter((row) => !fetchedIds.has(deliverySheetId(row)));
}

/**
 * El solapamiento de cabeceras puede traer una foja que empezó antes del año
 * móvil y terminó dentro de él. Primero se valida el detalle completo contra
 * facturas fuente de la ventana ampliada; recién después se excluyen de la
 * captura publicada las asignaciones anteriores a la cobertura declarada.
 */
export function scopeDeliverySheetAssignments(
  rows: GesiRow[],
  invoiceHeaders: GesiRow[],
  coverageFrom: string,
  documentIdentity: (row: GesiRow) => string,
  expectedCompanyId = 3,
  expectedBranchId = 3,
  excludedInvoiceIdentities = new Set<string>(),
) {
  const coverageDate = coverageFrom.slice(0, 10);
  const invoiceByIdentity = new Map(invoiceHeaders.map((row) => [documentIdentity(row), row]));
  return rows.map((sheet) => {
    assertDeliverySheetDetail(sheet);
    const scopedAssignments = (sheet.listaDeComprobantesAsignados as GesiRow[]).filter((assigned) => {
      const sourceInvoice = invoiceByIdentity.get(documentIdentity(assigned));
      if (
        Number(assigned.empresaID) !== expectedCompanyId
        || !sourceInvoice
        || Number(sourceInvoice.empresaID) !== expectedCompanyId
      ) {
        throw new Error(`La foja ${deliverySheetId(sheet)} contiene un comprobante que no pertenece al universo empresa ${expectedCompanyId} / sucursal ${expectedBranchId} capturado.`);
      }
      // Las fojas pueden conservar facturas anuladas u operaciones de otra
      // sucursal que GetList no incorpora al universo 3/3. El capturador sólo
      // agrega una identidad a este conjunto después de recuperarla por GetItem
      // y verificar su alcance/estado; nunca se excluye por una mera ausencia.
      if (excludedInvoiceIdentities.has(documentIdentity(assigned))) return false;
      if (Number(sourceInvoice.sucursalID) !== expectedBranchId) {
        throw new Error(`La foja ${deliverySheetId(sheet)} contiene un comprobante que no pertenece al universo empresa ${expectedCompanyId} / sucursal ${expectedBranchId} capturado.`);
      }
      const emittedAt = date(sourceInvoice.fechaDeEmision ?? assigned.fechaDeEmision);
      if (!emittedAt) {
        throw new Error(`La foja ${deliverySheetId(sheet)} contiene un comprobante sin fecha de emisión verificable.`);
      }
      return emittedAt >= coverageDate;
    });
    return { ...sheet, listaDeComprobantesAsignados: scopedAssignments };
  });
}

/** Missing from a complete listing does not establish deletion or closure. */
export async function recoverMissingDeliverySheet(
  client: Pick<GesiClient, 'request' | 'login'>,
  previous: GesiRow,
  checkedAt: string,
  lastApprovedAt: string,
): Promise<GesiRow> {
  assertDeliverySheetHeaders([previous], 'Histórico aprobado');
  assertDeliverySheetDetail(previous);
  const id = deliverySheetId(previous);
  const path = `/api/Ventas/Repartos/GetItem?empresaID=3&fojaID=${id}`;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const payload = await client.request<GesiRow>(path);
      const detail = (payload.fojaReparto ?? payload.fojaDeReparto) as GesiRow | undefined;
      if (!detail || deliverySheetId(detail) !== id) throw new Error(`Detalle ausente o identidad incorrecta para foja ${id}`);
      assertDeliverySheetHeaders([detail], 'Foja recuperada');
      assertDeliverySheetDetail(detail);
      const recovered = { ...previous, ...detail };
      delete recovered.saliceSourceUnavailable;
      return recovered;
    } catch (error) {
      // Observed GESI response for an unavailable Repartos item. Generic HTTP
      // errors, timeouts and malformed successes must still fail the capture.
      if (!(error instanceof GesiHttpError) || error.status !== 400 || error.apiCode !== 4041) throw error;
      if (attempt < 3) await client.login();
    }
  }
  const old = previous.saliceSourceUnavailable as { lastVerifiedAt?: string } | undefined;
  const lastVerifiedAt = old?.lastVerifiedAt ?? lastApprovedAt;
  if (![checkedAt, lastVerifiedAt].every((value) => Number.isFinite(Date.parse(value)))) {
    throw new Error(`Foja ${id}: falta fecha de procedencia aprobada`);
  }
  return { ...previous, saliceSourceUnavailable: {
    checkedAt, lastVerifiedAt, confirmations: 3, httpStatus: 400, apiCode: 4041,
  } };
}
