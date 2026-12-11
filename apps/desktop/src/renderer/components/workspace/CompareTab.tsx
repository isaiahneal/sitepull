import type { CaptureManifest, RecentCapture } from '@sitepull/contracts';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Image as ImageIcon,
  Layers3,
  LoaderCircle,
  PackageOpen,
  Palette,
  RefreshCw,
  Route,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import {
  compareCaptures,
  screenshotComparisonKey,
  type AssetChange,
  type CaptureComparison,
  type ChangeKind,
  type ComponentChange,
  type RouteChange,
  type ScreenshotChange,
  type ScreenshotChangeKind,
  type ScreenshotSide,
  type TokenChange,
} from '../../lib/capture-comparison.js';
import { captureFileUrl, cn, formatBytes, formatCount } from '../../lib/utils.js';
import { Button } from '../ui/button.js';
import { ArtifactImage, EmptyPanel, SectionHeading, WorkspacePanel } from './shared.js';

interface CompareTabProps {
  readonly manifest: CaptureManifest;
  readonly recents: readonly RecentCapture[];
}

type BaselineState =
  | { readonly status: 'idle' | 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly manifest: CaptureManifest };

interface ScreenshotPair {
  readonly key: string;
  readonly route: string;
  readonly viewport: string;
  readonly framing: 'viewport' | 'full-page';
  readonly baseline: ScreenshotSide | null;
  readonly current: ScreenshotSide | null;
  readonly change: ScreenshotChange | null;
}

