import type { CaptureManifest, PageManifest } from '@sitepull/contracts';
import { DEFAULT_CRAWL_CONFIG } from '@sitepull/contracts';
import { describe, expect, it } from 'vitest';

import { compareCaptures } from './capture-comparison.js';

const capturedAt = '2026-08-31T12:00:00.000Z';

function page(route: string, screenshotBytes = 100, screenshotHash = 'd'.repeat(64)): PageManifest {
  const id = route === '/' ? 'home' : route.slice(1);
  return {
    id,
    route,
    url: `https://example.com${route}`,
    canonicalUrl: `https://example.com${route}`,
    title: route === '/' ? 'Home' : route.slice(1),
    contentType: 'text/html',
    httpStatus: 200,
    depth: route === '/' ? 0 : 1,
    status: 'captured',
    capturedAt,
    files: {
      renderedHtml: `pages/${id}/rendered.html`,
      document: `pages/${id}/document.json`,
      elements: `pages/${id}/elements.json`,
      links: `pages/${id}/links.json`,
      network: `pages/${id}/network.json`,
    },
    screenshots: [
      {
        viewport: { name: 'desktop', width: 1_440, height: 1_000 },
        viewportPath: `pages/${id}/screenshots/desktop.png`,
        fullPagePath: `pages/${id}/screenshots/desktop-full.png`,
        viewportByteSize: screenshotBytes,
        fullPageByteSize: screenshotBytes * 2,
        viewportSha256: screenshotHash,
        fullPageSha256: screenshotHash,
      },
    ],
    metrics: {
      visibleElements: 10,
      elementsTruncated: false,
      inaccessibleStylesheets: 0,
      discoveredLinks: 1,
      networkRequests: 2,
      capturedResources: 1,
      byteSize: screenshotBytes,
      durationMs: 500,
    },
    attempts: [
      {
        attempt: 1,
        startedAt: capturedAt,
        completedAt: capturedAt,
        durationMs: 500,
        outcome: 'captured',
        httpStatus: 200,
      },
    ],
    errors: [],
  };
}

function manifest(captureId: string): CaptureManifest {
  const home = page('/');
  return {
    schemaVersion: 2,
    generatorVersion: '0.5.0',
    captureId,
    status: 'completed',
    source: {
      inputUrl: 'https://example.com/',
      normalizedUrl: 'https://example.com/',
      origin: 'https://example.com/',
      hostname: 'example.com',
    },
    startedAt: capturedAt,
    completedAt: capturedAt,
    config: DEFAULT_CRAWL_CONFIG,
    pages: [home],
    resources: [
      {
        originalUrl: 'https://example.com/hero.png',
        finalUrl: 'https://example.com/hero.png',
        kind: 'image',
        contentType: 'image/png',
        httpStatus: 200,
        localPath: 'assets/images/hero.png',
        byteSize: 1_024,
        sha256: 'a'.repeat(64),
        referencedByPages: ['https://example.com/'],
        captured: true,
      },
    ],
    skippedUrls: [],
    design: {
      schemaVersion: 1,
      generatedAt: capturedAt,
      sourcePageCount: 1,
      colors: [
        {
          normalizedValue: '#ff0000',
          rawValues: ['rgb(255, 0, 0)'],
          occurrences: 2,
          routes: ['/'],
          inferredRole: 'accent',
          confidence: 0.7,
        },
      ],
      typography: [],
      spacing: [],
      radii: [],
      shadows: [],
      borders: [],
      breakpoints: [],
      cssVariables: [],
      components: [
        {
          suggestedName: 'Card',
          nameIsInferred: true,
          confidence: 0.7,
          occurrences: 2,
          routes: ['/'],
          signature: 'component-card',
          styleSummary: { display: 'block' },
          examples: [{ route: '/', domPath: 'body > article' }],
        },
      ],
    },
    designFiles: {
      designSystemMarkdown: 'design/design-system.md',
      colors: 'design/colors.json',
      typography: 'design/typography.json',
      spacing: 'design/spacing.json',
      radii: 'design/radii.json',
      shadows: 'design/shadows.json',
      breakpoints: 'design/breakpoints.json',
      cssVariables: 'design/css-variables.json',
      components: 'design/components.json',
    },
    artifacts: {
      readme: 'README.md',
      aiContext: 'AI_CONTEXT.md',
      sitepullMetadata: 'sitepull.json',
      manifest: 'manifest.json',
      pagesDirectory: 'pages',
      designDirectory: 'design',
      assetsDirectory: 'assets',
      rawDirectory: 'raw',
      logsDirectory: 'logs',
    },
    summary: {
      captureId,
      status: 'completed',
      sourceUrl: 'https://example.com/',
      normalizedUrl: 'https://example.com/',
      hostname: 'example.com',
      outputDirectory: `/tmp/${captureId}`,
      startedAt: capturedAt,
      completedAt: capturedAt,
      durationMs: 1_000,
      counts: { pages: 1, assets: 1, components: 1, elements: 10, bytes: 1_024 },
      aiPack: null,
      fullCapture: null,
      error: null,
    },
    errors: [],
  };
}

