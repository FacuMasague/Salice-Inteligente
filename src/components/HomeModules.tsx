import type { LucideIcon } from 'lucide-react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Award,
  Boxes,
  CalendarClock,
  Check,
  CircleDollarSign,
  HandCoins,
  Handshake,
  Lock,
  PackageX,
  RotateCcw,
  ShoppingBag,
  SlidersHorizontal,
  Store,
  Target,
  TrendingUp,
  Truck,
  UserMinus,
  Users,
  WalletCards,
  Warehouse,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { InventoryAlertReview } from '../../shared/inventory-decisions';
import type { DashboardData, HomeSalesPayload, HomeSalesRankedRow, NotificationItem } from '../../shared/models';
import { money, number, shortDate } from '../lib/format';
import { percentDelta, type HomeNavigationView } from '../lib/home-summary';
import {
  buildHomeModuleMetrics,
  DEFAULT_HOME_MODULES,
  HOME_MODULE_CATEGORIES,
  HOME_MODULE_IDS,
  HOME_MODULE_LIMIT,
  HOME_MODULES,
  moveHomeModule,
  needsGoalProgress,
  needsHomeSales,
  needsInventoryReviews,
  needsReceivablesWork,
  parseHomeModules,
  summarizeReceivablesWork,
  toggleHomeModule,
  type GoalProgressSummary,
  type HomeModuleId,
  type HomeModuleMetrics,
  type ReceivablesWorkSummary,
} from '../lib/home-modules';

const MODULE_ICONS: Record<HomeModuleId, LucideIcon> = {
  sales_last_month: TrendingUp,
  buyers_last_month: ShoppingBag,
  goal_progress: Target,
  top_products: Boxes,
  top_brands: Store,
  top_sellers: Award,
  active_clients: Users,
  inactive_clients: UserMinus,
  opportunities: Handshake,
  blocked_clients: Lock,
  account_balance: CircleDollarSign,
  overdue_debt: WalletCards,
  due_soon: CalendarClock,
  collection_risk: AlertTriangle,
  payment_promises: HandCoins,
  inventory_urgent: PackageX,
  inventory_excess: Warehouse,
  deliveries_pending: Truck,
};

const storageKey = (userId: string) => `salice-home-modules-v1-${userId}`;

function readLocalModules(userId: string): HomeModuleId[] {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    return raw ? parseHomeModules(JSON.parse(raw)) : [...DEFAULT_HOME_MODULES];
  } catch {
    return [...DEFAULT_HOME_MODULES];
  }
}

/** La elección vive en las preferencias del usuario en el servidor; el navegador sólo la recuerda para abrir más rápido. */
export function useHomeModules(userId: string) {
  const [modules, setModules] = useState<HomeModuleId[]>(() => readLocalModules(userId));
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    let active = true;
    setModules(readLocalModules(userId));
    fetch('/api/account/preferences')
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        if (!active || !payload?.preferences || !('homeModules' in payload.preferences)) return;
        const saved = parseHomeModules(payload.preferences.homeModules);
        setModules(saved);
        try { localStorage.setItem(storageKey(userId), JSON.stringify(saved)); } catch { /* sólo acelera la carga */ }
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [userId]);

  const save = async (next: HomeModuleId[]) => {
    const value = parseHomeModules(next);
    setSaveError('');
    const response = await fetch('/api/account/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ homeModules: value }),
    }).catch(() => null);
    if (!response?.ok) {
      setSaveError('No se pudo guardar tu elección. Revisá la conexión e intentá de nuevo.');
      return false;
    }
    setModules(value);
    try { localStorage.setItem(storageKey(userId), JSON.stringify(value)); } catch { /* sólo acelera la carga */ }
    return true;
  };

  return { modules, save, saveError, clearSaveError: () => setSaveError('') };
}

