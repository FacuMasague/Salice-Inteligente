import type { GesiRow } from './types.js';

/**
 * Campos de la cabecera GetList que GetItem devuelve vacíos. En octubre 2026,
 * 1.376 de 1.385 facturas perdían la localidad al reemplazar la cabecera por
 * el detalle; importes, vendedor, fechas y renglones coincidían.
 */
export const HEADER_CONTACT_FIELDS = ['localidad', 'domicilio', 'domicilioEntrega', 'telefono', 'email'] as const;

const empty = (value: unknown) => value == null || (typeof value === 'string' && !value.trim());

/**
 * Usa el detalle del comprobante y completa sólo domicilio, localidad y
 * contacto con la cabecera cuando el detalle no los informa. Un valor del
 * detalle nunca se pisa y no se tocan importes, vendedor ni renglones.
 */
export function mergeDocumentHeader(header: GesiRow, detail: GesiRow | undefined): GesiRow {
  if (!detail) return header;
  const merged: GesiRow = { ...detail };
  for (const field of HEADER_CONTACT_FIELDS) {
    if (empty(merged[field]) && !empty(header[field])) merged[field] = header[field];
  }
  return merged;
}
