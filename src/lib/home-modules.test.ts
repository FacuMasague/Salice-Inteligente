import { describe, expect, it } from 'vitest';
import { createDemoSnapshot } from '../../server/data/demo-snapshot';
import { classifyInventoryProduct, isInventoryDecisionCandidate } from '../../shared/inventory-decisions';
import type { DashboardData } from '../../shared/models';
import {
  buildHomeModuleMetrics,
  DEFAULT_HOME_MODULES,
  HOME_MODULE_IDS,
  HOME_MODULE_LIMIT,
  HOME_MODULES,
  moveHomeModule,
  parseHomeModules,
  summarizeReceivablesWork,
  toggleHomeModule,
} from './home-modules';

const snapshot = (): DashboardData => {
  const data = createDemoSnapshot();
  data.meta.generatedAt = '2026-11-05T12:30:00.000Z';
  return data;
};

describe('selección de módulos de Inicio', () => {
  it('arranca con los cuatro módulos que Inicio mostraba antes', () => {
    expect(DEFAULT_HOME_MODULES).toEqual(['active_clients', 'sales_last_month', 'account_balance', 'collection_risk']);
    expect(parseHomeModules(undefined)).toEqual(DEFAULT_HOME_MODULES);
    expect(parseHomeModules([])).toEqual(DEFAULT_HOME_MODULES);
    expect(parseHomeModules('overdue_debt')).toEqual(DEFAULT_HOME_MODULES);
  });

  it('descarta módulos desconocidos o repetidos y nunca pasa de ocho', () => {
    expect(parseHomeModules(['overdue_debt', 'inexistente', 'overdue_debt', 7, 'top_brands'])).toEqual(['overdue_debt', 'top_brands']);
    expect(parseHomeModules([...HOME_MODULE_IDS])).toHaveLength(HOME_MODULE_LIMIT);
    expect(HOME_MODULE_LIMIT).toBe(8);
  });

  it('no agrega un noveno módulo ni deja el resumen vacío', () => {
    const eight = HOME_MODULE_IDS.slice(0, 8);
    expect(toggleHomeModule([...eight], HOME_MODULE_IDS[8])).toEqual(eight);
    expect(toggleHomeModule(['overdue_debt'], 'overdue_debt')).toEqual(['overdue_debt']);
    expect(toggleHomeModule(['overdue_debt', 'due_soon'], 'overdue_debt')).toEqual(['due_soon']);
    expect(toggleHomeModule(['overdue_debt'], 'due_soon')).toEqual(['overdue_debt', 'due_soon']);
  });

  it('mueve un módulo sin salirse de la lista', () => {
    expect(moveHomeModule(['a', 'b', 'c'] as never, 'b' as never, -1)).toEqual(['b', 'a', 'c']);
    expect(moveHomeModule(['a', 'b', 'c'] as never, 'a' as never, -1)).toEqual(['a', 'b', 'c']);
    expect(moveHomeModule(['a', 'b', 'c'] as never, 'c' as never, 1)).toEqual(['a', 'b', 'c']);
  });

  it('cada módulo tiene categoría, regla y destino', () => {
    for (const id of HOME_MODULE_IDS) {
      expect(HOME_MODULES[id].id).toBe(id);
      expect(HOME_MODULES[id].rule.length).toBeGreaterThan(20);
      expect(HOME_MODULES[id].target).toBeTruthy();
    }
  });
});

