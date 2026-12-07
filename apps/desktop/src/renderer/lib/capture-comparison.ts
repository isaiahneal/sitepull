import type {
  CaptureManifest,
  ComponentCandidate,
  PageManifest,
  ResourceManifestEntry,
  ScreenshotManifest,
} from '@sitepull/contracts';

import { captureHealthSummary } from './capture-health.js';

export type ChangeKind = 'added' | 'removed' | 'changed';
export type ScreenshotChangeKind = ChangeKind | 'indeterminate';

export interface RouteChange {
  readonly key: string;
  readonly kind: ChangeKind;
  readonly route: string;
  readonly baseline: PageManifest | null;
  readonly current: PageManifest | null;
}

export interface ScreenshotSide {
  readonly captureId: string;
  readonly path: string;
  readonly byteSize: number | null;
  readonly sha256: string | null;
}

export interface ScreenshotChange {
  readonly key: string;
  readonly kind: ScreenshotChangeKind;
  readonly route: string;
  readonly viewport: string;
  readonly framing: 'viewport' | 'full-page';
  readonly baseline: ScreenshotSide | null;
  readonly current: ScreenshotSide | null;
  readonly comparisonMethod: 'hash' | 'metadata-only';
  readonly reason: string;
}

export interface TokenChange {
  readonly key: string;
  readonly kind: ChangeKind;
  readonly category: string;
  readonly label: string;
  readonly baseline: string | null;
  readonly current: string | null;
}

export interface ComponentChange {
  readonly key: string;
  readonly kind: ChangeKind;
  readonly label: string;
  readonly baseline: ComponentCandidate | null;
  readonly current: ComponentCandidate | null;
}

export interface AssetChange {
  readonly key: string;
  readonly kind: ChangeKind;
  readonly label: string;
  readonly baseline: ResourceManifestEntry | null;
  readonly current: ResourceManifestEntry | null;
}

export interface HealthMetricChange {
  readonly key: string;
  readonly label: string;
  readonly baseline: number;
  readonly current: number;
  readonly delta: number;
  readonly lowerIsBetter: boolean;
}