/** Datos que algunos módulos piden aparte; sólo se piden si el módulo está elegido. */
function useModuleExtras(modules: HomeModuleId[], generatedAt: string) {
  const snapshotDate = generatedAt.slice(0, 10);
  const wantsSales = needsHomeSales(modules);
  const [sales, setSales] = useState<HomeSalesPayload | null | undefined>(undefined);
  const wantsInventory = needsInventoryReviews(modules);
  const wantsGoal = needsGoalProgress(modules);
  const wantsReceivables = needsReceivablesWork(modules);
  const [receivables, setReceivables] = useState<ReceivablesWorkSummary | null | undefined>(undefined);
  const [inventoryReviews, setInventoryReviews] = useState<Record<string, InventoryAlertReview> | null | undefined>(undefined);
  const [goal, setGoal] = useState<GoalProgressSummary | null | undefined>(undefined);
  const month = snapshotDate.slice(0, 7);

  // Se vuelve a pedir cuando se activa una actualización de datos.
  useEffect(() => {
    if (!wantsSales) return;
    let active = true;
    setSales(undefined);
    fetch('/api/home/sales')
      .then((response) => response.ok ? response.json() : Promise.reject(new Error()))
      .then((payload: HomeSalesPayload) => { if (active) setSales(payload); })
      .catch(() => { if (active) setSales(null); });
    return () => { active = false; };
  }, [wantsSales, generatedAt]);

  useEffect(() => {
    if (!wantsInventory || inventoryReviews !== undefined) return;
    let active = true;
    fetch('/api/inventory-alert-reviews')
      .then((response) => response.ok ? response.json() : Promise.reject(new Error()))
      .then((payload: { reviews: InventoryAlertReview[] }) => { if (active) setInventoryReviews(Object.fromEntries(payload.reviews.map((review) => [review.productId, review]))); })
      .catch(() => { if (active) setInventoryReviews(null); });
    return () => { active = false; };
  }, [wantsInventory, inventoryReviews]);

  useEffect(() => {
    if (!wantsGoal) return;
    let active = true;
    setGoal(undefined);
    fetch(`/api/admin/goals/progress?month=${encodeURIComponent(month)}`)
      .then((response) => response.ok ? response.json() : Promise.reject(new Error()))
      .then((payload: { month: string; sourceMaxDate: string; summaries: Array<{ mode: string; unit: 'kilos' | 'currency'; actual: number; target: number; completion: number | null; isPartial: boolean; previousMonthActual?: number }> }) => {
        const core = payload.summaries.find((item) => item.mode === 'core');
        if (!active) return;
        setGoal(core ? {
          month: payload.month,
          requestedMonth: month,
          unit: core.unit,
          actual: core.actual,
          target: core.target,
          completion: core.completion,
          previousActual: core.previousMonthActual ?? null,
          isPartial: core.isPartial,
          sourceMaxDate: payload.sourceMaxDate,
        } : null);
      })
      .catch(() => { if (active) setGoal(null); });
    return () => { active = false; };
  }, [wantsGoal, month]);

  useEffect(() => {
    if (!wantsReceivables) return;
    let active = true;
    setReceivables(undefined);
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    fetch('/api/admin/receivables')
      .then((response) => response.ok ? response.json() : Promise.reject(new Error()))
      .then((payload) => { if (active) setReceivables(summarizeReceivablesWork(payload, today)); })
      .catch(() => { if (active) setReceivables(null); });
    return () => { active = false; };
  }, [wantsReceivables]);

  return useMemo(() => ({ inventoryReviews, goal, receivables, sales }), [inventoryReviews, goal, receivables, sales]);
}

const MONTH_NAMES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const monthName = (month: string) => MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month;
const deltaText = (value: number) => `${value > 0 ? '↑' : value < 0 ? '↓' : '='} ${number(Math.abs(value))}%`;
const deltaTone = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : 'even';

/** Una comparación contra el mes anterior hasta la misma fecha. */
interface Comparison { delta: number | null; label: string }
const kilosOrMoney = (value: number, unit: 'kilos' | 'currency') => unit === 'kilos' ? `${number(value)} kg` : money(value, true);

