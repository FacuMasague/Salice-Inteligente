import { describe, expect, it } from 'vitest';
import { mergeDocumentHeader } from './document-merge';

const header = {
  empresaID: 3, comprobanteID: 198, serie: 'X', puntoDeVentaID: 8, numero: 848,
  fechaDeEmision: '2026-10-14T00:00:00', importeTotal: 84_819.38, vendedorID: 7,
  localidad: 'Balcarce', domicilio: 'Calle sintética 123', telefono: '2266-000000', email: 'cliente@example.test',
};

describe('cabecera GetList y detalle GetItem de comprobantes (H06)', () => {
  it('conserva localidad, domicilio y contacto de la cabecera cuando el detalle los trae vacíos', () => {
    const detail = { ...header, localidad: null, domicilio: null, telefono: '', email: null, detalleItems: [{ codigoDeItem: 'A', cantidadU1: 1 }] };
    const merged = mergeDocumentHeader(header, detail);
    expect(merged).toMatchObject({ localidad: 'Balcarce', domicilio: 'Calle sintética 123', telefono: '2266-000000', email: 'cliente@example.test' });
    expect(merged.detalleItems).toEqual(detail.detalleItems);
  });

  it('no pisa valores del detalle ni completa importes, vendedor u otros campos', () => {
    const detail = { ...header, localidad: 'Mar del Plata', importeTotal: null, vendedorID: null };
    const merged = mergeDocumentHeader(header, detail);
    expect(merged.localidad).toBe('Mar del Plata');
    expect(merged.importeTotal).toBeNull();
    expect(merged.vendedorID).toBeNull();
  });

  it('usa la cabecera tal cual cuando no hay detalle', () => {
    expect(mergeDocumentHeader(header, undefined)).toBe(header);
  });
});
