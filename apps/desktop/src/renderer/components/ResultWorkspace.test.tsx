// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  CaptureManifestSchema,
  DEFAULT_CRAWL_CONFIG,
  type CaptureRecipe,
} from '@sitepull/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SitepullController } from '../hooks/use-sitepull.js';
import { ResultWorkspace } from './ResultWorkspace.js';

const capturedAt = '2026-08-30T12:00:00.000Z';

afterEach(cleanup);

function manifest() {
  return CaptureManifestSchema.parse({
    schemaVersion: 1,
    generatorVersion: '0.1.0',
    captureId: 'capture-repeat',
    status: 'completed',
    source: {
      inputUrl: 'https://example.com/',
      normalizedUrl: 'https://example.com/',
      origin: 'https://example.com/',
      hostname: 'example.com',
    },
    startedAt: capturedAt,
    completedAt: '2026-08-30T12:00:04.000Z',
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
          capturedResources: 0,
          byteSize: 1_024,
          durationMs: 4_000,
        },
        errors: [],
      },
    ],
    resources: [],
    skippedUrls: [],
    design: {
      schemaVersion: 1,
      generatedAt: capturedAt,
      sourcePageCount: 0,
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
      captureId: 'capture-repeat',
      status: 'completed',
      sourceUrl: 'https://example.com/',
      normalizedUrl: 'https://example.com/',
      hostname: 'example.com',
      outputDirectory: '/tmp/sitepull/capture-repeat',
      startedAt: capturedAt,
      completedAt: '2026-08-30T12:00:04.000Z',
      durationMs: 4_000,
      counts: { pages: 1, assets: 0, components: 0, elements: 1, bytes: 1_024 },
      aiPack: { estimatedBytes: 1_024, archivePath: null, compressedBytes: null },
      fullCapture: { estimatedBytes: 2_048, archivePath: null, compressedBytes: null },
      error: null,
    },
    errors: [],
  });
}

describe('ResultWorkspace repeat capture action', () => {
  it('preloads the exact recipe associated with the visible result', () => {
    const captureManifest = manifest();
    const savedRecipe: CaptureRecipe = {
      url: 'https://example.com/',
      allowHttpFallback: true,
      outputDirectory: '/tmp/sitepull',
      proxyPool: null,
      config: {
        ...DEFAULT_CRAWL_CONFIG,
        maxPages: 60,
        viewports: DEFAULT_CRAWL_CONFIG.viewports.map((viewport) => ({ ...viewport })),
      },
    };
    const prepareCaptureAgain = vi.fn();
    const controller = {
      model: {
        screen: 'results',
        recents: [],
        recentsLoading: false,
        recentsError: null,
        lastUsedRecipe: savedRecipe,
        draftRecipe: null,
        viewRecipe: savedRecipe,
        session: null,
        manifest: captureManifest,
        error: null,
        lastRequest: null,
      },
      prepareCaptureAgain,
      exportCapture: vi.fn(() => Promise.resolve(null)),
      invokeSystemAction: vi.fn(() => Promise.resolve(null)),
      readCaptureFile: vi.fn(() => Promise.resolve(null)),
    } as unknown as SitepullController;

    render(<ResultWorkspace controller={controller} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Capture Again' }));

    expect(prepareCaptureAgain).toHaveBeenCalledWith(savedRecipe);
  });

  it('copies a route-scoped implementation handoff', async () => {
    const captureManifest = manifest();
    const copyText = vi.fn((_payload: { text: string }) =>
      Promise.resolve({ ok: true as const, data: { completed: true } }),
    );
    Object.defineProperty(window, 'sitepull', {
      configurable: true,
      value: { copyText },
    });
    const controller = {
      model: {
        screen: 'results',
        recents: [],
        recentsLoading: false,
        recentsError: null,
        lastUsedRecipe: null,
        draftRecipe: null,
        viewRecipe: null,
        session: null,
        manifest: captureManifest,
        error: null,
        lastRequest: null,
      },
      prepareCaptureAgain: vi.fn(),
      exportCapture: vi.fn(() => Promise.resolve(null)),
      invokeSystemAction: vi.fn(() => Promise.resolve(null)),
      readCaptureFile: vi.fn(() => Promise.resolve(null)),
    } as unknown as SitepullController;

    render(<ResultWorkspace controller={controller} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Build from Capture' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy agent brief' }));

    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(copyText.mock.calls[0]?.[0].text).toContain('### /');
    expect(copyText.mock.calls[0]?.[0].text).toContain('`pages/home/elements.json`');
  });

  it('keeps both exports and the folder actions reachable from the header menus', async () => {
    const captureManifest = manifest();
    const exportCapture = vi.fn((_mode: 'ai-pack' | 'full-capture') => Promise.resolve(null));
    const invokeSystemAction = vi.fn((_action: 'open' | 'reveal' | 'copy') =>
      Promise.resolve(null),
    );
    const controller = {
      model: {
        screen: 'results',
        recents: [],
        recentsLoading: false,
        recentsError: null,
        lastUsedRecipe: null,
        draftRecipe: null,
        viewRecipe: null,
        session: null,
        manifest: captureManifest,
        error: null,
        lastRequest: null,
      },
      prepareCaptureAgain: vi.fn(),
      exportCapture,
      invokeSystemAction,
      readCaptureFile: vi.fn(() => Promise.resolve(null)),
    } as unknown as SitepullController;

    render(<ResultWorkspace controller={controller} notify={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Export Full Capture/ }));
    await waitFor(() => expect(exportCapture).toHaveBeenCalledWith('full-capture'));

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Export AI Pack/ }));
    await waitFor(() => expect(exportCapture).toHaveBeenCalledWith('ai-pack'));

    fireEvent.click(screen.getByRole('button', { name: 'More capture actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy AI Context' }));
    await waitFor(() => expect(invokeSystemAction).toHaveBeenCalledWith('copy'));

    fireEvent.click(screen.getByRole('button', { name: 'Open Folder' }));
    await waitFor(() => expect(invokeSystemAction).toHaveBeenCalledWith('open'));
  });
});