export function CompareTab({ manifest, recents }: CompareTabProps) {
  const baselines = useMemo(
    () =>
      recents.filter(
        (capture) =>
          capture.captureId !== manifest.captureId && capture.availability === 'available',
      ),
    [manifest.captureId, recents],
  );
  const preferredBaseline =
    baselines.find((capture) => capture.hostname === manifest.source.hostname) ?? baselines[0];
  const [selectedBaseline, setBaselineId] = useState('');
  const baselineId =
    baselines.find((capture) => capture.captureId === selectedBaseline)?.captureId ??
    preferredBaseline?.captureId ??
    '';
  const [reloadKey, setReloadKey] = useState(0);
  const [resolved, setResolved] = useState<{
    id: string;
    attempt: number;
    state: BaselineState;
  } | null>(null);
  const baselineState: BaselineState =
    resolved?.id === baselineId && resolved.attempt === reloadKey
      ? resolved.state
      : { status: 'loading' };
  const [selectedScreenshotKey, setSelectedScreenshotKey] = useState('');

  useEffect(() => {
    if (!baselineId) return;
    let active = true;
    const setBaselineState = (state: BaselineState) =>
      setResolved({ id: baselineId, attempt: reloadKey, state });
    void window.sitepull
      .getCapture({ captureId: baselineId })
      .then((response) => {
        if (!active) return;
        if (!response.ok) {
          setBaselineState({ status: 'error', message: response.error.message });
          return;
        }
        setBaselineState({ status: 'ready', manifest: response.data });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setBaselineState({
          status: 'error',
          message:
            error instanceof Error ? error.message : 'The baseline capture could not be loaded.',
        });
      });
    return () => {
      active = false;
    };
  }, [baselineId, reloadKey]);

  const baselineManifest = baselineState.status === 'ready' ? baselineState.manifest : null;
  const comparison = useMemo(
    () => (baselineManifest ? compareCaptures(baselineManifest, manifest) : null),
    [baselineManifest, manifest],
  );
  const screenshotPairs = useMemo(
    () =>
      baselineManifest && comparison
        ? buildScreenshotPairs(baselineManifest, manifest, comparison)
        : [],
    [baselineManifest, comparison, manifest],
  );

  if (baselines.length === 0) {
    return (
      <WorkspacePanel>
        <EmptyPanel
          icon={History}
          title="No baseline capture available"
          detail="Capture this site again, or import another available capture, to compare routes, visuals, design evidence, assets, and health."
        />
      </WorkspacePanel>
    );
  }

  return (
    <div className="grid gap-5 pb-8">
      <WorkspacePanel className="flex flex-wrap items-center gap-3 px-4 py-3">
        <div className="mr-auto min-w-[220px]">
          <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-500">
            Capture comparison
          </p>
          <p className="mt-1 text-[12px] text-zinc-400">Baseline evidence → current capture</p>
        </div>
        <label className="flex min-w-[280px] max-w-full flex-col gap-1 text-[11px] text-zinc-500">
          Baseline
          <select
            value={baselineId}
            onChange={(event) => setBaselineId(event.target.value)}
            className="h-9 rounded-[8px] border border-white/[0.09] bg-[#0d0e12] px-3 text-[12px] text-zinc-250 outline-none hover:border-white/[0.14] focus:border-blue-400/45 focus:ring-2 focus:ring-blue-500/15"
          >
            {baselines.map((capture) => (
              <option key={capture.captureId} value={capture.captureId}>
                {capture.displayName?.trim() || capture.hostname} ·{' '}
                {formatCaptureDate(capture.capturedAt)}
              </option>
            ))}
          </select>
        </label>
        <div className="hidden h-9 items-center px-1 text-zinc-500 sm:flex">→</div>
        <div className="min-w-[220px] rounded-[8px] border border-blue-400/15 bg-blue-400/[0.045] px-3 py-2">
          <p className="truncate text-[11px] text-blue-100/80">{manifest.source.hostname}</p>
          <p className="mt-0.5 text-[11px] text-blue-300/45">
            Current · {formatCaptureDate(manifest.completedAt ?? manifest.startedAt)}
          </p>
        </div>
      </WorkspacePanel>

      {baselineState.status === 'loading' || baselineState.status === 'idle' ? (
        <WorkspacePanel>
          <EmptyPanel
            icon={LoaderCircle}
            title="Loading baseline evidence"
            detail="Reading the selected capture manifest from the local capture library."
          />
        </WorkspacePanel>
      ) : baselineState.status === 'error' ? (
        <WorkspacePanel className="p-5">
          <div className="flex min-h-[200px] flex-col items-center justify-center text-center">
            <AlertTriangle className="mb-3 size-5 text-amber-300/70" />
            <p className="text-[12px] font-medium text-zinc-350">Baseline could not be loaded</p>
            <p className="mt-1 max-w-[460px] text-[11px] leading-4 text-zinc-500">
              {baselineState.message}
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => setReloadKey((value) => value + 1)}
            >
              <RefreshCw className="size-3.5" /> Retry
            </Button>
          </div>
        </WorkspacePanel>
      ) : comparison && baselineManifest ? (
        <ComparisonResults
          baseline={baselineManifest}
          current={manifest}
          comparison={comparison}
          screenshotPairs={screenshotPairs}
          selectedScreenshotKey={selectedScreenshotKey}
          onSelectScreenshot={setSelectedScreenshotKey}
        />
      ) : null}
    </div>
  );
}