interface ModuleContent {
  value: string;
  detail: string;
  list?: HomeSalesRankedRow[];
  progress?: number | null;
  comparisons?: Comparison[];
  tone?: 'loading' | 'muted';
}

/** Los cuadros de ventas comparten el mismo pedido al servidor y los mismos estados. */
function withSales(sales: HomeSalesPayload | null | undefined, content: (value: HomeSalesPayload) => ModuleContent): ModuleContent {
  if (sales === undefined) return { value: '…', detail: 'Leyendo las ventas del mes…', tone: 'loading' };
  if (sales === null) return { value: '—', detail: 'No se pudieron leer las ventas. Abrí el Explorador de Ventas.', tone: 'muted' };
  return content(sales);
}

const ranking = (list: HomeSalesRankedRow[]): ModuleContent => list.length
  ? { value: '', detail: '', list }
  : { value: '—', detail: 'Sin ventas en el mes en curso.', tone: 'muted' };

function moduleContent(id: HomeModuleId, metrics: HomeModuleMetrics): ModuleContent {
  const { summary, sales } = metrics;
  switch (id) {
    case 'sales_last_month':
      return withSales(sales, ({ current, previous }) => ({
        value: money(current.netAmount, true),
        detail: `sin IVA · ${number(current.kilos)} kg`,
        comparisons: [
          { delta: percentDelta(current.netAmount, previous.netAmount), label: `facturación vs. ${money(previous.netAmount, true)}` },
          { delta: percentDelta(current.kilos, previous.kilos), label: `kilos vs. ${number(previous.kilos)} kg` },
        ],
      }));
    case 'buyers_last_month':
      return withSales(sales, ({ current, previous }) => ({
        value: number(current.buyers),
        detail: `${money(current.buyers ? current.netAmount / current.buyers : 0, true)} por cliente, sin IVA`,
        comparisons: [{ delta: percentDelta(current.buyers, previous.buyers), label: `vs. ${number(previous.buyers)} compradores` }],
      }));
    case 'goal_progress': {
      const goal = metrics.goal;
      if (goal === undefined) return { value: '…', detail: 'Calculando el avance del mes…', tone: 'loading' };
      if (goal === null) return { value: '—', detail: 'No se pudo calcular el avance. Abrí Reporte General.', tone: 'muted' };
      if (goal.month !== goal.requestedMonth || goal.target <= 0) return { value: '—', detail: `${monthName(goal.requestedMonth)} no tiene objetivo de kilos cargado.`, tone: 'muted' };
      const pending = Math.max(0, goal.target - goal.actual);
      return {
        value: goal.completion == null ? '—' : `${number(goal.completion, 1)}%`,
        detail: `${kilosOrMoney(goal.actual, goal.unit)} de ${kilosOrMoney(goal.target, goal.unit)} · ${pending > 0 ? `faltan ${kilosOrMoney(pending, goal.unit)}` : 'objetivo cumplido'}${goal.isPartial ? ` · datos al ${shortDate(goal.sourceMaxDate)}` : ''}`,
        progress: goal.completion,
        comparisons: goal.previousActual == null ? undefined : [{ delta: percentDelta(goal.actual, goal.previousActual), label: `vs. ${kilosOrMoney(goal.previousActual, goal.unit)}` }],
      };
    }
    case 'top_products':
      return withSales(sales, ({ topProducts }) => ranking(topProducts));
    case 'top_brands':
      return withSales(sales, ({ topBrands }) => ranking(topBrands));
    case 'top_sellers':
      return withSales(sales, ({ topSellers }) => ranking(topSellers));
    case 'active_clients':
      // Activo = compró en el mes en curso (decisión de Facundo del 22/12/2026).
      return withSales(sales, ({ current, previous }) => ({
        value: number(current.buyers),
        detail: `compraron este mes · cartera habilitada: ${number(summary.activeClients.length)}`,
        comparisons: [{ delta: percentDelta(current.buyers, previous.buyers), label: `vs. ${number(previous.buyers)} el mes anterior` }],
      }));
    case 'inactive_clients':
      return { value: number(metrics.inactiveClients.count), detail: `Última compra antes del ${shortDate(metrics.inactiveClients.limitDate)} · ${number(metrics.inactiveClients.withoutPurchaseInYear)} sin compras en el último año` };
    case 'opportunities':
      return { value: number(summary.opportunities.length), detail: 'Puntaje 70 o más · activos, sin bloqueo y con compras' };
    case 'blocked_clients':
      return { value: number(metrics.blockedClients.count), detail: `Saldo de esos clientes: ${money(metrics.blockedClients.balance, true)}` };
    case 'account_balance':
      return { value: money(summary.accountBalance, true), detail: `${number(summary.clientsWithDebitBalance)} clientes activos con saldo deudor` };
    case 'overdue_debt':
      return { value: money(metrics.overdue.amount, true), detail: `${number(metrics.overdue.documents)} comprobantes · ${number(metrics.overdue.clients)} clientes · el más antiguo, ${number(metrics.overdue.oldestDays)} días` };
    case 'due_soon':
      return { value: money(metrics.dueSoon.amount, true), detail: `${number(metrics.dueSoon.documents)} comprobantes · ${number(metrics.dueSoon.clients)} clientes` };
    case 'collection_risk':
      return { value: number(summary.highRiskClients.length), detail: 'Puntaje 55 o superior · revisar antes de vender' };
    case 'payment_promises': {
      const work = metrics.receivables;
      if (work === undefined) return { value: '…', detail: 'Leyendo Cobranzas · Clientes…', tone: 'loading' };
      if (work === null) return { value: '—', detail: 'No se pudo leer Cobranzas · Clientes.', tone: 'muted' };
      return {
        value: number(work.promiseClients),
        detail: `con promesa (${money(work.promisedAmount, true)}${work.overduePromises ? `, ${number(work.overduePromises)} vencidas` : ''}) · ${number(work.dueFollowUps)} seguimientos exigibles · ${number(work.unmanagedClients)} de ${number(work.clientsWithBalance)} cuentas sin gestionar`,
      };
    }
    case 'inventory_urgent': {
      const inventory = metrics.inventory;
      if (!inventory) return { value: '…', detail: 'Leyendo las revisiones de inventario…', tone: 'loading' };
      return { value: number(inventory.noStockWithDemand + inventory.criticalCoverage), detail: `${number(inventory.noStockWithDemand)} sin disponibilidad con demanda · ${number(inventory.criticalCoverage)} con cobertura crítica${inventory.reviewsLoaded ? '' : ' · sin revisiones de la oficina'}` };
    }
    case 'inventory_excess': {
      const inventory = metrics.inventory;
      if (!inventory) return { value: '…', detail: 'Leyendo las revisiones de inventario…', tone: 'loading' };
      return { value: number(inventory.highCoverage + inventory.stockWithoutMovement), detail: `${number(inventory.highCoverage)} con cobertura alta · ${number(inventory.stockWithoutMovement)} sin movimiento${inventory.reviewsLoaded ? '' : ' · sin revisiones de la oficina'}` };
    }
    case 'deliveries_pending':
      return {
        value: number(metrics.deliveries.withoutConfirmedSheet),
        detail: `sin foja confirmada${metrics.deliveries.unconfirmedByGesi ? ` (${number(metrics.deliveries.unconfirmedByGesi)} no confirmadas por GESI)` : ''} · ${number(metrics.deliveries.openSheet)} en foja abierta · del ${shortDate(metrics.deliveries.from)} al ${shortDate(metrics.deliveries.through)}`,
      };
    default:
      return { value: '—', detail: '' };
  }
}