export interface CaptureComparison {
  readonly routes: readonly RouteChange[];
  readonly screenshots: readonly ScreenshotChange[];
  readonly tokens: readonly TokenChange[];
  readonly components: readonly ComponentChange[];
  readonly assets: readonly AssetChange[];
  readonly health: readonly HealthMetricChange[];
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function compareMaps<T, Change>(
  baseline: ReadonlyMap<string, T>,
  current: ReadonlyMap<string, T>,
  changed: (key: string, before: T, after: T) => Change | null,
  added: (key: string, after: T) => Change,
  removed: (key: string, before: T) => Change,
): Change[] {
  const changes: Change[] = [];
  const keys = [...new Set([...baseline.keys(), ...current.keys()])].sort();
  for (const key of keys) {
    const before = baseline.get(key);
    const after = current.get(key);
    if (before === undefined && after !== undefined) changes.push(added(key, after));
    else if (before !== undefined && after === undefined) changes.push(removed(key, before));
    else if (before !== undefined && after !== undefined) {
      const change = changed(key, before, after);
      if (change !== null) changes.push(change);
    }
  }
  return changes;
}

function routeChanges(baseline: CaptureManifest, current: CaptureManifest): RouteChange[] {
  return compareMaps<PageManifest, RouteChange>(
    new Map(baseline.pages.map((page) => [page.route, page])),
    new Map(current.pages.map((page) => [page.route, page])),
    (key, before, after) =>
      before.status !== after.status ||
      before.httpStatus !== after.httpStatus ||
      before.title !== after.title ||
      before.canonicalUrl !== after.canonicalUrl
        ? { key, kind: 'changed', route: key, baseline: before, current: after }
        : null,
    (key, after) => ({ key, kind: 'added', route: key, baseline: null, current: after }),
    (key, before) => ({ key, kind: 'removed', route: key, baseline: before, current: null }),
  );
}

interface FlatScreenshot {
  captureId: string;
  route: string;
  viewport: string;
  framing: 'viewport' | 'full-page';
  path: string;
  byteSize: number | null;
  sha256: string | null;
  viewportRecord: ScreenshotManifest;
}

export function screenshotComparisonKey(
  route: string,
  viewport: string,
  framing: 'viewport' | 'full-page',
): string {
  return `${route}\u0000${viewport}\u0000${framing}`;
}

function screenshots(manifest: CaptureManifest): Map<string, FlatScreenshot> {
  const result = new Map<string, FlatScreenshot>();
  for (const page of manifest.pages) {
    for (const screenshot of page.screenshots) {
      const pairs = [
        [
          'viewport',
          screenshot.viewportPath,
          screenshot.viewportByteSize ?? null,
          screenshot.viewportSha256 ?? null,
        ] as const,
        [
          'full-page',
          screenshot.fullPagePath,
          screenshot.fullPageByteSize ?? null,
          screenshot.fullPageSha256 ?? null,
        ] as const,
      ];
      for (const [framing, path, byteSize, sha256] of pairs) {
        const key = screenshotComparisonKey(page.route, screenshot.viewport.name, framing);
        result.set(key, {
          captureId: manifest.captureId,
          route: page.route,
          viewport: screenshot.viewport.name,
          framing,
          path,
          byteSize,
          sha256,
          viewportRecord: screenshot,
        });
      }
    }
  }
  return result;
}

function screenshotSide(record: FlatScreenshot): ScreenshotSide {
  return {
    captureId: record.captureId,
    path: record.path,
    byteSize: record.byteSize,
    sha256: record.sha256,
  };
}

function screenshotChanges(
  baseline: CaptureManifest,
  current: CaptureManifest,
): ScreenshotChange[] {
  return compareMaps<FlatScreenshot, ScreenshotChange>(
    screenshots(baseline),
    screenshots(current),
    (key, before, after) => {
      const metadataChanged =
        before.byteSize !== after.byteSize ||
        !sameJson(before.viewportRecord.viewport, after.viewportRecord.viewport);
      const hashesAvailable = before.sha256 !== null && after.sha256 !== null;
      if (hashesAvailable && before.sha256 === after.sha256 && !metadataChanged) return null;
      if (hashesAvailable || metadataChanged) {
        return {
          key,
          kind: 'changed',
          route: after.route,
          viewport: after.viewport,
          framing: after.framing,
          baseline: screenshotSide(before),
          current: screenshotSide(after),
          comparisonMethod: hashesAvailable ? 'hash' : 'metadata-only',
          reason: hashesAvailable
            ? before.sha256 === after.sha256
              ? 'Viewport metadata changed; image content hash is unchanged.'
              : 'Image content hashes differ.'
            : 'Legacy screenshot metadata differs; image hashes are unavailable.',
        };
      }
      return {
        key,
        kind: 'indeterminate',
        route: after.route,
        viewport: after.viewport,
        framing: after.framing,
        baseline: screenshotSide(before),
        current: screenshotSide(after),
        comparisonMethod: 'metadata-only',
        reason: 'Metadata matches, but one or both legacy screenshots lack a content hash.',
      };
    },
    (key, after) => ({
      key,
      kind: 'added',
      route: after.route,
      viewport: after.viewport,
      framing: after.framing,
      baseline: null,
      current: screenshotSide(after),
      comparisonMethod: after.sha256 === null ? 'metadata-only' : 'hash',
      reason: 'Screenshot exists only in the current capture.',
    }),
    (key, before) => ({
      key,
      kind: 'removed',
      route: before.route,
      viewport: before.viewport,
      framing: before.framing,
      baseline: screenshotSide(before),
      current: null,
      comparisonMethod: before.sha256 === null ? 'metadata-only' : 'hash',
      reason: 'Screenshot exists only in the baseline capture.',
    }),
  );
}

interface TokenRecord {
  category: string;
  label: string;
  summary: string;
}

function designTokens(manifest: CaptureManifest): Map<string, TokenRecord> {
  const result = new Map<string, TokenRecord>();
  const add = (category: string, key: string, label: string, summary: string): void => {
    result.set(`${category}\u0000${key}`, { category, label, summary });
  };
  for (const token of manifest.design.colors) {
    add(
      'Color',
      token.normalizedValue,
      token.normalizedValue,
      `${token.occurrences} uses · ${token.inferredRole ?? 'unassigned'}`,
    );
  }
  for (const token of manifest.design.typography) {
    const key = [
      token.fontFamily,
      token.fontSize,
      token.fontWeight,
      token.lineHeight,
      token.letterSpacing,
    ].join('\u0001');
    add(
      'Typography',
      key,
      `${token.fontSize} ${token.fontFamily}`,
      `${token.occurrences} uses · ${token.inferredRole ?? 'unassigned'}`,
    );
  }
  for (const [category, tokens] of [
    ['Spacing', manifest.design.spacing],
    ['Radius', manifest.design.radii],
  ] as const) {
    for (const token of tokens) {
      add(
        category,
        token.value,
        token.value,
        `${token.occurrences} uses · ${token.contexts.join(', ')}`,
      );
    }
  }
  for (const token of manifest.design.shadows) {
    add('Shadow', token.value, token.value, `${token.occurrences} uses`);
  }
  for (const token of manifest.design.borders) {
    add('Border', token.value, token.value, `${token.occurrences} uses`);
  }
  for (const token of manifest.design.breakpoints) {
    add(
      'Breakpoint',
      token.mediaQuery,
      token.mediaQuery,
      `${token.occurrences} stylesheet occurrences`,
    );
  }
  for (const token of manifest.design.cssVariables) {
    add('CSS variable', token.name, token.name, token.values.join(', '));
  }
  return result;
}

function tokenChanges(baseline: CaptureManifest, current: CaptureManifest): TokenChange[] {
  return compareMaps<TokenRecord, TokenChange>(
    designTokens(baseline),
    designTokens(current),
    (key, before, after) =>
      before.summary !== after.summary
        ? {
            key,
            kind: 'changed',
            category: after.category,
            label: after.label,
            baseline: before.summary,
            current: after.summary,
          }
        : null,
    (key, after) => ({
      key,
      kind: 'added',
      category: after.category,
      label: after.label,
      baseline: null,
      current: after.summary,
    }),
    (key, before) => ({
      key,
      kind: 'removed',
      category: before.category,
      label: before.label,
      baseline: before.summary,
      current: null,
    }),
  );
}

function componentChanges(baseline: CaptureManifest, current: CaptureManifest): ComponentChange[] {
  return compareMaps<ComponentCandidate, ComponentChange>(
    new Map(baseline.design.components.map((component) => [component.signature, component])),
    new Map(current.design.components.map((component) => [component.signature, component])),
    (key, before, after) =>
      before.suggestedName !== after.suggestedName ||
      before.occurrences !== after.occurrences ||
      before.confidence !== after.confidence ||
      !sameJson(before.routes, after.routes) ||
      !sameJson(before.styleSummary, after.styleSummary)
        ? {
            key,
            kind: 'changed',
            label: after.suggestedName,
            baseline: before,
            current: after,
          }
        : null,
    (key, after) => ({
      key,
      kind: 'added',
      label: after.suggestedName,
      baseline: null,
      current: after,
    }),
    (key, before) => ({
      key,
      kind: 'removed',
      label: before.suggestedName,
      baseline: before,
      current: null,
    }),
  );
}

function assetChanged(before: ResourceManifestEntry, after: ResourceManifestEntry): boolean {
  return (
    before.finalUrl !== after.finalUrl ||
    before.kind !== after.kind ||
    before.httpStatus !== after.httpStatus ||
    before.captured !== after.captured ||
    before.byteSize !== after.byteSize ||
    before.sha256 !== after.sha256
  );
}

function assetChanges(baseline: CaptureManifest, current: CaptureManifest): AssetChange[] {
  return compareMaps<ResourceManifestEntry, AssetChange>(
    new Map(baseline.resources.map((asset) => [asset.originalUrl, asset])),
    new Map(current.resources.map((asset) => [asset.originalUrl, asset])),
    (key, before, after) =>
      assetChanged(before, after)
        ? {
            key,
            kind: 'changed',
            label: after.originalUrl,
            baseline: before,
            current: after,
          }
        : null,
    (key, after) => ({ key, kind: 'added', label: key, baseline: null, current: after }),
    (key, before) => ({ key, kind: 'removed', label: key, baseline: before, current: null }),
  );
}

function healthChanges(baseline: CaptureManifest, current: CaptureManifest): HealthMetricChange[] {
  const before = captureHealthSummary(baseline);
  const after = captureHealthSummary(current);
  const metrics: ReadonlyArray<readonly [keyof typeof before, string, boolean]> = [
    ['capturedPages', 'Captured pages', false],
    ['failedPages', 'Failed pages', true],
    ['capturedResources', 'Captured resources', false],
    ['unavailableResources', 'Unavailable resources', true],
    ['httpErrorResources', 'Resource HTTP errors', true],
    ['recoveredPages', 'Pages recovered by retry', false],
    ['truncatedElementPages', 'Pages at element limit', true],
    ['inaccessibleStylesheets', 'Opaque stylesheet rules', true],
    ['boundedUrlDecisions', 'Bounded URL decisions', false],
  ];
  return metrics.map(([key, label, lowerIsBetter]) => {
    const baselineValue = before[key] as number;
    const currentValue = after[key] as number;
    return {
      key,
      label,
      baseline: baselineValue,
      current: currentValue,
      delta: currentValue - baselineValue,
      lowerIsBetter,
    };
  });
}

export function compareCaptures(
  baseline: CaptureManifest,
  current: CaptureManifest,
): CaptureComparison {
  return {
    routes: routeChanges(baseline, current),
    screenshots: screenshotChanges(baseline, current),
    tokens: tokenChanges(baseline, current),
    components: componentChanges(baseline, current),
    assets: assetChanges(baseline, current),
    health: healthChanges(baseline, current),
  };
}
