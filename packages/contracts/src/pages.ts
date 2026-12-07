import { z } from 'zod';

import { ViewportSchema } from './config.js';
import { SitepullErrorSchema } from './errors.js';
import {
  ByteCountSchema,
  HttpUrlSchema,
  IsoDateTimeSchema,
  NonNegativeIntegerSchema,
  RoutePathSchema,
  SafeRelativePathSchema,
  Sha256Schema,
} from './primitives.js';

export const LinkDispositionSchema = z.enum(['enqueued', 'visited', 'skipped', 'external']);

export const SkippedUrlReasonSchema = z.enum([
  'invalid-url',
  'unsupported-protocol',
  'fragment-only',
  'external-origin',
  'subdomain-excluded',
  'download',
  'duplicate',
  'tracking-only-duplicate',
  'query-variant-limit',
  'depth-limit',
  'page-limit',
  'non-html',
  'navigation-failed',
  'include-filter',
  'exclude-filter',
  'robots-disallowed',
]);

export const PageLinkSchema = z
  .object({
    href: z.string().max(8_192),
    text: z.string().max(50_000).nullable(),
    resolvedUrl: HttpUrlSchema.nullable(),
    canonicalUrl: HttpUrlSchema.nullable(),
    disposition: LinkDispositionSchema,
    skipReason: SkippedUrlReasonSchema.optional(),
  })
  .strict()
  .superRefine((link, context) => {
    if (link.disposition === 'skipped' && link.skipReason === undefined) {
      context.addIssue({
        code: 'custom',
        message: 'Skipped links require a skipReason',
        path: ['skipReason'],
      });
    }
  });

export const SkippedUrlSchema = z
  .object({
    url: z.string().min(1).max(8_192),
    discoveredOn: HttpUrlSchema.nullable(),
    reason: SkippedUrlReasonSchema,
    detail: z.string().max(10_000).optional(),
  })
  .strict();

export const LinksManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    pageUrl: HttpUrlSchema,
    links: z.array(PageLinkSchema),
    skipped: z.array(SkippedUrlSchema),
  })
  .strict();

export const DocumentMetaSchema = z
  .object({
    name: z.string().max(1_024).optional(),
    property: z.string().max(1_024).optional(),
    httpEquiv: z.string().max(1_024).optional(),
    content: z.string().max(100_000),
  })
  .strict();

export const DocumentManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    url: HttpUrlSchema,
    canonicalUrl: HttpUrlSchema,
    route: RoutePathSchema,
    title: z.string().max(10_000),
    language: z.string().max(128).nullable(),
    doctype: z.string().max(1_024).nullable(),
    contentType: z.string().max(1_024),
    capturedAt: IsoDateTimeSchema,
    viewport: ViewportSchema,
    scrollWidth: NonNegativeIntegerSchema,
    scrollHeight: NonNegativeIntegerSchema,
    meta: z.array(DocumentMetaSchema),
  })
  .strict();

export const ScreenshotManifestSchema = z
  .object({
    viewport: ViewportSchema,
    viewportPath: SafeRelativePathSchema,
    fullPagePath: SafeRelativePathSchema,
    viewportByteSize: ByteCountSchema.optional(),
    fullPageByteSize: ByteCountSchema.optional(),
    /** Optional so captures written before screenshot identities remain readable. */
    viewportSha256: Sha256Schema.optional(),
    /** Optional so captures written before screenshot identities remain readable. */
    fullPageSha256: Sha256Schema.optional(),
  })
  .strict();

export const ScenarioActionSchema = z.enum(['wait', 'click', 'hover', 'focus', 'press', 'dismiss']);

const ViewportStateEvidenceShape = {
  viewport: ViewportSchema,
  capturedAt: IsoDateTimeSchema,
  url: HttpUrlSchema,
  screenshotPath: SafeRelativePathSchema,
  screenshotByteSize: ByteCountSchema,
  screenshotSha256: Sha256Schema,
  renderedHtmlPath: SafeRelativePathSchema,
  documentPath: SafeRelativePathSchema,
  elementsPath: SafeRelativePathSchema,
  durationMs: NonNegativeIntegerSchema,
} as const;

export const BaseStateEvidenceSchema = z
  .object({
    kind: z.literal('base'),
    ...ViewportStateEvidenceShape,
  })
  .strict();

