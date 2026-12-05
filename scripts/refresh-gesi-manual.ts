import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import {
  beginRefreshRun,
  completeRefreshRun,
  failRefreshRun,
  importSnapshotNotes,
  listRefreshRuns,
  recordSuccessfulSync,
  updateRefreshRunStage,
} from '../server/operational-store.js';
import {
  activateDataBundle,
  createBundlePaths,
  createDataBundleManifest,
  pruneDataBundles,
  resolveActiveDataPaths,
} from '../server/data-bundle.js';
import { runAiEnrichment } from '../server/ai-enrichment.js';
import { loadSnapshot } from '../server/store.js';
import { sendDeveloperAlert } from '../server/developer-alerts.js';
import { prepareAiSchema } from '../server/ai-store.js';
import type { DashboardData } from '../shared/models.js';
import { MANUAL_REFRESH_STAGES } from '../shared/refresh-plan.js';
import { isRefreshTimeoutMessage, REFRESH_TIMEOUT_EXIT_CODE } from '../shared/refresh-retry.js';

const workspace = process.cwd();
const tsxCli = resolve(workspace, 'node_modules/tsx/dist/cli.mjs');
const rawCapturePath = resolve(workspace, 'data/raw/gesi-salice-latest.json');
const resumeRequested = process.argv.includes('--resume');
const reuseCatalogRequested = process.argv.includes('--reuse-catalog');

await prepareAiSchema();

let stages = MANUAL_REFRESH_STAGES;
if (resumeRequested) {
  const lastAttempt = listRefreshRuns(1)[0];
  const previousFailure = lastAttempt?.status === 'failed' ? lastAttempt : null;
  const failedStageIndex = previousFailure ? MANUAL_REFRESH_STAGES.findIndex((stage) => stage.id === previousFailure.stage) : -1;
  const failureHappenedAfterCapture = failedStageIndex >= 2 || previousFailure?.stage === 'manifest' || previousFailure?.stage === 'atomic-activation';
  const rawInfo = await stat(rawCapturePath).catch(() => null);
  const rawBelongsToFailure = Boolean(previousFailure && rawInfo && rawInfo.mtimeMs >= new Date(previousFailure.startedAt).getTime());
  if (!previousFailure || !failureHappenedAfterCapture || !rawBelongsToFailure) {
    throw new Error('No existe una captura auditada de la última ejecución fallida que pueda reanudarse con seguridad. Ejecutá pnpm run refresh:gesi.');
  }
  stages = MANUAL_REFRESH_STAGES.slice(1);
}

const configuredTrigger = String(process.env.SALICE_REFRESH_TRIGGER ?? '');
const automaticTrigger = /^(?:scheduled|bootstrap)(?:-retry-[23])?$/.test(configuredTrigger);
const runTrigger = resumeRequested
  ? 'manual-resume'
  : automaticTrigger
    ? configuredTrigger
    : 'manual';
const run = beginRefreshRun(runTrigger);
const bundlePaths = createBundlePaths(run.id, workspace);
const previousSnapshotPath = resolveActiveDataPaths(workspace).snapshot;
let currentStage = 'preflight';
let bundleActivated = false;

await mkdir(resolve(bundlePaths.directory, 'quality'), { recursive: true });

