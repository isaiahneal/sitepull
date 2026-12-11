import type { CaptureManifest, ScreenshotManifest } from '@sitepull/contracts';
import {
  AlertTriangle,
  Box,
  Braces,
  CheckCircle2,
  FileArchive,
  Globe2,
  Layers3,
  Type,
} from 'lucide-react';

import { captureHealthSummary } from '../../lib/capture-health.js';
import { captureFileUrl, formatBytes, formatCount, safeCssColor } from '../../lib/utils.js';
import { ArtifactImage, ConfidenceBar, SectionHeading, WorkspacePanel } from './shared.js';

export function OverviewTab({ manifest }: { readonly manifest: CaptureManifest }) {
  const page = manifest.pages.find((entry) => entry.status === 'captured') ?? manifest.pages[0];
  const primaryScreenshot =
    page?.screenshots.find((shot) => shot.viewport.name === 'desktop') ?? page?.screenshots[0];
  const secondaryScreenshot =
    page?.screenshots.find(
      (shot) => shot.viewport.name === 'mobile' && shot !== primaryScreenshot,
    ) ?? page?.screenshots.find((shot) => shot !== primaryScreenshot);
  const topColors = manifest.design.colors.slice(0, 8);
  const topTypography = manifest.design.typography.slice(0, 4);
  const components = manifest.design.components.slice(0, 5);
  const routes = manifest.pages.slice(0, 10);
  const health = captureHealthSummary(manifest);

  return (
    <div className="grid gap-5 pb-8">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <SummaryMetric
          icon={Globe2}
          value={formatCount(manifest.summary.counts.pages)}
          label="Pages"
        />
        <SummaryMetric
          icon={Box}
          value={formatCount(manifest.summary.counts.assets)}
          label="Assets"
        />
        <SummaryMetric
          icon={Layers3}
          value={formatCount(manifest.summary.counts.components)}
          label="Components"
        />
        <SummaryMetric
          icon={Braces}
          value={formatCount(manifest.summary.counts.elements)}
          label="Elements"
        />
        <SummaryMetric
          icon={FileArchive}
          value={
            manifest.summary.aiPack ? formatBytes(manifest.summary.aiPack.estimatedBytes) : '—'
          }
          label="AI Pack"
          className="col-span-2 lg:col-span-1"
        />
      </div>

      <WorkspacePanel className="p-4">
        <SectionHeading
          eyebrow="Evidence health"
          title={
            health.status === 'complete' ? 'Capture is internally complete' : 'Review capture gaps'
          }
          aside={
            <span
              className={
                health.status === 'complete'
                  ? 'inline-flex items-center gap-1.5 text-[11px] text-emerald-400/70'
                  : 'inline-flex items-center gap-1.5 text-[11px] text-amber-300/75'
              }
            >
              {health.status === 'complete' ? (
                <CheckCircle2 className="size-3.5" />
              ) : (
                <AlertTriangle className="size-3.5" />
              )}
              {health.status === 'complete' ? 'No recorded gaps' : 'Partial evidence'}
            </span>
          }
        />
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <HealthMetric
            value={`${health.capturedPages} / ${health.attemptedPages}`}
            label="Pages captured"
            warning={health.failedPages > 0}
          />
          <HealthMetric
            value={`${health.capturedResources} / ${health.totalResources}`}
            label="Resources captured"
            warning={health.unavailableResources > 0 || health.httpErrorResources > 0}
          />
          <HealthMetric value={String(health.recoveredPages)} label="Pages recovered by retry" />
          <HealthMetric value={String(health.boundedUrlDecisions)} label="Bounded URL decisions" />
          <HealthMetric
            value={String(health.truncatedElementPages)}
            label="Pages at element limit"
            warning={health.truncatedElementPages > 0}
          />
          <HealthMetric
            value={String(health.inaccessibleStylesheets)}
            label="Stylesheets opaque"
            warning={health.inaccessibleStylesheets > 0}
          />
          <HealthMetric
            value={String(health.httpErrorResources)}
            label="Resource HTTP errors"
            warning={health.httpErrorResources > 0}
          />
        </div>
        {health.status === 'review' ? (
          <div className="mt-3 rounded-[8px] border border-amber-300/[0.1] bg-amber-300/[0.035] px-3 py-2 text-[11px] leading-5 text-amber-100/55">
            {health.failedPages > 0 ? (
              <p>
                Failed routes: <span className="font-mono">{health.failedRoutes.join(', ')}</span>
              </p>
            ) : null}
            {health.unavailableResources > 0 ? (
              <p>
                {health.unavailableResources} resource
                {health.unavailableResources === 1 ? ' was' : 's were'} unavailable or excluded by a
                safety limit. Inspect Assets and Logs before treating this pack as complete.
              </p>
            ) : null}
            {health.httpErrorResources > 0 ? (
              <p>
                {health.httpErrorResources} resource
                {health.httpErrorResources === 1 ? ' returned' : 's returned'} HTTP error status
                {health.httpErrorResources === 1 ? '' : 'es'}; saved error bodies are not valid
                design evidence. Examples:{' '}
                <span className="font-mono">
                  {health.httpErrorResourceUrls.slice(0, 3).join(', ')}
                </span>
                .
              </p>
            ) : null}
            {health.unreportedExtractionPages > 0 ? (
              <p>
                Element-limit or stylesheet-access telemetry is unavailable for{' '}
                {health.unreportedExtractionPages} legacy page record
                {health.unreportedExtractionPages === 1 ? '' : 's'}:{' '}
                <span className="font-mono">{health.unreportedExtractionRoutes.join(', ')}</span>.
                Recapture those routes before treating their extraction evidence as complete.
              </p>
            ) : null}
            {health.truncatedElementPages > 0 ? (
              <p>
                The visible-element inventory reached the configured{' '}
                {formatCount(manifest.config.maxElementsPerPage)}-element per-page limit on{' '}
                {health.truncatedElementPages} page
                {health.truncatedElementPages === 1 ? '' : 's'}:{' '}
                <span className="font-mono">{health.truncatedElementRoutes.join(', ')}</span>.
                Elements beyond that bound are not represented in the element or design evidence.
              </p>
            ) : null}
            {health.inaccessibleStylesheets > 0 ? (
              <p>
                {health.inaccessibleStylesheets} stylesheet rule list
                {health.inaccessibleStylesheets === 1 ? ' was' : 's were'} inaccessible across{' '}
                {health.inaccessibleStylesheetPages} page
                {health.inaccessibleStylesheetPages === 1 ? '' : 's'}:{' '}
                <span className="font-mono">{health.inaccessibleStylesheetRoutes.join(', ')}</span>.
                Computed styles for captured elements remain available, but CSS variables and media
                rules may be incomplete.
              </p>
            ) : null}
          </div>
        ) : (
          <p className="mt-3 text-[11px] leading-5 text-zinc-500">
            Sitepull recorded no failed pages, unavailable or HTTP-error resources, truncated
            visible-element inventories, or inaccessible stylesheet rule lists. URL skips still
            reflect the configured depth, origin, duplicate, and page-count boundaries.
          </p>
        )}
      </WorkspacePanel>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(280px,.55fr)]">
        <WorkspacePanel className="overflow-hidden">
          <div className="border-b border-white/[0.06] px-4 py-3">
            <SectionHeading
              eyebrow={page?.route ?? '/'}
              title="Responsive capture"
              aside={<span className="text-[11px] text-zinc-500">Viewport</span>}
            />
          </div>
          <div className="grid min-h-[390px] gap-px bg-white/[0.06] sm:grid-cols-[minmax(0,1fr)_200px]">
            <ScreenshotPreview
              captureId={manifest.captureId}
              screenshot={primaryScreenshot}
              label={viewportLabel(primaryScreenshot, 'Primary')}
              route={page?.route ?? '/'}
            />
            <ScreenshotPreview
              captureId={manifest.captureId}
              screenshot={secondaryScreenshot}
              label={viewportLabel(secondaryScreenshot, 'Additional viewport')}
              route={page?.route ?? '/'}
            />
          </div>
        </WorkspacePanel>

        <div className="grid content-start gap-5">
          <WorkspacePanel className="p-4">
            <SectionHeading
              eyebrow="Extracted"
              title="Dominant palette"
              aside={
                <span className="text-[11px] text-zinc-500">
                  {manifest.design.colors.length} colors
                </span>
              }
            />
            <div className="mt-4 grid grid-cols-4 gap-2">
              {topColors.map((color) => (
                <div
                  key={color.normalizedValue}
                  title={`${color.normalizedValue} · ${color.occurrences} uses`}
                >
                  <div
                    className="aspect-square rounded-[7px] border border-white/[0.1] shadow-[inset_0_0_0_1px_rgba(0,0,0,.14)]"
                    style={{ backgroundColor: safeCssColor(color.normalizedValue) }}
                  />
                  <p className="mt-1 truncate font-mono text-[11px] text-zinc-500">
                    {color.normalizedValue}
                  </p>
                </div>
              ))}
            </div>
          </WorkspacePanel>

          <WorkspacePanel className="p-4">
            <SectionHeading
              eyebrow="Routes"
              title="Captured pages"
              aside={<span className="text-[11px] text-zinc-500">{manifest.pages.length}</span>}
            />
            <div className="mt-3 space-y-0.5">
              {routes.map((route) => (
                <div
                  key={route.id}
                  className="flex items-center gap-2 rounded-md px-1.5 py-1.5 text-[11px] hover:bg-white/[0.03]"
                >
                  <span
                    aria-hidden="true"
                    className={
                      route.status === 'captured'
                        ? 'size-1.5 rounded-full bg-emerald-400/60'
                        : route.status === 'failed'
                          ? 'size-1.5 rounded-full bg-red-400/70'
                          : 'size-1.5 rounded-full bg-zinc-600'
                    }
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-zinc-400">
                    {route.route}
                  </span>
                  <span
                    className={
                      route.status === 'captured'
                        ? 'capitalize text-emerald-400/55'
                        : route.status === 'failed'
                          ? 'capitalize text-red-400/65'
                          : 'capitalize text-zinc-500'
                    }
                  >
                    {route.status}
                  </span>
                  <span className="text-zinc-500">{formatBytes(route.metrics.byteSize, true)}</span>
                </div>
              ))}
              {manifest.pages.length > routes.length ? (
                <p className="px-1.5 pt-1 text-[11px] text-zinc-500">
                  +{manifest.pages.length - routes.length} more routes
                </p>
              ) : null}
            </div>
          </WorkspacePanel>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <WorkspacePanel className="p-4">
          <SectionHeading
            eyebrow="Typography"
            title="Repeated type treatments"
            aside={<Type className="size-3.5 text-zinc-500" />}
          />
          <div className="mt-4 divide-y divide-white/[0.055]">
            {topTypography.map((token, index) => (
              <div
                key={`${token.fontFamily}-${token.fontSize}-${token.fontWeight}`}
                className="grid grid-cols-[minmax(0,1fr)_90px] items-center gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <p
                    className="truncate text-zinc-200"
                    style={{
                      fontFamily: token.fontFamily,
                      fontSize: `${Math.min(Number.parseFloat(token.fontSize) || 14, 24)}px`,
                      fontWeight: token.fontWeight,
                    }}
                  >
                    {token.inferredRole ?? `Style ${index + 1}`}
                  </p>
                  <p className="mt-1 truncate text-[11px] text-zinc-500">{token.fontFamily}</p>
                </div>
                <div className="text-right font-mono text-[11px] leading-4 text-zinc-500">
                  <div>
                    {token.fontSize} / {token.lineHeight}
                  </div>
                  <div>weight {token.fontWeight}</div>
                </div>
              </div>
            ))}
          </div>
        </WorkspacePanel>

        <WorkspacePanel className="p-4">
          <SectionHeading
            eyebrow="Inferred"
            title="Top component candidates"
            aside={<span className="text-[11px] text-zinc-500">Deterministic</span>}
          />
          <div className="mt-3 space-y-1">
            {components.map((component) => (
              <div
                key={component.signature}
                className="rounded-[8px] border border-transparent px-2 py-2 hover:border-white/[0.06] hover:bg-white/[0.025]"
              >
                <div className="mb-1.5 flex items-center justify-between gap-3">
                  <span className="text-[12px] font-medium text-zinc-300">
                    {component.suggestedName}
                  </span>
                  <span className="text-[11px] text-zinc-500">
                    {component.occurrences} occurrences
                  </span>
                </div>
                <ConfidenceBar confidence={component.confidence} />
              </div>
            ))}
          </div>
        </WorkspacePanel>
      </div>
    </div>
  );
}

