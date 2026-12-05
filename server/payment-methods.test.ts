import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeCapture, suggestedDeliveryDate } from './gesi/normalize';
import type { GesiRawCapture } from './gesi/types';
import { buildPendingBalancesDatabase } from './pending-balances-build';

const directories: string[] = [];

function capture(): GesiRawCapture {
  const document = {
    empresaID: 3, sucursalID: 3, clienteID: 101, comprobanteID: 9, serie: 'B', puntoDeVentaID: 1, numero: 123,
    subtipo: 'F', fechaDeEmision: '2026-07-01', fechaDePrimerVencimiento: '2026-07-15',
    importeTotal: 25_000, saldoPendiente: 12_500, formaDePagoID: 2, vendedorID: 7, anulado: false,
  };
  return {
    captureMeta: {
      capturedAt: '2026-07-20T13:05:00.000Z', empresaID: 3, sucursalID: 3, almacenPrincipalID: 2,
      historyFrom: '2025-07-20', salesHistoryFrom: '2025-07-20', sptFetchFrom: '2025-01-01',
      salesDetailFrom: '2026-04-20', sptSalesDetailFrom: '2025-01-01', historyUntil: '2026-07-20', optionalEndpointWarnings: [],
    },
    clients: [{
      clienteID: 101, estadoID: 1, razonSocial: 'Cliente de prueba', nombreDeFantasia: 'Prueba',
      lstDefinicionClienteSucursal: [{ empresaID: 3, sucursalID: 3, vendedorID: 7, formaDePagoID: 1 }],
    }],
    products: [], prices: [], stocks: [], balances: [], invoices: [document, {
      ...document, comprobanteID: 8, numero: 122, fechaDeEmision: '2026-02-20', fechaDePrimerVencimiento: '2026-03-22',
      importeTotal: 10_000, saldoPendiente: 0, formaDePagoID: 1,
    }], creditNotes: [],
    sptInvoices: [], sptCreditNotes: [], collections: [], pendingDocuments: [document],
    masters: {
      channels: [], paymentMethods: [{ formaDePagoID: 1, descripcion: 'CTA CTE 30 DIAS' }, { formaDePagoID: 2, descripcion: 'CARTERA' }],
      sellers: [{ vendedorID: 7, fantasia: 'Ana Ottaviano' }], rubros: [], subRubros: [], productBrands: [],
      productLines: [], productFamilies: [], productGroups: [], clientTypes: [], zones: [],
    },
  };
}