const candidateEnvironment: NodeJS.ProcessEnv = {
  ...process.env,
  SALICE_CAPTURE_PATH: rawCapturePath,
  SALICE_SPT_OUTPUT_PATH: bundlePaths.commercial,
  SALICE_SPT_DB_PATH: bundlePaths.commercial,
  SALICE_SPT_AUDIT_OUTPUT_PATH: resolve(bundlePaths.directory, 'quality/spt-gesi-audit.json'),
  SALICE_SNAPSHOT_OUTPUT_PATH: bundlePaths.snapshot,
  SALICE_SNAPSHOT_PATH: bundlePaths.snapshot,
  SALICE_STAGING_OUTPUT_PATH: bundlePaths.staging,
  SALICE_STAGING_PATH: bundlePaths.staging,
  SALICE_PENDING_BALANCES_OUTPUT_PATH: bundlePaths.pendingBalances,
  SALICE_PENDING_BALANCES_DB_PATH: bundlePaths.pendingBalances,
  SALICE_EXECUTIVE_SUMMARY_OUTPUT_PATH: bundlePaths.executiveSummary,
  SALICE_PLATFORM_AUDIT_OUTPUT_PATH: resolve(bundlePaths.directory, 'quality/platform-audit.json'),
  SALICE_VECTOR_AUDIT_OUTPUT_PATH: resolve(bundlePaths.directory, 'quality/product-vectors.json'),
  SALICE_PREVIOUS_SNAPSHOT_PATH: previousSnapshotPath,
};

async function execute(stage: (typeof MANUAL_REFRESH_STAGES)[number]) {
  const defaultHeapMb = Math.max(384, Number(process.env.SALICE_REFRESH_STAGE_HEAP_MB) || 512);
  const captureHeapMb = Math.max(defaultHeapMb, Number(process.env.SALICE_REFRESH_CAPTURE_HEAP_MB) || 768);
  const activationHeapMb = Math.max(defaultHeapMb, Number(process.env.SALICE_REFRESH_ACTIVATION_HEAP_MB) || 1_024);
  const heapMb = stage.id === 'capture'
    ? captureHeapMb
    : stage.id === 'activation'
      ? activationHeapMb
      : defaultHeapMb;
  await new Promise<void>((resolveStage, rejectStage) => {
    let stderrTail = '';
    const child = spawn(process.execPath, [
      `--max-old-space-size=${heapMb}`,
      tsxCli,
      resolve(workspace, stage.script),
      ...(stage.id === 'capture' && reuseCatalogRequested ? ['--reuse-catalog'] : []),
    ], {
      cwd: workspace,
      env: candidateEnvironment,
      stdio: ['ignore', 'inherit', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-20_000);
    });
    child.once('error', rejectStage);
    child.once('exit', (code, signal) => {
      if (code === 0) resolveStage();
      else {
        const timeout = stage.id === 'capture' && isRefreshTimeoutMessage(stderrTail);
        rejectStage(new Error(`${basename(stage.script)} terminó con ${signal ? `señal ${signal}` : `código ${code}`}${timeout ? ' por timeout de GESI' : ''}`));
      }
    });
  });
}