export const ScenarioStateEvidenceSchema = z
  .object({
    kind: z.literal('scenario'),
    stepIndex: NonNegativeIntegerSchema,
    stepName: z.string().min(1).max(64),
    action: ScenarioActionSchema,
    ...ViewportStateEvidenceShape,
  })
  .strict();

export const ScenarioStatesManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    pageUrl: HttpUrlSchema,
    baseStates: z.array(BaseStateEvidenceSchema),
    states: z.array(ScenarioStateEvidenceSchema),
  })
  .strict()
  .superRefine((manifest, context) => {
    const baseViewportNames = new Set<string>();
    for (const [index, state] of manifest.baseStates.entries()) {
      if (baseViewportNames.has(state.viewport.name)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate base evidence for ${state.viewport.name}`,
          path: ['baseStates', index],
        });
      }
      baseViewportNames.add(state.viewport.name);
    }
    const identities = new Set<string>();
    for (const [index, state] of manifest.states.entries()) {
      const identity = `${state.viewport.name}:${state.stepIndex}`;
      if (identities.has(identity)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate scenario evidence for ${state.viewport.name} step ${state.stepIndex}`,
          path: ['states', index],
        });
      }
      identities.add(identity);
    }
  });

export const PageFileManifestSchema = z
  .object({
    renderedHtml: SafeRelativePathSchema,
    document: SafeRelativePathSchema,
    elements: SafeRelativePathSchema,
    links: SafeRelativePathSchema,
    network: SafeRelativePathSchema,
    /** Optional so captures written before scenario evidence remain readable. */
    scenarioStates: SafeRelativePathSchema.optional(),
  })
  .strict();

export const PageCaptureStatusSchema = z.enum(['captured', 'failed', 'cancelled']);

export const PageCaptureAttemptOutcomeSchema = z.enum(['captured', 'retrying', 'failed']);

export const PageCaptureAttemptSchema = z
  .object({
    attempt: z.number().int().min(1).max(10),
    startedAt: IsoDateTimeSchema,
    completedAt: IsoDateTimeSchema,
    durationMs: NonNegativeIntegerSchema,
    outcome: PageCaptureAttemptOutcomeSchema,
    httpStatus: z.number().int().min(0).max(599).nullable(),
    retryDelayMs: NonNegativeIntegerSchema.optional(),
    error: SitepullErrorSchema.optional(),
  })
  .strict()
  .superRefine((attempt, context) => {
    if (attempt.outcome === 'captured') {
      if (attempt.error !== undefined) {
        context.addIssue({
          code: 'custom',
          message: 'Captured attempts cannot include an error',
          path: ['error'],
        });
      }
      if (attempt.retryDelayMs !== undefined) {
        context.addIssue({
          code: 'custom',
          message: 'Captured attempts cannot include a retry delay',
          path: ['retryDelayMs'],
        });
      }
      return;
    }

    if (attempt.error === undefined) {
      context.addIssue({
        code: 'custom',
        message: 'Unsuccessful attempts require a structured error',
        path: ['error'],
      });
    }
    if (attempt.outcome === 'retrying' && attempt.retryDelayMs === undefined) {
      context.addIssue({
        code: 'custom',
        message: 'Retrying attempts require a retry delay',
        path: ['retryDelayMs'],
      });
    }
    if (attempt.outcome === 'failed' && attempt.retryDelayMs !== undefined) {
      context.addIssue({
        code: 'custom',
        message: 'Terminal attempts cannot include a retry delay',
        path: ['retryDelayMs'],
      });
    }
  });

export const PageMetricsSchema = z
  .object({
    visibleElements: NonNegativeIntegerSchema,
    /** Optional so v0.1.x page manifests remain readable. New captures always populate it. */
    elementsTruncated: z.boolean().optional(),
    /** Optional so v0.1.x page manifests remain readable. New captures always populate it. */
    inaccessibleStylesheets: NonNegativeIntegerSchema.optional(),
    discoveredLinks: NonNegativeIntegerSchema,
    networkRequests: NonNegativeIntegerSchema,
    capturedResources: NonNegativeIntegerSchema,
    byteSize: ByteCountSchema,
    durationMs: NonNegativeIntegerSchema,
  })
  .strict();