function ComparisonResults({
  baseline,
  current,
  comparison,
  screenshotPairs,
  selectedScreenshotKey,
  onSelectScreenshot,
}: {
  readonly baseline: CaptureManifest;
  readonly current: CaptureManifest;
  readonly comparison: CaptureComparison;
  readonly screenshotPairs: readonly ScreenshotPair[];
  readonly selectedScreenshotKey: string;
  readonly onSelectScreenshot: (key: string) => void;
}) {
  const selectedPair =
    screenshotPairs.find((pair) => pair.key === selectedScreenshotKey) ??
    screenshotPairs.find((pair) => pair.change?.kind === 'changed') ??
    screenshotPairs.find((pair) => pair.change) ??
    screenshotPairs[0];
  const provedScreenshotChanges = comparison.screenshots.filter(
    (change) => change.kind !== 'indeterminate',
  ).length;
  const indeterminateScreenshots = comparison.screenshots.filter(
    (change) => change.kind === 'indeterminate',
  ).length;
  const changedHealth = comparison.health.filter((metric) => metric.delta !== 0).length;
  const changeTotal =
    comparison.routes.length +
    provedScreenshotChanges +
    comparison.tokens.length +
    comparison.components.length +
    comparison.assets.length +
    changedHealth;

  return (
    <>
      <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
        <SummaryMetric icon={Route} label="Routes" value={comparison.routes.length} />
        <SummaryMetric
          icon={ImageIcon}
          label="Screenshots"
          value={provedScreenshotChanges}
          {...(indeterminateScreenshots > 0
            ? { warning: `${indeterminateScreenshots} uncertain` }
            : {})}
        />
        <SummaryMetric icon={Palette} label="Tokens" value={comparison.tokens.length} />
        <SummaryMetric icon={Layers3} label="Components" value={comparison.components.length} />
        <SummaryMetric icon={PackageOpen} label="Assets" value={comparison.assets.length} />
        <SummaryMetric icon={ShieldCheck} label="Health" value={changedHealth} />
      </div>

      {changeTotal === 0 ? (
        <div className="flex items-start gap-3 rounded-[10px] border border-emerald-300/15 bg-emerald-300/[0.045] px-4 py-3">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-300/70" />
          <div>
            <p className="text-[12px] font-medium text-emerald-100/80">No proven capture changes</p>
            <p className="mt-0.5 text-[11px] text-emerald-200/45">
              Routes, extracted design evidence, components, assets, and health match this baseline.
              {indeterminateScreenshots > 0
                ? ` ${indeterminateScreenshots} legacy screenshot comparisons remain indeterminate without hashes.`
                : ' Screenshot equality is content-hash verified.'}
            </p>
          </div>
        </div>
      ) : null}

      <ScreenshotComparison
        baseline={baseline}
        current={current}
        pairs={screenshotPairs}
        selected={selectedPair}
        onSelect={onSelectScreenshot}
      />

      <WorkspacePanel className="overflow-hidden">
        <div className="border-b border-white/[0.06] px-4 py-3">
          <SectionHeading
            eyebrow="Capture health"
            title="Evidence quality changes"
            aside={
              <span className="text-[11px] text-zinc-500">Lower is better for error metrics</span>
            }
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] border-collapse text-left">
            <thead className="bg-white/[0.018] text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-500">
              <tr>
                <th className="px-4 py-2.5">Metric</th>
                <th className="px-3 py-2.5 text-right">Baseline</th>
                <th className="px-3 py-2.5 text-right">Current</th>
                <th className="px-4 py-2.5 text-right">Delta</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {comparison.health.map((metric) => {
                const regression =
                  metric.delta !== 0 &&
                  (metric.lowerIsBetter ? metric.delta > 0 : metric.delta < 0);
                return (
                  <tr key={metric.key}>
                    <td className="px-4 py-2.5 text-[11px] text-zinc-450">{metric.label}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-[11px] text-zinc-500">
                      {formatCount(metric.baseline)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-[11px] text-zinc-450">
                      {formatCount(metric.current)}
                    </td>
                    <td
                      className={cn(
                        'px-4 py-2.5 text-right font-mono text-[11px]',
                        metric.delta === 0
                          ? 'text-zinc-500'
                          : regression
                            ? 'text-red-300/80'
                            : 'text-emerald-300/75',
                      )}
                    >
                      {metric.delta > 0 ? '+' : ''}
                      {metric.delta}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </WorkspacePanel>

      <div className="grid gap-5 xl:grid-cols-2">
        <ChangeSection icon={Route} title="Route and status changes" changes={comparison.routes}>
          {(change) => <RouteChangeRow change={change} />}
        </ChangeSection>
        <ChangeSection icon={Palette} title="Token changes" changes={comparison.tokens}>
          {(change) => <TokenChangeRow change={change} />}
        </ChangeSection>
        <ChangeSection icon={Layers3} title="Component changes" changes={comparison.components}>
          {(change) => <ComponentChangeRow change={change} />}
        </ChangeSection>
        <ChangeSection icon={PackageOpen} title="Asset changes" changes={comparison.assets}>
          {(change) => <AssetChangeRow change={change} />}
        </ChangeSection>
      </div>
    </>
  );
}

function ScreenshotComparison({
  baseline,
  current,
  pairs,
  selected,
  onSelect,
}: {
  readonly baseline: CaptureManifest;
  readonly current: CaptureManifest;
  readonly pairs: readonly ScreenshotPair[];
  readonly selected: ScreenshotPair | undefined;
  readonly onSelect: (key: string) => void;
}) {
  return (
    <WorkspacePanel className="overflow-hidden">
      <div className="flex flex-wrap items-end gap-3 border-b border-white/[0.06] px-4 py-3">
        <div className="mr-auto">
          <SectionHeading eyebrow="Visual evidence" title="Screenshot comparison" />
        </div>
        {pairs.length > 0 ? (
          <label className="flex min-w-[300px] max-w-full flex-col gap-1 text-[10px] uppercase tracking-[0.08em] text-zinc-500">
            Route, viewport, framing
            <select
              value={selected?.key ?? ''}
              onChange={(event) => onSelect(event.target.value)}
              className="h-8 rounded-[7px] border border-white/[0.08] bg-[#0d0e12] px-2.5 font-mono text-[11px] normal-case tracking-normal text-zinc-350 outline-none focus:border-blue-400/40"
            >
              {pairs.map((pair) => (
                <option key={pair.key} value={pair.key}>
                  {pair.route} · {pair.viewport} · {pair.framing}
                  {pair.change ? ` · ${pair.change.kind}` : ' · hash verified'}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {!selected ? (
        <EmptyPanel
          icon={ImageIcon}
          title="No screenshots to compare"
          detail="Neither capture contains screenshot records for these routes."
        />
      ) : (
        <div>
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.05] bg-white/[0.012] px-4 py-2">
            <ChangeBadge kind={selected.change?.kind ?? 'unchanged'} />
            <p className="font-mono text-[11px] text-zinc-450">
              {selected.route} · {selected.viewport} · {selected.framing}
            </p>
            <p className="ml-auto text-[11px] text-zinc-500">
              {selected.change?.reason ?? 'Matching SHA-256 identities and viewport metadata.'}
            </p>
          </div>
          <div className="grid gap-px bg-white/[0.06] lg:grid-cols-2">
            <ScreenshotSidePanel label="Baseline" manifest={baseline} side={selected.baseline} />
            <ScreenshotSidePanel label="Current" manifest={current} side={selected.current} />
          </div>
        </div>
      )}
    </WorkspacePanel>
  );
}

function ScreenshotSidePanel({
  label,
  manifest,
  side,
}: {
  readonly label: string;
  readonly manifest: CaptureManifest;
  readonly side: ScreenshotSide | null;
}) {
  return (
    <div className="min-w-0 bg-[#0b0c0f]">
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.05] px-3 py-2">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-500">
            {label}
          </p>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            {formatCaptureDate(manifest.completedAt ?? manifest.startedAt)}
          </p>
        </div>
        {side ? (
          <div className="text-right font-mono text-[11px] text-zinc-500">
            <p>{side.byteSize === null ? 'size unreported' : formatBytes(side.byteSize)}</p>
            <p className="mt-0.5">
              {side.sha256 ? `${side.sha256.slice(0, 10)}…` : 'no image hash'}
            </p>
          </div>
        ) : null}
      </div>
      {side ? (
        <div className="p-3">
          <ArtifactImage
            src={captureFileUrl(side.captureId, side.path)}
            alt={`${label} capture screenshot`}
            scrollable
            frameClassName="h-[min(58vh,560px)] rounded-[7px] border border-white/[0.08] bg-white"
            className="h-auto object-contain object-top"
          />
        </div>
      ) : (
        <div className="grid h-[min(58vh,560px)] min-h-[300px] place-items-center p-6 text-center">
          <div>
            <ImageIcon className="mx-auto mb-2 size-4 text-zinc-500" />
            <p className="text-[11px] text-zinc-500">Screenshot absent in this capture</p>
          </div>
        </div>
      )}
    </div>
  );
}

function SummaryMetric({
  icon: Icon,
  label,
  value,
  warning,
}: {
  readonly icon: typeof Route;
  readonly label: string;
  readonly value: number;
  readonly warning?: string;
}) {
  return (
    <WorkspacePanel className="flex items-center gap-3 px-3 py-3">
      <div className="grid size-8 shrink-0 place-items-center rounded-[8px] border border-white/[0.06] bg-white/[0.03]">
        <Icon className="size-3.5 text-zinc-450" />
      </div>
      <div className="min-w-0">
        <p className="text-[16px] font-semibold tabular-nums tracking-[-0.03em] text-zinc-200">
          {formatCount(value)}
        </p>
        <p className="text-[10px] uppercase tracking-[0.08em] text-zinc-500">{label}</p>
        {warning ? <p className="mt-0.5 text-[11px] text-amber-300/60">{warning}</p> : null}
      </div>
    </WorkspacePanel>
  );
}

function ChangeSection<T extends { readonly key: string }>({
  icon: Icon,
  title,
  changes,
  children,
}: {
  readonly icon: typeof Route;
  readonly title: string;
  readonly changes: readonly T[];
  readonly children: (change: T) => React.ReactNode;
}) {
  const shown = changes.slice(0, 100);
  return (
    <WorkspacePanel className="overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-4 py-3">
        <h2 className="flex items-center gap-2 text-[12px] font-medium text-zinc-350">
          <Icon className="size-3.5 text-zinc-500" /> {title}
        </h2>
        <span className="font-mono text-[11px] text-zinc-500">{formatCount(changes.length)}</span>
      </div>
      {shown.length > 0 ? (
        <div className="divide-y divide-white/[0.05]">{shown.map(children)}</div>
      ) : (
        <div className="px-4 py-8 text-center text-[11px] text-zinc-500">
          No changes in this evidence category.
        </div>
      )}
      {changes.length > shown.length ? (
        <p className="border-t border-white/[0.05] px-4 py-2 text-[11px] text-zinc-500">
          Showing the first {shown.length} of {formatCount(changes.length)} changes.
        </p>
      ) : null}
    </WorkspacePanel>
  );
}

function RouteChangeRow({ change }: { readonly change: RouteChange }) {
  return (
    <div key={change.key} className="px-4 py-3">
      <div className="flex items-center gap-2">
        <ChangeBadge kind={change.kind} />
        <p className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-350">
          {change.route}
        </p>
      </div>
      <p className="mt-1.5 text-[11px] text-zinc-500">
        {routeState(change.baseline)} → {routeState(change.current)}
      </p>
      {change.baseline?.title !== change.current?.title ? (
        <p className="mt-1 truncate text-[11px] text-zinc-500">
          {change.baseline?.title ?? '—'} → {change.current?.title ?? '—'}
        </p>
      ) : null}
    </div>
  );
}

function TokenChangeRow({ change }: { readonly change: TokenChange }) {
  return (
    <div key={change.key} className="px-4 py-3">
      <div className="flex items-center gap-2">
        <ChangeBadge kind={change.kind} />
        <span className="rounded border border-white/[0.06] px-1 py-0.5 text-[11px] text-zinc-500">
          {change.category}
        </span>
        <p className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-350">
          {change.label}
        </p>
      </div>
      <DiffValues baseline={change.baseline} current={change.current} />
    </div>
  );
}

function ComponentChangeRow({ change }: { readonly change: ComponentChange }) {
  return (
    <div key={change.key} className="px-4 py-3">
      <div className="flex items-center gap-2">
        <ChangeBadge kind={change.kind} />
        <p className="min-w-0 flex-1 truncate text-[11px] font-medium text-zinc-350">
          {change.label}
        </p>
      </div>
      <p className="mt-1.5 text-[11px] text-zinc-500">
        {change.baseline ? `${change.baseline.occurrences} uses` : 'Absent'} →{' '}
        {change.current ? `${change.current.occurrences} uses` : 'Absent'}
      </p>
    </div>
  );
}

function AssetChangeRow({ change }: { readonly change: AssetChange }) {
  return (
    <div key={change.key} className="px-4 py-3">
      <div className="flex items-center gap-2">
        <ChangeBadge kind={change.kind} />
        <p className="min-w-0 flex-1 truncate text-[11px] text-zinc-350" title={change.label}>
          {change.label}
        </p>
      </div>
      <p className="mt-1.5 font-mono text-[11px] text-zinc-500">
        {assetState(change.baseline)} → {assetState(change.current)}
      </p>
    </div>
  );
}

function DiffValues({
  baseline,
  current,
}: {
  readonly baseline: string | null;
  readonly current: string | null;
}) {
  return (
    <div className="mt-2 grid grid-cols-[minmax(0,1fr)_12px_minmax(0,1fr)] items-start gap-1 font-mono text-[11px]">
      <p className="break-words text-zinc-500">{baseline ?? 'Absent'}</p>
      <span className="text-center text-zinc-800">→</span>
      <p className="break-words text-zinc-450">{current ?? 'Absent'}</p>
    </div>
  );
}

function ChangeBadge({ kind }: { readonly kind: ChangeKind | ScreenshotChangeKind | 'unchanged' }) {
  return (
    <span
      className={cn(
        'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em]',
        kind === 'added'
          ? 'bg-emerald-300/[0.09] text-emerald-200/70'
          : kind === 'removed'
            ? 'bg-red-300/[0.09] text-red-200/70'
            : kind === 'changed'
              ? 'bg-blue-300/[0.1] text-blue-200/75'
              : kind === 'indeterminate'
                ? 'bg-amber-300/[0.1] text-amber-200/75'
                : 'bg-white/[0.045] text-zinc-500',
      )}
    >
      {kind === 'indeterminate' ? 'metadata only' : kind}
    </span>
  );
}

function buildScreenshotPairs(
  baseline: CaptureManifest,
  current: CaptureManifest,
  comparison: CaptureComparison,
): ScreenshotPair[] {
  const baselineScreenshots = flattenScreenshots(baseline);
  const currentScreenshots = flattenScreenshots(current);
  const changes = new Map(comparison.screenshots.map((change) => [change.key, change]));
  return [...new Set([...baselineScreenshots.keys(), ...currentScreenshots.keys()])]
    .sort()
    .map((key) => {
      const baselineSide = baselineScreenshots.get(key) ?? null;
      const currentSide = currentScreenshots.get(key) ?? null;
      const change = changes.get(key) ?? null;
      const [route = '', viewport = '', framing = 'viewport'] = key.split('\u0000');
      return {
        key,
        route,
        viewport,
        framing: framing === 'full-page' ? 'full-page' : 'viewport',
        baseline: baselineSide,
        current: currentSide,
        change,
      };
    });
}

function flattenScreenshots(manifest: CaptureManifest): Map<string, ScreenshotSide> {
  const result = new Map<string, ScreenshotSide>();
  for (const page of manifest.pages) {
    for (const screenshot of page.screenshots) {
      for (const item of [
        {
          framing: 'viewport' as const,
          path: screenshot.viewportPath,
          byteSize: screenshot.viewportByteSize ?? null,
          sha256: screenshot.viewportSha256 ?? null,
        },
        {
          framing: 'full-page' as const,
          path: screenshot.fullPagePath,
          byteSize: screenshot.fullPageByteSize ?? null,
          sha256: screenshot.fullPageSha256 ?? null,
        },
      ]) {
        result.set(screenshotComparisonKey(page.route, screenshot.viewport.name, item.framing), {
          captureId: manifest.captureId,
          path: item.path,
          byteSize: item.byteSize,
          sha256: item.sha256,
        });
      }
    }
  }
  return result;
}

function routeState(page: RouteChange['baseline']): string {
  if (!page) return 'Absent';
  return `${page.status}${page.httpStatus === null ? '' : ` · HTTP ${page.httpStatus}`}`;
}

function assetState(asset: AssetChange['baseline']): string {
  if (!asset) return 'Absent';
  return `${asset.kind} · ${asset.captured ? 'captured' : 'unavailable'} · ${formatBytes(asset.byteSize ?? 0)}`;
}

function formatCaptureDate(isoDate: string): string {
  const date = new Date(isoDate);
  return Number.isNaN(date.getTime()) ? isoDate : date.toLocaleString();
}
