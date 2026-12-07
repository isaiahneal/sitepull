import { CaptureManifestSchema, DEFAULT_CRAWL_CONFIG } from '@sitepull/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildImplementationHandoff,
  DEFAULT_HANDOFF_EVIDENCE,
  HANDOFF_ACCEPTANCE_CRITERIA,
} from './implementation-handoff.js';

const capturedAt = '2026-08-31T12:00:00.000Z';

function manifest() {
  return CaptureManifestSchema.parse({
    schemaVersion: 1,
    generatorVersion: '0.5.0',
    captureId: 'capture-handoff',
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
    pages: [
      {
        id: 'home',
        route: '/',
        url: 'https://example.com/',
        canonicalUrl: 'https://example.com/',
        title: 'Home',
        contentType: 'text/html',
        httpStatus: 200,
        depth: 0,
        status: 'captured',
        capturedAt,
        files: {
          renderedHtml: 'pages/home/rendered.html',
          document: 'pages/home/document.json',
          elements: 'pages/home/elements.json',
          links: 'pages/home/links.json',
          network: 'pages/home/network.json',
        },
        screenshots: [
          {
            viewport: { name: 'desktop', width: 1440, height: 900 },
            viewportPath: 'pages/home/screenshots/desktop.png',
            fullPagePath: 'pages/home/screenshots/desktop-full.png',
          },
        ],
        metrics: {
          visibleElements: 1,
          discoveredLinks: 0,
          networkRequests: 1,
          capturedResources: 1,
          byteSize: 100,
          durationMs: 20,
        },
        errors: [],
      },
    ],
    resources: [],
    skippedUrls: [],
    design: {
      schemaVersion: 1,
      generatedAt: capturedAt,
      sourcePageCount: 1,
      colors: [],
      typography: [],
      spacing: [],
      radii: [],
      shadows: [],
      borders: [],
      breakpoints: [],
      cssVariables: [],
      components: [],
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
      captureId: 'capture-handoff',
      status: 'completed',
      sourceUrl: 'https://example.com/',
      normalizedUrl: 'https://example.com/',
      hostname: 'example.com',
      outputDirectory: '/tmp/sitepull/capture-handoff',
      startedAt: capturedAt,
      completedAt: capturedAt,
      durationMs: 20,
      counts: { pages: 1, assets: 2, components: 0, elements: 1, bytes: 100 },
      aiPack: null,
      fullCapture: null,
      error: null,
    },
    errors: [],
  });
}

describe('buildImplementationHandoff', () => {
  it('includes selected route evidence and omits unselected bundles', () => {
    const brief = buildImplementationHandoff({
      manifest: manifest(),
      mode: 'compare',
      selectedPageIds: ['home'],
      framework: 'SvelteKit',
      target: '/workspace/app',
      evidence: { ...DEFAULT_HANDOFF_EVIDENCE, network: true, assets: false },
      acceptanceCriteria: [HANDOFF_ACCEPTANCE_CRITERIA[0]],
      additionalCriteria: '- Preserve the exact header state.\nNo console errors.',
      notes: 'Run the existing test suite.',
    });

    expect(brief).toContain('Compare with implementation');
    expect(brief).toContain('`pages/home/elements.json`');
    expect(brief).toContain('`pages/home/network.json`');
    expect(brief).toContain('`pages/home/screenshots/desktop.png`');
    expect(brief).not.toContain('Captured assets:');
    expect(brief).toContain('- Preserve the exact header state.');
    expect(brief).toContain('- No console errors.');
  });

  it('requires at least one captured route', () => {
    expect(() =>
      buildImplementationHandoff({
        manifest: manifest(),
        mode: 'build',
        selectedPageIds: [],
        framework: 'React + Vite',
        target: '',
        evidence: DEFAULT_HANDOFF_EVIDENCE,
        acceptanceCriteria: HANDOFF_ACCEPTANCE_CRITERIA,
        additionalCriteria: '',
        notes: '',
      }),
    ).toThrow('Select at least one captured route.');
  });
});
