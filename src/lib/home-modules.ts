import {
  classifyInventoryProduct,
  isInventoryDecisionCandidate,
  type InventoryAlertReview,
  type InventoryDecisionStatus,
} from '../../shared/inventory-decisions';
import { isActionableReceivableAmount, isReceivableSeller } from '../../shared/receivables-policy';
import type { DashboardData, HomeSalesPayload, NotificationItem } from '../../shared/models';
import { buildHomeSummary, type HomeNavigationView } from './home-summary';

/**
 * Módulos personalizables del resumen de Inicio (pedido de Facundo del
 * 05/11/2026): cada usuario elige hasta ocho. Cada cifra se calcula con la
 * misma regla que la pantalla a la que lleva el módulo; Inicio no inventa
 * métricas propias.
 */
export const HOME_MODULE_LIMIT = 8;
export const INACTIVE_CLIENT_DAYS = 60;

export const HOME_MODULE_IDS = [
  'sales_last_month',
  'buyers_last_month',
  'goal_progress',
  'top_products',
  'top_brands',
  'top_sellers',
  'active_clients',
  'inactive_clients',
  'opportunities',
  'blocked_clients',
  'account_balance',
  'overdue_debt',
  'due_soon',
  'collection_risk',
  'payment_promises',
  'inventory_urgent',
  'inventory_excess',
  'deliveries_pending',
] as const;

export type HomeModuleId = typeof HOME_MODULE_IDS[number];
export type HomeModuleCategory = 'Ventas' | 'Clientes' | 'Cobranzas' | 'Productos e inventario' | 'Logística';
export type HomeModuleTone = 'green' | 'ochre' | 'blue' | 'red' | 'slate';

export interface HomeModuleDefinition {
  id: HomeModuleId;
  category: HomeModuleCategory;
  title: string;
  /** Qué muestra, en una línea para el selector. */
  description: string;
  /** Cómo se calcula y de dónde sale; se ve en el selector. */
  rule: string;
  target: HomeNavigationView;
  tone: HomeModuleTone;
}

/** Los cuatro módulos que Inicio mostraba antes de poder personalizarse. */
export const DEFAULT_HOME_MODULES: HomeModuleId[] = ['active_clients', 'sales_last_month', 'account_balance', 'collection_risk'];

export const HOME_MODULE_CATEGORIES: HomeModuleCategory[] = ['Ventas', 'Clientes', 'Cobranzas', 'Productos e inventario', 'Logística'];