function HealthMetric({
  value,
  label,
  warning = false,
}: {
  readonly value: string;
  readonly label: string;
  readonly warning?: boolean;
}) {
  return (
    <div className="rounded-[8px] border border-white/[0.055] bg-black/10 px-3 py-2.5">
      <p
        className={
          warning
            ? 'text-[14px] font-medium text-amber-200/80'
            : 'text-[14px] font-medium text-zinc-300'
        }
      >
        {value}
      </p>
      <p className="mt-0.5 text-[10px] uppercase tracking-[0.08em] text-zinc-500">{label}</p>
    </div>
  );
}

function SummaryMetric({
  icon: Icon,
  value,
  label,
  className,
}: {
  readonly icon: typeof Globe2;
  readonly value: string;
  readonly label: string;
  readonly className?: string;
}) {
  return (
    <WorkspacePanel className={`px-3 py-3 ${className ?? ''}`}>
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-500">
        <Icon className="size-3" /> {label}
      </div>
      <p className="mt-1.5 text-[15px] font-medium tracking-[-0.025em] text-zinc-200 tabular-nums">
        {value}
      </p>
    </WorkspacePanel>
  );
}

function ScreenshotPreview({
  captureId,
  screenshot,
  label,
  route,
}: {
  readonly captureId: string;
  readonly screenshot: ScreenshotManifest | undefined;
  readonly label: string;
  readonly route: string;
}) {
  return (
    <div className="relative min-h-[360px] bg-[#0c0d10] p-3">
      <div className="absolute left-5 top-5 z-10 rounded-md border border-black/30 bg-black/70 px-2 py-1 text-[11px] font-medium text-zinc-300 backdrop-blur-md">
        {label}
      </div>
      {screenshot ? (
        <ArtifactImage
          src={captureFileUrl(captureId, screenshot.viewportPath)}
          alt={`${label} screenshot of ${route}`}
          frameClassName="h-full min-h-[360px] rounded-[8px] border border-white/[0.08] shadow-[0_14px_40px_rgba(0,0,0,.28)]"
          className="object-cover object-top"
        />
      ) : (
        <div className="grid h-full min-h-[360px] place-items-center rounded-[8px] border border-dashed border-white/[0.08] text-[11px] text-zinc-500">
          Viewport was not captured
        </div>
      )}
    </div>
  );
}

function viewportLabel(screenshot: ScreenshotManifest | undefined, fallback: string): string {
  const name = screenshot?.viewport.name;
  return name ? `${name.charAt(0).toUpperCase()}${name.slice(1)}` : fallback;
}