try {
  const triggerLabel = runTrigger.startsWith('bootstrap')
    ? 'Actualización inicial'
    : runTrigger.startsWith('scheduled')
      ? 'Actualización automática'
      : runTrigger === 'manual-resume'
        ? 'Reanudación manual'
        : 'Actualización manual';
  console.log(`${triggerLabel} Salice · ejecución ${run.id}`);
  console.log(`Paquete candidato: ${bundlePaths.directory}`);
  for (const stage of stages) {
    currentStage = stage.id;
    updateRefreshRunStage(run.id, currentStage);
    const startedAt = Date.now();
    console.log(`\n[${stage.label}] iniciando…`);
    await execute(stage);
    console.log(`[${stage.label}] aprobada en ${Math.round((Date.now() - startedAt) / 1000)} s`);
  }

  currentStage = 'manifest';
  updateRefreshRunStage(run.id, currentStage);
  const manifest = await createDataBundleManifest(run.id, bundlePaths, workspace);
  const snapshot = JSON.parse(await readFile(bundlePaths.snapshot, 'utf8')) as DashboardData;
  const platformAudit = JSON.parse(await readFile(resolve(bundlePaths.directory, 'quality/platform-audit.json'), 'utf8')) as { status?: string; summary?: { warnings?: number } };

  // Las notas históricas se importan antes del único cambio de estado activo.
  // Todos los artefactos candidatos ya fueron auditados en este punto.
  try {
    const current = JSON.parse(await readFile(previousSnapshotPath, 'utf8')) as DashboardData;
    importSnapshotNotes(current);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  currentStage = 'atomic-activation';
  updateRefreshRunStage(run.id, currentStage);
  await activateDataBundle(manifest, workspace);
  bundleActivated = true;
  recordSuccessfulSync(snapshot);
  const warnings = Number(platformAudit.summary?.warnings ?? snapshot.meta.coverage?.omittedInvoiceDetails ?? 0);
  await pruneDataBundles(run.id, 3, workspace).catch((error) => console.warn(`No se pudieron depurar paquetes antiguos: ${String(error)}`));
  console.log('\nEl manifiesto activo cambió en una única operación atómica.');
  currentStage = 'ai-enrichment';
  updateRefreshRunStage(run.id, currentStage);
  try {
    // El paquete ya está activo: loadSnapshot devuelve lo que publicará el
    // servidor. Se carga una sola vez, después de la vectorización de la corrida.
    let served: Promise<DashboardData> | undefined;
    const aiRun = await runAiEnrichment({
      snapshot,
      servedSnapshot: () => (served ??= loadSnapshot()),
      snapshotAt: snapshot.meta.generatedAt,
      bundleId: run.id,
      trigger: 'refresh',
      workspace,
    });
    console.log(`Enriquecimiento IA: ${aiRun.status} · ${aiRun.completed} nuevos · ${aiRun.reused} reutilizados · USD ${aiRun.estimatedCostUsd.toFixed(4)}.`);
    if (aiRun.status === 'partial' || aiRun.status === 'failed') {
      await sendDeveloperAlert({
        kind: 'ai-enrichment',
        severity: 'warning',
        title: `La IA terminó con estado ${aiRun.status}`,
        detail: `Ejecución ${run.id}. Completados: ${aiRun.completed}; reutilizados: ${aiRun.reused}; fallidos: ${aiRun.failed}. ${aiRun.error ?? ''}`,
        source: 'actualización de datos · enriquecimiento IA',
      }).catch(() => undefined);
    }
  } catch (error) {
    console.warn(`El snapshot quedó aprobado, pero el enriquecimiento IA no pudo completarse: ${error instanceof Error ? error.message : String(error)}`);
    await sendDeveloperAlert({
      kind: 'ai-enrichment',
      severity: 'error',
      title: 'La IA no pudo completar el enriquecimiento',
      detail: error instanceof Error ? error.message : String(error),
      source: 'actualización de datos · enriquecimiento IA',
    }).catch(() => undefined);
  }
  completeRefreshRun(run.id, snapshot, warnings, platformAudit.status ?? 'passed');
  console.log('Actualización manual completada con el resumen ejecutivo listo para cargar.');
} catch (error) {
  console.error(bundleActivated
    ? `\nLa actualización falló en ${currentStage} después de activar el paquete. Los datos permanecen activos, pero falló el registro operativo posterior.`
    : `\nLa actualización falló en ${currentStage}. El manifiesto activo no fue reemplazado.`);
  failRefreshRun(run.id, currentStage, error);
  await sendDeveloperAlert({
    kind: 'data-refresh',
    severity: bundleActivated ? 'critical' : 'error',
    title: `Falló la actualización de datos en ${currentStage}`,
    detail: `${bundleActivated ? 'El paquete ya había sido activado. ' : 'El paquete anterior continúa activo. '}${error instanceof Error ? error.message : String(error)}`,
    source: `actualización ${runTrigger} · ejecución ${run.id}`,
  }).catch(() => undefined);
  if (!bundleActivated) {
    await rm(bundlePaths.directory, { recursive: true, force: true }).catch(() => undefined);
  }
  process.exitCode = currentStage === 'capture' && isRefreshTimeoutMessage(error instanceof Error ? error.message : error)
    ? REFRESH_TIMEOUT_EXIT_CODE
    : 1;
}