export const HOME_MODULES: Record<HomeModuleId, HomeModuleDefinition> = {
  sales_last_month: {
    id: 'sales_last_month', category: 'Ventas', tone: 'ochre', target: 'sales-explorer',
    title: 'Facturación / kilos · mes actual',
    description: 'Facturación y kilos del mes en curso contra el mes anterior hasta la misma fecha.',
    rule: 'La misma base que el Explorador de Ventas y Ventas Comercial: importe neto sin IVA, con notas de crédito restadas y kilos informados por GESI.',
  },
  buyers_last_month: {
    id: 'buyers_last_month', category: 'Ventas', tone: 'ochre', target: 'clients',
    title: 'Clientes compradores · mes actual',
    description: 'Cuántos clientes compraron en el mes en curso y cuánto compraron en promedio.',
    rule: 'Clientes con compra neta mayor a cero (facturas menos notas de crédito) en la base del Explorador de Ventas. El Explorador suma además a los que sólo tuvieron notas de crédito.',
  },
  goal_progress: {
    id: 'goal_progress', category: 'Ventas', tone: 'green', target: 'reports',
    title: 'Objetivo de kilos del mes',
    description: 'Avance del mes en curso contra el objetivo cargado y contra el mes anterior hasta la misma fecha.',
    rule: 'El mismo cálculo que Reporte General en «Objetivos kilos», con el plan comercial activo. Si el mes no tiene objetivo cargado, lo indica.',
  },
  top_products: {
    id: 'top_products', category: 'Ventas', tone: 'blue', target: 'products',
    title: 'Productos más vendidos · mes actual',
    description: 'Los tres productos con mayor facturación en el mes en curso y su variación contra el mes anterior hasta la misma fecha.',
    rule: 'Importe neto sin IVA por producto, con notas de crédito restadas, igual que el Explorador de Ventas.',
  },
  top_brands: {
    id: 'top_brands', category: 'Ventas', tone: 'red', target: 'brands',
    title: 'Marcas más vendidas · mes actual',
    description: 'Las tres marcas con mayor facturación en el mes en curso y su variación contra el mes anterior hasta la misma fecha.',
    rule: 'La misma base que «Productos más vendidos», agrupada por la marca de cada producto.',
  },
  top_sellers: {
    id: 'top_sellers', category: 'Ventas', tone: 'green', target: 'sellers',
    title: 'Vendedores · mes actual',
    description: 'Los tres vendedores con mayor facturación en el mes en curso y su variación contra el mes anterior hasta la misma fecha.',
    rule: 'Importe neto sin IVA por vendedor asignado al cliente, con notas de crédito restadas, igual que el Explorador de Ventas.',
  },
  active_clients: {
    id: 'active_clients', category: 'Clientes', tone: 'green', target: 'clients',
    title: 'Clientes activos · mes actual',
    description: 'Clientes que compraron en el mes en curso, contra el mes anterior hasta la misma fecha.',
    rule: 'La misma cuenta que «Clientes compradores». Como referencia muestra la cartera habilitada en GESI dentro del alcance configurado.',
  },
  inactive_clients: {
    id: 'inactive_clients', category: 'Clientes', tone: 'red', target: 'clients',
    title: `Clientes sin compras en ${INACTIVE_CLIENT_DAYS} días`,
    description: 'Clientes activos que dejaron de comprar y conviene recuperar.',
    rule: `Clientes activos cuya última factura es de hace más de ${INACTIVE_CLIENT_DAYS} días, o que no tienen facturas en el último año.`,
  },
  opportunities: {
    id: 'opportunities', category: 'Clientes', tone: 'ochre', target: 'agenda',
    title: 'Clientes con oportunidad alta',
    description: 'Clientes con puntaje de oportunidad comercial de 70 o más.',
    rule: 'La misma selección que la lista «Clientes con oportunidad alta» de Inicio: activos, sin bloqueo y con compras en 90 días.',
  },
  blocked_clients: {
    id: 'blocked_clients', category: 'Clientes', tone: 'red', target: 'clients',
    title: 'Clientes con venta bloqueada',
    description: 'Clientes activos bloqueados para vender y su saldo.',
    rule: 'Clientes activos con la venta bloqueada en GESI.',
  },
  account_balance: {
    id: 'account_balance', category: 'Cobranzas', tone: 'blue', target: 'finance',
    title: 'Saldo neto en cuenta corriente',
    description: 'Saldo de la cuenta corriente de los clientes activos.',
    rule: 'Suma del saldo de GESI de cada cliente activo; los saldos a favor restan.',
  },
  overdue_debt: {
    id: 'overdue_debt', category: 'Cobranzas', tone: 'red', target: 'finance',
    title: 'Deuda vencida',
    description: 'Importe vencido, comprobantes y clientes que deben.',
    rule: 'Los mismos comprobantes vencidos que Cobranzas · Comprobantes sin filtros.',
  },
  due_soon: {
    id: 'due_soon', category: 'Cobranzas', tone: 'ochre', target: 'finance',
    title: 'Vence en los próximos 7 días',
    description: 'Importe pendiente que vence esta semana.',
    rule: 'Comprobantes pendientes «Por vencer» de Cobranzas: vencen entre hoy y dentro de 7 días.',
  },
  collection_risk: {
    id: 'collection_risk', category: 'Cobranzas', tone: 'red', target: 'receivables',
    title: 'Riesgo de cobranza alto',
    description: 'Clientes con puntaje de riesgo de 55 o más.',
    rule: 'El puntaje de riesgo de cobranza que usa Cobranzas · Clientes.',
  },
  payment_promises: {
    id: 'payment_promises', category: 'Cobranzas', tone: 'blue', target: 'receivables',
    title: 'Promesas y seguimientos',
    description: 'Clientes con promesa de pago, seguimientos exigibles y cuentas sin gestionar.',
    rule: 'Los mismos datos que Cobranzas · Clientes: estado «Promesa informada», seguimientos con fecha hasta hoy y cuentas con saldo sin gestionar.',
  },
  inventory_urgent: {
    id: 'inventory_urgent', category: 'Productos e inventario', tone: 'red', target: 'products',
    title: 'Inventario urgente',
    description: 'Productos sin disponibilidad con demanda o con cobertura crítica.',
    rule: 'El filtro «Urgentes» de Productos · Inventario, con productos activos y las revisiones de la oficina.',
  },
  inventory_excess: {
    id: 'inventory_excess', category: 'Productos e inventario', tone: 'slate', target: 'products',
    title: 'Inventario para revisar exceso',
    description: 'Productos con cobertura alta o disponibles sin movimiento.',
    rule: 'El filtro «Revisar exceso» de Productos · Inventario, con productos activos y las revisiones de la oficina.',
  },
  deliveries_pending: {
    id: 'deliveries_pending', category: 'Logística', tone: 'blue', target: 'routes',
    title: 'Entregas de la última semana',
    description: 'Facturas de los últimos 7 días sin foja confirmada o en foja abierta.',
    rule: 'Lo mismo que Rutas muestra al abrir: facturas emitidas en los últimos 7 días del período disponible.',
  },
};