describe('cifras de los módulos de Inicio', () => {
  it('ventas por producto, marca y vendedor del último mes, sólo de clientes activos', () => {
    const data = snapshot();
    const [first, second, inactive] = data.clients;
    const [productA, productB] = data.products;
    data.clients = [
      { ...first, active: true, seller: 'Vendedor Uno', salesLastMonth: 900, previousSalesLastMonth: 300, purchases: [
        { productId: productA.id, date: '2026-10-06', quantity: 1, total: 500 },
        { productId: productA.id, date: '2026-10-05', quantity: 1, total: 10_000 }, // fuera: mes anterior
        { productId: productB.id, date: '2026-11-05', quantity: 1, total: 400 },
      ] },
      { ...second, active: true, seller: '  ', salesLastMonth: 0, previousSalesLastMonth: 200, purchases: [] },
      { ...inactive, active: false, seller: 'Vendedor Uno', salesLastMonth: 5_000, previousSalesLastMonth: 0, purchases: [
        { productId: productB.id, date: '2026-10-20', quantity: 1, total: 5_000 },
      ] },
    ];
    const metrics = buildHomeModuleMetrics(data, []);
    expect(metrics.topProducts).toEqual([{ name: productA.name, amount: 500 }, { name: productB.name, amount: 400 }]);
    expect(metrics.topSellers).toEqual([{ name: 'Vendedor Uno', amount: 900 }]);
    expect(metrics.buyers).toMatchObject({ comparable: true, count: 1, previous: 2, averagePerBuyer: 900, delta: -50 });
    const brandTotal = metrics.topBrands.reduce((sum, item) => sum + item.amount, 0);
    expect(brandTotal).toBe(900);
  });

  it('sin los campos del último mes no inventa compradores ni comparación', () => {
    const data = snapshot();
    data.clients = data.clients.map((client) => ({ ...client, salesLastMonth: undefined, previousSalesLastMonth: undefined }));
    expect(buildHomeModuleMetrics(data, []).buyers).toMatchObject({ comparable: false, count: 0, delta: null });
  });

  it('deuda vencida y por vencer con los mismos comprobantes que Cobranzas', () => {
    const data = snapshot();
    // Vendedores de cobranza, como en los datos reales.
    data.clients = data.clients.map((client) => ({ ...client, seller: 'Andres Dominguez', invoices: client.invoices.map((invoice) => ({ ...invoice, seller: 'Andres Dominguez' })) }));
    const metrics = buildHomeModuleMetrics(data, []);
    const open = data.clients.filter((client) => client.active).flatMap((client) => client.invoices.filter((invoice) => invoice.outstanding >= 1_000));
    const overdue = open.filter((invoice) => invoice.status === 'overdue');
    const dueSoon = open.filter((invoice) => invoice.status === 'due_soon');
    expect(metrics.overdue.documents).toBe(overdue.length);
    expect(metrics.overdue.amount).toBeCloseTo(overdue.reduce((sum, invoice) => sum + invoice.outstanding, 0), 2);
    expect(metrics.overdue.amount).toBeCloseTo(metrics.summary.overdueAmount, 2);
    expect(metrics.dueSoon.documents).toBe(dueSoon.length);
    expect(metrics.overdue.documents).toBeGreaterThan(0);
    // Un vendedor fuera de cobranzas no suma, igual que en Cobranzas.
    data.clients = data.clients.map((client) => ({ ...client, seller: 'Otro', invoices: client.invoices.map((invoice) => ({ ...invoice, seller: 'Otro' })) }));
    expect(buildHomeModuleMetrics(data, []).overdue.documents).toBe(0);
  });

  it('clientes sin compras: última factura de hace más de 60 días o sin facturas', () => {
    const data = snapshot();
    const [a, b, c] = data.clients;
    data.clients = [
      { ...a, active: true, lastPurchaseAt: '2026-09-06' }, // justo 60 días: no cuenta
      { ...b, active: true, lastPurchaseAt: '2026-09-05' },
      { ...c, active: true, lastPurchaseAt: '' },
    ];
    expect(buildHomeModuleMetrics(data, []).inactiveClients).toEqual({ count: 2, withoutPurchaseInYear: 1, limitDate: '2026-09-06' });
  });

  it('promesas y seguimientos con los datos de Cobranzas · Clientes', () => {
    const work = summarizeReceivablesWork({
      dueFollowUps: 3,
      unmanagedClients: 10,
      clientsWithBalance: 20,
      rows: [
        { workflow: { status: 'promise', promiseAmount: 1000, promiseDueAt: '2026-11-04' } },
        { workflow: { status: 'promise', promiseAmount: 500, promiseDueAt: '2026-11-05' } },
        { workflow: { status: 'promise', promiseAmount: null, promiseDueAt: null } },
        { workflow: { status: 'in_progress', promiseAmount: 9999, promiseDueAt: '2026-01-01' } },
      ],
    }, '2026-11-05');
    expect(work).toEqual({ promiseClients: 3, promisedAmount: 1500, overduePromises: 1, dueFollowUps: 3, unmanagedClients: 10, clientsWithBalance: 20 });
    expect(buildHomeModuleMetrics(snapshot(), [], { receivables: work }).receivables).toBe(work);
    expect(buildHomeModuleMetrics(snapshot(), []).receivables).toBeUndefined();
  });

  it('inventario con la misma clasificación que la bandeja, y sólo si se pidieron las revisiones', () => {
    const data = snapshot();
    expect(buildHomeModuleMetrics(data, []).inventory).toBeNull();
    const metrics = buildHomeModuleMetrics(data, [], { inventoryReviews: {} });
    const statuses = data.products
      .filter((product) => isInventoryDecisionCandidate(product) && product.masterStatus === 'active')
      .map((product) => classifyInventoryProduct(product).status);
    const count = (status: string) => statuses.filter((value) => value === status).length;
    expect(metrics.inventory).toEqual({
      reviewsLoaded: true,
      noStockWithDemand: count('no_stock_with_demand'),
      criticalCoverage: count('critical_coverage'),
      highCoverage: count('high_coverage'),
      stockWithoutMovement: count('stock_without_movement'),
    });
  });

  it('entregas con la ventana con la que abre Rutas', () => {
    const data = snapshot();
    data.logistics = {
      ...data.logistics,
      coverageFrom: '2026-01-01',
      coverageThrough: '2026-11-05',
      invoices: [
        { id: '1', clientId: 1, number: '1', issuedAt: '2026-10-29', suggestedDeliveryAt: '', amount: 1, deliveryAddress: '', locality: '', assignmentStatus: 'unassigned', sheet: null },
        { id: '2', clientId: 1, number: '2', issuedAt: '2026-10-28', suggestedDeliveryAt: '', amount: 1, deliveryAddress: '', locality: '', assignmentStatus: 'unassigned', sheet: null },
        { id: '3', clientId: 1, number: '3', issuedAt: '2026-11-05', suggestedDeliveryAt: '', amount: 1, deliveryAddress: '', locality: '', assignmentStatus: 'unknown', sheet: null },
        { id: '4', clientId: 1, number: '4', issuedAt: '2026-11-04', suggestedDeliveryAt: '', amount: 1, deliveryAddress: '', locality: '', assignmentStatus: 'open_sheet', sheet: null },
      ],
    };
    expect(buildHomeModuleMetrics(data, []).deliveries).toMatchObject({ from: '2026-10-29', through: '2026-11-05', invoices: 3, withoutConfirmedSheet: 2, unconfirmedByGesi: 1, openSheet: 1 });
  });
});