describe('capture comparison', () => {
  it('returns no changes for identical capture evidence', () => {
    const baseline = manifest('baseline');
    const current = { ...baseline, captureId: 'current' };
    const comparison = compareCaptures(baseline, current);

    expect(comparison.routes).toEqual([]);
    expect(comparison.screenshots).toEqual([]);
    expect(comparison.tokens).toEqual([]);
    expect(comparison.components).toEqual([]);
    expect(comparison.assets).toEqual([]);
    expect(comparison.health.every((metric) => metric.delta === 0)).toBe(true);
  });

  it('finds route, screenshot, token, component, asset, and health changes', () => {
    const baseline = manifest('baseline');
    const current = manifest('current');
    current.pages = [page('/', 180, 'e'.repeat(64)), page('/about', 120, 'f'.repeat(64))];
    current.summary.counts.pages = 2;
    current.design.colors[0]!.occurrences = 4;
    current.design.colors.push({
      normalizedValue: '#0000ff',
      rawValues: ['rgb(0, 0, 255)'],
      occurrences: 1,
      routes: ['/about'],
      inferredRole: null,
      confidence: null,
    });
    current.design.components[0]!.occurrences = 3;
    current.resources[0]!.sha256 = 'b'.repeat(64);
    current.resources.push({
      originalUrl: 'https://example.com/about.svg',
      finalUrl: 'https://example.com/about.svg',
      kind: 'svg',
      contentType: 'image/svg+xml',
      httpStatus: 200,
      localPath: 'assets/svg/about.svg',
      byteSize: 300,
      sha256: 'c'.repeat(64),
      referencedByPages: ['https://example.com/about'],
      captured: true,
    });

    const comparison = compareCaptures(baseline, current);

    expect(comparison.routes.map((change) => [change.route, change.kind])).toContainEqual([
      '/about',
      'added',
    ]);
    expect(comparison.screenshots).toHaveLength(4);
    expect(comparison.tokens.map((change) => [change.category, change.kind])).toEqual(
      expect.arrayContaining([
        ['Color', 'changed'],
        ['Color', 'added'],
      ]),
    );
    expect(comparison.components).toHaveLength(1);
    expect(comparison.components[0]?.kind).toBe('changed');
    expect(comparison.assets.map((change) => change.kind)).toEqual(['added', 'changed']);
    expect(comparison.health.find((metric) => metric.key === 'capturedPages')?.delta).toBe(1);
  });

  it('detects same-size image changes using screenshot hashes', () => {
    const baseline = manifest('baseline');
    const current = manifest('current');
    current.pages = [page('/', 100, 'e'.repeat(64))];

    const comparison = compareCaptures(baseline, current);

    expect(comparison.screenshots).toHaveLength(2);
    expect(comparison.screenshots.every((change) => change.kind === 'changed')).toBe(true);
    expect(comparison.screenshots.every((change) => change.comparisonMethod === 'hash')).toBe(true);
  });

  it('marks legacy screenshots indeterminate when matching metadata cannot prove equality', () => {
    const baseline = manifest('baseline');
    const current = manifest('current');
    for (const capture of [baseline, current]) {
      const screenshot = capture.pages[0]?.screenshots[0];
      if (!screenshot) continue;
      delete screenshot.viewportSha256;
      delete screenshot.fullPageSha256;
    }

    const comparison = compareCaptures(baseline, current);

    expect(comparison.screenshots).toHaveLength(2);
    expect(comparison.screenshots.every((change) => change.kind === 'indeterminate')).toBe(true);
    expect(
      comparison.screenshots.every((change) => change.comparisonMethod === 'metadata-only'),
    ).toBe(true);
  });
});