const MODULE_ID_SET = new Set<string>(HOME_MODULE_IDS);

/** Lee la selección guardada; ante algo inválido o vacío vuelve a los cuatro originales. */
export function parseHomeModules(raw: unknown): HomeModuleId[] {
  if (!Array.isArray(raw)) return [...DEFAULT_HOME_MODULES];
  const valid = [...new Set(raw.filter((value): value is HomeModuleId => typeof value === 'string' && MODULE_ID_SET.has(value)))]
    .slice(0, HOME_MODULE_LIMIT);
  return valid.length ? valid : [...DEFAULT_HOME_MODULES];
}

/** Agrega o quita un módulo; no supera el máximo y no deja el resumen vacío. */
export function toggleHomeModule(current: HomeModuleId[], id: HomeModuleId): HomeModuleId[] {
  if (current.includes(id)) return current.length > 1 ? current.filter((value) => value !== id) : current;
  return current.length >= HOME_MODULE_LIMIT ? current : [...current, id];
}

export function moveHomeModule(current: HomeModuleId[], id: HomeModuleId, offset: -1 | 1): HomeModuleId[] {
  const index = current.indexOf(id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= current.length) return current;
  const next = [...current];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export interface GoalProgressSummary {
  month: string;
  requestedMonth: string;
  unit: 'kilos' | 'currency';
  actual: number;
  target: number;
  completion: number | null;
  /** Resultado del mes anterior hasta la misma fecha. */
  previousActual: number | null;
  isPartial: boolean;
  sourceMaxDate: string;
}

/** Resumen de Cobranzas · Clientes que usa el módulo de promesas. */
export interface ReceivablesWorkSummary {
  promiseClients: number;
  promisedAmount: number;
  overduePromises: number;
  dueFollowUps: number;
  unmanagedClients: number;
  clientsWithBalance: number;
}

export interface HomeModuleExtras {
  inventoryReviews?: Record<string, InventoryAlertReview> | null;
  goal?: GoalProgressSummary | null;
  receivables?: ReceivablesWorkSummary | null;
  /** undefined: todavía cargando; null: no se pudo leer. */
  sales?: HomeSalesPayload | null;
}

/** Reduce la respuesta de /api/admin/receivables sin filtros a lo que muestra el módulo. */
export function summarizeReceivablesWork(payload: {
  dueFollowUps: number;
  unmanagedClients: number;
  clientsWithBalance: number;
  rows: Array<{ workflow: { status: string; promiseAmount: number | null; promiseDueAt: string | null } }>;
}, today: string): ReceivablesWorkSummary {
  const promises = payload.rows.filter((row) => row.workflow.status === 'promise');
  return {
    promiseClients: promises.length,
    promisedAmount: promises.reduce((sum, row) => sum + (row.workflow.promiseAmount ?? 0), 0),
    overduePromises: promises.filter((row) => row.workflow.promiseDueAt && row.workflow.promiseDueAt < today).length,
    dueFollowUps: payload.dueFollowUps,
    unmanagedClients: payload.unmanagedClients,
    clientsWithBalance: payload.clientsWithBalance,
  };
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

const addDays = (day: string, days: number) => {
  const value = new Date(`${day}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

/**
 * Cifras de todos los módulos. Recibe los mismos datos que el resto del
 * programa (clientes ya filtrados por el alcance configurado y con la política
 * de cobranzas aplicada por el servidor).
 */
export function buildHomeModuleMetrics(data: DashboardData, notifications: NotificationItem[], extras: HomeModuleExtras = {}) {
  const summary = buildHomeSummary(data, notifications);
  const snapshotDate = data.meta.generatedAt.slice(0, 10);
  const { activeClients } = summary;

  // Clientes sin compras recientes.
  const inactiveLimit = addDays(snapshotDate, -INACTIVE_CLIENT_DAYS);
  const withoutRecentPurchase = activeClients.filter((client) => !client.lastPurchaseAt || client.lastPurchaseAt < inactiveLimit);
  const withoutPurchaseInYear = withoutRecentPurchase.filter((client) => !client.lastPurchaseAt).length;

  const blocked = activeClients.filter((client) => client.salesBlocked);

  // Cobranzas: el mismo filtro que Cobranzas · Comprobantes.
  const openInvoices = activeClients.flatMap((client) => client.invoices
    .filter((invoice) => isActionableReceivableAmount(invoice.outstanding) && isReceivableSeller(invoice.seller ?? client.seller))
    .map((invoice) => ({ invoice, client })));
  const overdue = openInvoices.filter(({ invoice }) => invoice.status === 'overdue');
  const dueSoon = openInvoices.filter(({ invoice }) => invoice.status === 'due_soon');
  const oldestOverdueDays = overdue.reduce((max, { invoice }) => Math.max(max, daysBetween(invoice.dueAt, snapshotDate)), 0);

  // Inventario: misma base que la bandeja (candidatos activos y revisiones).
  const inventory = extras.inventoryReviews === undefined ? null : (() => {
    const counts = new Map<InventoryDecisionStatus, number>();
    for (const product of data.products) {
      if (!isInventoryDecisionCandidate(product) || product.masterStatus !== 'active') continue;
      const status = classifyInventoryProduct(product, extras.inventoryReviews?.[product.id] ?? null).status;
      counts.set(status, (counts.get(status) ?? 0) + 1);
    }
    const count = (status: InventoryDecisionStatus) => counts.get(status) ?? 0;
    return {
      reviewsLoaded: extras.inventoryReviews !== null,
      noStockWithDemand: count('no_stock_with_demand'),
      criticalCoverage: count('critical_coverage'),
      highCoverage: count('high_coverage'),
      stockWithoutMovement: count('stock_without_movement'),
    };
  })();

  // Rutas: la ventana con la que abre la pantalla.
  const coverageFrom = data.logistics.coverageFrom.slice(0, 10);
  const coverageThrough = data.logistics.coverageThrough.slice(0, 10);
  const routesFrom = addDays(coverageThrough, -7) < coverageFrom ? coverageFrom : addDays(coverageThrough, -7);
  const weekInvoices = data.logistics.invoices.filter((invoice) => invoice.issuedAt >= routesFrom && invoice.issuedAt <= coverageThrough);
  const deliveryCount = (status: string) => weekInvoices.filter((invoice) => invoice.assignmentStatus === status).length;

  return {
    summary,
    sales: extras.sales,
    inactiveClients: { count: withoutRecentPurchase.length, withoutPurchaseInYear, limitDate: inactiveLimit },
    blockedClients: { count: blocked.length, balance: blocked.reduce((sum, client) => sum + client.balance, 0) },
    overdue: {
      amount: overdue.reduce((sum, { invoice }) => sum + invoice.outstanding, 0),
      documents: overdue.length,
      clients: new Set(overdue.map(({ client }) => client.id)).size,
      oldestDays: oldestOverdueDays,
    },
    dueSoon: {
      amount: dueSoon.reduce((sum, { invoice }) => sum + invoice.outstanding, 0),
      documents: dueSoon.length,
      clients: new Set(dueSoon.map(({ client }) => client.id)).size,
    },
    receivables: extras.receivables,
    inventory,
    deliveries: {
      from: routesFrom,
      through: coverageThrough,
      invoices: weekInvoices.length,
      withoutConfirmedSheet: deliveryCount('unassigned') + deliveryCount('unknown'),
      unconfirmedByGesi: deliveryCount('unknown'),
      openSheet: deliveryCount('open_sheet'),
      openSheets: data.logistics.sheets.filter((sheet) => sheet.status === 'open').length,
    },
    goal: extras.goal,
  };
}

export type HomeModuleMetrics = ReturnType<typeof buildHomeModuleMetrics>;

/** Módulos que necesitan pedir datos aparte al servidor. */
export const needsInventoryReviews = (modules: HomeModuleId[]) => modules.includes('inventory_urgent') || modules.includes('inventory_excess');
const SALES_MODULES = new Set<HomeModuleId>(['sales_last_month', 'buyers_last_month', 'active_clients', 'top_products', 'top_brands', 'top_sellers']);
export const needsHomeSales = (modules: HomeModuleId[]) => modules.some((id) => SALES_MODULES.has(id));
export const needsGoalProgress = (modules: HomeModuleId[]) => modules.includes('goal_progress');
export const needsReceivablesWork = (modules: HomeModuleId[]) => modules.includes('payment_promises');