export const PageManifestSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u),
    route: RoutePathSchema,
    url: HttpUrlSchema,
    canonicalUrl: HttpUrlSchema,
    title: z.string().max(10_000),
    contentType: z.string().max(1_024).nullable(),
    httpStatus: z.number().int().min(0).max(599).nullable(),
    depth: z.number().int().nonnegative(),
    status: PageCaptureStatusSchema,
    capturedAt: IsoDateTimeSchema,
    files: PageFileManifestSchema.nullable(),
    screenshots: z.array(ScreenshotManifestSchema),
    metrics: PageMetricsSchema,
    /** Optional so v0.1.0 capture manifests remain readable. New captures always populate it. */
    attempts: z.array(PageCaptureAttemptSchema).min(1).max(10).optional(),
    errors: z.array(SitepullErrorSchema),
  })
  .strict()
  .superRefine((page, context) => {
    if (page.status === 'captured' && page.files === null) {
      context.addIssue({
        code: 'custom',
        message: 'Captured pages require file paths',
        path: ['files'],
      });
    }
    if (page.status === 'failed' && page.errors.length === 0) {
      context.addIssue({
        code: 'custom',
        message: 'Failed pages require at least one structured error',
        path: ['errors'],
      });
    }

    if (page.attempts !== undefined) {
      for (const [index, attempt] of page.attempts.entries()) {
        if (attempt.attempt !== index + 1) {
          context.addIssue({
            code: 'custom',
            message: 'Page attempts must be numbered consecutively from one',
            path: ['attempts', index, 'attempt'],
          });
        }
        if (index < page.attempts.length - 1 && attempt.outcome !== 'retrying') {
          context.addIssue({
            code: 'custom',
            message: 'Only retrying attempts may precede the final attempt',
            path: ['attempts', index, 'outcome'],
          });
        }
      }
      const finalOutcome = page.attempts.at(-1)?.outcome;
      if (page.status === 'captured' && finalOutcome !== 'captured') {
        context.addIssue({
          code: 'custom',
          message: 'Captured pages require a captured final attempt',
          path: ['attempts'],
        });
      }
      if (page.status === 'failed' && finalOutcome !== 'failed') {
        context.addIssue({
          code: 'custom',
          message: 'Failed pages require a failed final attempt',
          path: ['attempts'],
        });
      }
    }

    const viewportNames = new Set<string>();
    for (const [index, screenshot] of page.screenshots.entries()) {
      if (viewportNames.has(screenshot.viewport.name)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate screenshot viewport: ${screenshot.viewport.name}`,
          path: ['screenshots', index, 'viewport', 'name'],
        });
      }
      viewportNames.add(screenshot.viewport.name);
    }
  });

export type LinkDisposition = z.infer<typeof LinkDispositionSchema>;
export type SkippedUrlReason = z.infer<typeof SkippedUrlReasonSchema>;
export type PageLink = z.infer<typeof PageLinkSchema>;
export type SkippedUrl = z.infer<typeof SkippedUrlSchema>;
export type LinksManifest = z.infer<typeof LinksManifestSchema>;
export type DocumentMeta = z.infer<typeof DocumentMetaSchema>;
export type DocumentManifest = z.infer<typeof DocumentManifestSchema>;
export type ScreenshotManifest = z.infer<typeof ScreenshotManifestSchema>;
export type ScenarioAction = z.infer<typeof ScenarioActionSchema>;
export type BaseStateEvidence = z.infer<typeof BaseStateEvidenceSchema>;
export type ScenarioStateEvidence = z.infer<typeof ScenarioStateEvidenceSchema>;
export type ScenarioStatesManifest = z.infer<typeof ScenarioStatesManifestSchema>;
export type PageFileManifest = z.infer<typeof PageFileManifestSchema>;
export type PageCaptureStatus = z.infer<typeof PageCaptureStatusSchema>;
export type PageCaptureAttemptOutcome = z.infer<typeof PageCaptureAttemptOutcomeSchema>;
export type PageCaptureAttempt = z.infer<typeof PageCaptureAttemptSchema>;
export type PageMetrics = z.infer<typeof PageMetricsSchema>;
export type PageManifest = z.infer<typeof PageManifestSchema>;