afterEach(() => {
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe('forma de pago documental', () => {
  it('normaliza la forma de pago de la factura sin reemplazarla por la condición actual del cliente', () => {
    const client = normalizeCapture(capture()).clients[0];
    expect(client.paymentMethod).toBe('CTA CTE 30 DIAS');
    expect(client.invoices[0]?.paymentMethod).toBe('CARTERA');
  });

  it('compara los últimos 90 días con los 90 inmediatamente anteriores', () => {
    const client = normalizeCapture(capture()).clients[0];
    expect(client.sales90d).toBe(25_000);
    expect(client.salesDelta).toBe(150);
    // Misma cantidad de fechas que sales90d (22/04–20/07 = 90): 21/01–21/04.
    expect(client.previousSalesEqualWindow).toBe(10_000);
  });

  it('separa existencia física, pedidos comprometidos y disponibilidad del almacén 2', () => {
    const raw = capture();
    raw.captureMeta.inventoryIncludesZeroStock = true;
    raw.captureMeta.almacenPrincipal = 'Mar del Plata [WPM]';
    raw.products = [{ productoID: 'SKU-1', estado: 'A', descripcion: 'Producto', unidad1: 'UN' }];
    raw.stocks = [{
      productoID: 'SKU-1', empresaID: 3, sucursalID: 3, almacenID: 2, almacen: 'Mar del Plata [WPM]',
      unidad1: 531, unidad2: 796.5, unidad1Disponible: 488, unidad2Disponible: 732,
      unidad1NPEPendientes: 43, unidad2NPEPendientes: 64.5,
    }];
    raw.invoices[0].detalleItems = [{ tipoDeItem: 'P', codigoDeItem: 'SKU-1', cantidadU1: 15, importeTotalNeto: 25_000 }];

    const product = normalizeCapture(raw).products[0];
    expect(product).toMatchObject({ stock: 488, warehouseStock: 531, monthlyUnits: 5, stockCoverageMonths: 97.6 });
    expect(product.inventory).toMatchObject({
      warehouseId: 2,
      rawPhysicalUnit1: 531,
      rawPendingUnit1: 43,
      rawAvailableUnit1: 488,
      stockBasis: 'warehouse_physical',
      status: 'positive',
    });
  });

  it('persiste la forma de pago de cada comprobante en la base de saldos pendientes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'salice-payment-method-'));
    directories.push(directory);
    const path = join(directory, 'pending.sqlite');
    buildPendingBalancesDatabase(capture(), path);
    const database = new DatabaseSync(path, { readOnly: true });
    const document = database.prepare('SELECT payment_method, seller FROM documents').get() as { payment_method: string; seller: string };
    const client = database.prepare('SELECT payment_method FROM clients').get() as { payment_method: string };
    database.close();
    expect(document.payment_method).toBe('CARTERA');
    expect(document.seller).toBe('Ana Ottaviano');
    expect(client.payment_method).toBe('CTA CTE 30 DIAS');
  });

  it('no normaliza como cartera los residuales menores a $1.000', () => {
    const raw = capture();
    raw.pendingDocuments[0].saldoPendiente = 999.99;
    const client = normalizeCapture(raw).clients[0];
    expect(client.invoices.filter((invoice) => invoice.outstanding > 0)).toHaveLength(0);
    expect(client.overdueOutstanding).toBe(0);
  });

  it('excluye del universo a las entidades que no son clientes comerciales', () => {
    const raw = capture();
    raw.clients[0].razonSocial = 'GBA M6 S.A.';
    expect(normalizeCapture(raw).clients).toHaveLength(0);
  });

  it('excluye Via Salice y movimientos de empresas o sucursales ajenas de todos los derivados', () => {
    const raw = capture();
    const viaDocument = {
      ...raw.invoices[0],
      clienteID: 30033,
      numero: 900,
      razonSocial: 'Via Salice MDP S.A.',
      detalleItems: [{ tipoDeItem: 'P', codigoDeItem: 'SKU-1', cantidadU1: 4, importeTotalNeto: 25_000 }],
    };
    const foreignDocument = {
      ...raw.invoices[0],
      empresaID: 7,
      clienteID: 707,
      numero: 901,
      razonSocial: 'Cliente empresa ajena',
      detalleItems: [{ tipoDeItem: 'P', codigoDeItem: 'SKU-1', cantidadU1: 6, importeTotalNeto: 30_000 }],
    };
    const foreignBranchDocument = {
      ...raw.invoices[0],
      sucursalID: 6,
      clienteID: 606,
      numero: 902,
      razonSocial: 'Cliente sucursal ajena',
      detalleItems: [{ tipoDeItem: 'P', codigoDeItem: 'SKU-1', cantidadU1: 8, importeTotalNeto: 40_000 }],
    };
    raw.products = [{ productoID: 'SKU-1', estado: 'A', descripcion: 'Producto 1 kg', unidad1: 'UN' }];
    raw.clients.push(
      {
        clienteID: 30033,
        estadoID: 1,
        razonSocial: 'Via Salice MDP S.A.',
        lstDefinicionClienteSucursal: [{ empresaID: 3, sucursalID: 3 }],
      },
      {
        clienteID: 707,
        estadoID: 1,
        razonSocial: 'Cliente empresa ajena',
        lstDefinicionClienteSucursal: [{ empresaID: 7, sucursalID: 3 }],
      },
      {
        clienteID: 606,
        estadoID: 1,
        razonSocial: 'Cliente sucursal ajena',
        lstDefinicionClienteSucursal: [{ empresaID: 3, sucursalID: 6 }],
      },
    );
    raw.invoices.push(viaDocument, foreignDocument, foreignBranchDocument);
    raw.pendingDocuments.push(viaDocument, foreignDocument, foreignBranchDocument);
    raw.deliverySheets = [{
      empresaID: 7,
      fojaID: 707,
      listaDeComprobantesAsignados: [foreignDocument],
    }];
    raw.unassignedDeliveryDocuments = [viaDocument, foreignDocument, foreignBranchDocument];

    const normalized = normalizeCapture(raw);
    expect(normalized.clients.map((client) => client.id)).not.toEqual(expect.arrayContaining([30033, 707, 606]));
    expect(normalized.products[0]).toMatchObject({ units90d: 0, sales90d: 0, clients90d: 0 });
    expect(normalized.logistics.invoices.map((invoice) => invoice.clientId))
      .not.toEqual(expect.arrayContaining([30033, 707, 606]));
    expect(normalized.logistics.sheets).toHaveLength(0);
  });

  it('no incorpora Via Salice ni empresas o sucursales ajenas a la base de saldos', () => {
    const raw = capture();
    raw.clients[0] = {
      clienteID: 30033,
      estadoID: 1,
      razonSocial: 'Via Salice MDP S.A.',
      lstDefinicionClienteSucursal: [{ empresaID: 3, sucursalID: 3, vendedorID: 7 }],
    };
    raw.invoices[0].clienteID = 30033;
    raw.pendingDocuments[0].clienteID = 30033;
    const foreignDocument = {
      ...raw.pendingDocuments[0],
      empresaID: 7,
      clienteID: 707,
      numero: 901,
      razonSocial: 'Cliente empresa ajena',
    };
    raw.clients.push({
      clienteID: 707,
      estadoID: 1,
      razonSocial: 'Cliente empresa ajena',
      lstDefinicionClienteSucursal: [{ empresaID: 7, sucursalID: 3, vendedorID: 7 }],
    });
    const foreignBranchDocument = {
      ...raw.pendingDocuments[0],
      sucursalID: 6,
      clienteID: 606,
      numero: 902,
      razonSocial: 'Cliente sucursal ajena',
    };
    raw.clients.push({
      clienteID: 606,
      estadoID: 1,
      razonSocial: 'Cliente sucursal ajena',
      lstDefinicionClienteSucursal: [{ empresaID: 3, sucursalID: 6, vendedorID: 7 }],
    });
    raw.pendingDocuments.push(foreignDocument, foreignBranchDocument);

    const directory = mkdtempSync(join(tmpdir(), 'salice-company-scope-'));
    directories.push(directory);
    const path = join(directory, 'pending.sqlite');
    buildPendingBalancesDatabase(raw, path);
    const database = new DatabaseSync(path, { readOnly: true });
    expect(database.prepare('SELECT COUNT(*) total FROM clients').get()).toMatchObject({ total: 0 });
    expect(database.prepare('SELECT COUNT(*) total FROM documents').get()).toMatchObject({ total: 0 });
    database.close();
  });

  it('filtra por el vendedor de la factura y no por el responsable actual del cliente', () => {
    const raw = capture();
    raw.masters.sellers.push({ vendedorID: 8, fantasia: 'Administración' });
    raw.pendingDocuments[0].vendedorID = 8;
    const client = normalizeCapture(raw).clients[0];
    expect(client.seller).toBe('Ana Ottaviano');
    expect(client.invoices.filter((invoice) => invoice.outstanding > 0)).toHaveLength(0);
    expect(client.overdueOutstanding).toBe(0);
  });

  it('distingue facturas sin foja, en foja abierta y en foja cerrada sin llamarlas entregadas', () => {
    const raw = capture();
    raw.captureMeta.logisticsFrom = '2026-06-01';
    const base = raw.invoices[0];
    const openInvoice = { ...base, numero: 124, fechaDeEmision: '2026-07-02' };
    const unassignedInvoice = { ...base, numero: 125, fechaDeEmision: '2026-07-03' };
    raw.invoices.push(openInvoice, unassignedInvoice);
    raw.deliverySheets = [{
      empresaID: 3, fojaID: 700, estado: 2, repartidorID: 4, descripcionRepartidor: 'Repartidor prueba',
      desde: '2026-07-02', hasta: '2026-07-02', fechaCerrada: '2026-07-02',
      listaDeComprobantesAsignados: [base],
    }, {
      empresaID: 3, fojaID: 701, estado: 1, repartidorID: 4, descripcionRepartidor: 'Repartidor prueba',
      desde: '2026-07-03', hasta: '2026-07-03', fechaCerrada: null,
      listaDeComprobantesAsignados: [openInvoice],
    }];
    raw.unassignedDeliveryDocuments = [unassignedInvoice];

    const logistics = normalizeCapture(raw).logistics;
    expect(logistics.invoices.find((invoice) => invoice.number.includes('00000123'))).toMatchObject({
      assignmentStatus: 'closed_sheet', sheet: { id: 700, status: 'closed' },
    });
    expect(logistics.invoices.find((invoice) => invoice.number.includes('00000124'))).toMatchObject({
      assignmentStatus: 'open_sheet', sheet: { id: 701, status: 'open' },
    });
    expect(logistics.invoices.find((invoice) => invoice.number.includes('00000125'))).toMatchObject({
      assignmentStatus: 'unassigned', sheet: null,
    });
    expect(logistics.coverageFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(logistics.sheets.flatMap((sheet) => sheet.invoiceIds)).toHaveLength(2);
    expect(logistics.sheets.find((sheet) => sheet.id === 700)).toMatchObject({
      zone: '',
      subzone: '',
      comment: '',
      dispatchComment: '',
      dispatchedAt: null,
    });
  });

  it('separa historia no disponible de asignaciones actuales y conserva incertidumbre', () => {
    const raw = capture();
    raw.captureMeta.logisticsFrom = '2026-06-01';
    const sheet = { empresaID: 3, fojaID: 15051, estado: 1, desde: '2026-07-01', hasta: '2026-07-03', listaDeComprobantesAsignados: [raw.invoices[0]] };
    raw.deliverySheets = [{ ...sheet, saliceSourceUnavailable: { checkedAt: '2026-09-03', lastVerifiedAt: '2026-09-02', confirmations: 3, httpStatus: 400, apiCode: 4041 } }];
    raw.unassignedDeliveryDocuments = [];
    let logistics = normalizeCapture(raw).logistics;
    expect(logistics.sheets[0].invoiceIds).toHaveLength(1);
    expect(logistics.sheets[0]).toMatchObject({ status: 'open', sourceUnavailable: { lastVerifiedAt: '2026-09-02' } });
    expect(logistics.invoices[0]).toMatchObject({ assignmentStatus: 'unknown', sheet: null });
    raw.unassignedDeliveryDocuments = [raw.invoices[0]];
    expect(normalizeCapture(raw).logistics.invoices[0].assignmentStatus).toBe('unassigned');
    // H10: una lista derivada por diferencia (endpoint rechazado) no confirma ausencia de foja.
    raw.captureMeta.optionalEndpointWarnings = ['Comprobantes sin foja: el endpoint específico fue rechazado; se derivaron 1 factura(s).'];
    expect(normalizeCapture(raw).logistics.invoices[0].assignmentStatus).toBe('unknown');
    raw.captureMeta.optionalEndpointWarnings = [];
    raw.deliverySheets.push({ ...sheet, fojaID: 100 });
    logistics = normalizeCapture(raw).logistics;
    expect(logistics.invoices[0]).toMatchObject({ assignmentStatus: 'open_sheet', sheet: { id: 100 } });
  });

  it('infiere kilos desde las unidades vendidas y el contenido neto por U1', () => {
    const raw = capture();
    raw.captureMeta.logisticsFrom = '2026-06-01';
    raw.products = [{
      productoID: 'SKU-1', estado: 'A', descripcion: 'Alimento seco para perro 20 kg', rubro: 'Alimentos Balanceados',
      unidad1: 'UN', unidad2: 'KG', unidad2XUnidad1: 20,
    }];
    raw.invoices[0].detalleItems = [{
      tipoDeItem: 'P', codigoDeItem: 'SKU-1', cantidadU1: 2, cantidadU2: 0, importeTotalNeto: 25_000,
    }];
    const inferred = normalizeCapture(raw);
    expect(inferred.products[0]).toMatchObject({ id: 'SKU-1', units90d: 2, contentKg: 20, kilos90d: 40, kiloDataStatus: 'estimated' });
    expect(inferred.logistics.invoices.find((invoice) => invoice.number.includes('00000123')))
      .toMatchObject({ kilos: 40, kiloDataStatus: 'estimated' });

    (raw.invoices[0].detalleItems as Array<Record<string, unknown>>)[0].cantidadU2 = 12.5;
    const sameInference = normalizeCapture(raw);
    expect(sameInference.products[0]).toMatchObject({ id: 'SKU-1', units90d: 2, kilos90d: 40, kiloDataStatus: 'estimated' });
    expect(sameInference.logistics.invoices.find((invoice) => invoice.number.includes('00000123')))
      .toMatchObject({ kilos: 40, kiloDataStatus: 'estimated' });
  });

  it('no inventa una conversión cuando la presentación no expresa un peso por unidad', () => {
    const raw = capture();
    raw.captureMeta.logisticsFrom = '2026-06-01';
    raw.products = [{ productoID: 'SKU-1', estado: 'A', descripcion: 'Correa para perro', rubro: 'Accesorios', unidad1: 'UN', unidad2: 'UN' }];
    raw.invoices[0].detalleItems = [
      { tipoDeItem: 'P', codigoDeItem: 'SKU-1', cantidadU1: 1, cantidadU2: 6, importeTotalNeto: 15_000 },
      { tipoDeItem: 'P', codigoDeItem: 'SKU-1', cantidadU1: 1, cantidadU2: 0, importeTotalNeto: 10_000 },
    ];
    const normalized = normalizeCapture(raw);
    expect(normalized.products[0]).toMatchObject({ contentKg: null, kilos90d: 0, kiloDataStatus: 'unavailable' });
    expect(normalized.logistics.invoices.find((invoice) => invoice.number.includes('00000123')))
      .toMatchObject({ kilos: undefined, kiloDataStatus: 'unavailable', kiloCalculationVersion: 'net-content-3' });
  });

  it('no convierte peso corporal ni publica como total una carga con contenido parcial', () => {
    const raw = capture();
    raw.captureMeta.logisticsFrom = '2026-06-01';
    raw.products = [
      { productoID: 'DRUG', estado: 'A', descripcion: 'POWER GOLD x1comp. (1MES) 20 a 40 Kg.', unidad1: 'UN', unidad2: 'KG', unidad2XUnidad1: 40 },
      { productoID: 'FOOD', estado: 'A', descripcion: 'Alimento perro adulto 15 kg', unidad1: 'UN' },
    ];
    const drugLine = { tipoDeItem: 'P', codigoDeItem: 'DRUG', cantidadU1: 2, cantidadU2: 80, importeTotalNeto: 10_000 };
    const foodLine = { tipoDeItem: 'P', codigoDeItem: 'FOOD', cantidadU1: 3, cantidadU2: 45, importeTotalNeto: 15_000 };
    raw.invoices[0].detalleItems = [drugLine, foodLine];
    const partial = normalizeCapture(raw);
    expect(partial.products.find((product) => product.id === 'DRUG')).toMatchObject({ contentKg: null, units90d: 2, kiloDataStatus: 'unavailable', contentEvidence: { status: 'ambiguous' } });
    expect(partial.logistics.invoices.find((invoice) => invoice.number.includes('00000123')))
      .toMatchObject({ amount: 25_000, kilos: undefined, kiloDataStatus: 'unavailable', kiloCalculationVersion: 'net-content-3' });
    expect(drugLine).toMatchObject({ cantidadU1: 2, cantidadU2: 80, importeTotalNeto: 10_000 });
    raw.invoices[0].detalleItems = [foodLine];
    const complete = normalizeCapture(raw);
    expect(complete.logistics.invoices.find((invoice) => invoice.number.includes('00000123')))
      .toMatchObject({ kilos: 45, kiloDataStatus: 'estimated', kiloCalculationVersion: 'net-content-3' });
  });

  it('usa como tipo de cliente el maestro TiposDeCliente de GESI', () => {
    const raw = capture();
    raw.clients[0].tipoDeClienteID = 4;
    raw.clients[0].canalDeVentaID = 8;
    raw.masters.clientTypes = [{ tipoDeClienteID: 4, descripcion: 'Veterinaria' }];
    raw.masters.channels = [{ canalDeVentaID: 8, descripcion: 'Minorista' }];
    const client = normalizeCapture(raw).clients[0];
    expect(client.segment).toBe('Veterinaria');
    expect(client.channel).toBe('Minorista');
  });

  it('sugiere lunes para una factura del viernes sin convertirlo en compromiso', () => {
    expect(suggestedDeliveryDate('2026-07-24')).toBe('2026-07-27');
    expect(suggestedDeliveryDate('2026-07-23')).toBe('2026-07-24');
  });
});