function RankedDelta({ item }: { item: HomeSalesRankedRow }) {
  const delta = percentDelta(item.netAmount, item.previousNetAmount);
  if (delta == null) return <u className="even" title="Sin ventas netas en el mismo período del mes anterior">nuevo</u>;
  return <u className={deltaTone(delta)} title={`Mes anterior hasta la misma fecha: ${money(item.previousNetAmount, true)}`}>{deltaText(delta)}</u>;
}

function HomeModuleTile({ id, metrics, onNavigate }: { id: HomeModuleId; metrics: HomeModuleMetrics; onNavigate: (view: HomeNavigationView) => void }) {
  const definition = HOME_MODULES[id];
  const Icon = MODULE_ICONS[id];
  const content = moduleContent(id, metrics);
  return <button type="button" className={`home-kpi home-module ${definition.tone}${content.list ? ' ranked' : ''}${content.tone ? ` ${content.tone}` : ''}`} onClick={() => onNavigate(definition.target)} aria-label={`${definition.title}: abrir la sección`} title={definition.rule}>
    <span><Icon size={20} /></span>
    <div>
      <small>{definition.title}</small>
      {content.list
        ? <ol className="home-module-ranking">{content.list.map((item) => <li key={item.name}><b title={item.name}>{item.name}</b><i>{money(item.netAmount, true)}</i><RankedDelta item={item} /></li>)}</ol>
        : <><strong>{content.value}</strong><em>{content.detail}</em></>}
      {content.comparisons && <div className="home-module-comparisons">{content.comparisons.map((item) => <span key={item.label}>{item.delta == null ? <b className="even">sin base</b> : <b className={deltaTone(item.delta)}>{deltaText(item.delta)}</b>} {item.label}</span>)}</div>}
      {content.progress != null && <div className="home-module-progress" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(0, content.progress))}%` }} /></div>}
    </div>
    <ArrowRight size={16} />
  </button>;
}

function HomeModuleCustomizer({ initial, onCancel, onSave, saveError }: {
  initial: HomeModuleId[];
  onCancel: () => void;
  onSave: (modules: HomeModuleId[]) => Promise<boolean>;
  saveError: string;
}) {
  const [draft, setDraft] = useState<HomeModuleId[]>(initial);
  const [saving, setSaving] = useState(false);
  const full = draft.length >= HOME_MODULE_LIMIT;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !saving) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, saving]);

  const submit = async () => {
    setSaving(true);
    const saved = await onSave(draft);
    setSaving(false);
    if (saved) onCancel();
  };

  return <div className="action-dialog-layer home-customizer-layer" role="presentation">
    <button className="action-dialog-backdrop" aria-label="Cancelar" onClick={onCancel} />
    <section className="home-customizer" role="dialog" aria-modal="true" aria-labelledby="home-customizer-title">
      <header>
        <span><SlidersHorizontal size={17} /></span>
        <div><h2 id="home-customizer-title">Personalizar el resumen</h2><p>Elegí hasta {HOME_MODULE_LIMIT} módulos y su orden. La elección queda guardada en tu usuario y no cambia lo que ven los demás.</p></div>
        <button aria-label="Cerrar" onClick={onCancel}><X size={16} /></button>
      </header>
      <div className="home-customizer-body">
        <section className="home-customizer-selected" aria-label="Módulos elegidos">
          <header><strong>Tu resumen</strong><span className={full ? 'full' : ''}>{draft.length} de {HOME_MODULE_LIMIT}</span></header>
          <ol>
            {draft.map((id, index) => {
              const Icon = MODULE_ICONS[id];
              return <li key={id}>
                <span className={`home-customizer-icon ${HOME_MODULES[id].tone}`}><Icon size={14} /></span>
                <strong>{HOME_MODULES[id].title}</strong>
                <span className="home-customizer-order">
                  <button type="button" aria-label={`Subir ${HOME_MODULES[id].title}`} disabled={index === 0} onClick={() => setDraft((current) => moveHomeModule(current, id, -1))}><ArrowUp size={13} /></button>
                  <button type="button" aria-label={`Bajar ${HOME_MODULES[id].title}`} disabled={index === draft.length - 1} onClick={() => setDraft((current) => moveHomeModule(current, id, 1))}><ArrowDown size={13} /></button>
                  <button type="button" aria-label={`Quitar ${HOME_MODULES[id].title}`} disabled={draft.length <= 1} onClick={() => setDraft((current) => toggleHomeModule(current, id))}><X size={13} /></button>
                </span>
              </li>;
            })}
          </ol>
          {Array.from({ length: HOME_MODULE_LIMIT - draft.length }, (_, index) => <div key={index} className="home-customizer-slot">Lugar libre</div>)}
          <p className="home-customizer-hint">{full ? `Llegaste al máximo de ${HOME_MODULE_LIMIT}. Quitá uno para agregar otro.` : 'Las flechas cambian el orden en que se muestran.'}</p>
        </section>
        <section className="home-customizer-catalog" aria-label="Módulos disponibles">
          {HOME_MODULE_CATEGORIES.map((category) => <fieldset key={category}>
            <legend>{category}</legend>
            {HOME_MODULE_IDS.filter((id) => HOME_MODULES[id].category === category).map((id) => {
              const definition = HOME_MODULES[id];
              const Icon = MODULE_ICONS[id];
              const selected = draft.includes(id);
              const disabled = !selected && full;
              return <label key={id} className={`home-customizer-option${selected ? ' selected' : ''}${disabled ? ' disabled' : ''}`}>
                <input type="checkbox" checked={selected} disabled={disabled || (selected && draft.length <= 1)} onChange={() => setDraft((current) => toggleHomeModule(current, id))} />
                <span className={`home-customizer-icon ${definition.tone}`}><Icon size={15} /></span>
                <span className="home-customizer-copy"><strong>{definition.title}</strong><small>{definition.description}</small><em>{definition.rule}</em></span>
                <span className="home-customizer-check" aria-hidden="true">{selected && <Check size={13} />}</span>
              </label>;
            })}
          </fieldset>)}
        </section>
      </div>
      <footer>
        <button type="button" className="button secondary home-customizer-reset" disabled={saving} onClick={() => setDraft([...DEFAULT_HOME_MODULES])}><RotateCcw size={14} /> Volver a los originales</button>
        {saveError && <span className="home-customizer-error" role="alert">{saveError}</span>}
        <button type="button" className="button secondary" disabled={saving} onClick={onCancel}>Cancelar</button>
        <button type="button" className="button primary" disabled={saving || !draft.length} onClick={() => { void submit(); }}>{saving ? 'Guardando…' : 'Guardar'}</button>
      </footer>
    </section>
  </div>;
}

export function HomeModulesSection({ userId, data, notifications, onNavigate }: {
  userId: string;
  data: DashboardData;
  notifications: NotificationItem[];
  onNavigate: (view: HomeNavigationView) => void;
}) {
  const { modules, save, saveError, clearSaveError } = useHomeModules(userId);
  const [customizing, setCustomizing] = useState(false);
  const extras = useModuleExtras(modules, data.meta.generatedAt);
  const metrics = useMemo(() => buildHomeModuleMetrics(data, notifications, extras), [data, notifications, extras]);

  return <section className="home-modules" aria-label="Resumen comercial" data-tour="home-kpis">
    <header className="home-modules-header">
      <div><strong>Tu resumen</strong>{metrics.sales && <span>Mes actual: del {shortDate(metrics.sales.current.from)} al {shortDate(metrics.sales.current.through)} · comparado con el {shortDate(metrics.sales.previous.from)} al {shortDate(metrics.sales.previous.through)}</span>}</div>
      <button type="button" className="button secondary home-modules-customize" onClick={() => { clearSaveError(); setCustomizing(true); }}><SlidersHorizontal size={14} /> Personalizar <span>{modules.length}/{HOME_MODULE_LIMIT}</span></button>
    </header>
    <div className="home-kpis" data-count={modules.length}>
      {modules.map((id) => <HomeModuleTile key={id} id={id} metrics={metrics} onNavigate={onNavigate} />)}
    </div>
    {customizing && <HomeModuleCustomizer initial={modules} saveError={saveError} onCancel={() => setCustomizing(false)} onSave={save} />}
  </section>;
}
