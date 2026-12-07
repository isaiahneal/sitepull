import { z } from 'zod';

import { FileSystemPathSchema, HttpUrlSchema } from './primitives.js';

export const BrowserEngineSchema = z.enum(['webkit', 'chromium', 'firefox']);

export const UserAgentStringSchema = z
  .string()
  .trim()
  .min(1, 'User-Agent cannot be blank')
  .max(512, 'User-Agent must be 512 characters or fewer')
  .regex(/^[\x20-\x7e]+$/u, 'User-Agent must contain printable ASCII characters only');

export const ViewportNameSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9][a-z0-9-]*$/u, 'Use a lowercase viewport identifier');

export const ViewportSchema = z
  .object({
    name: ViewportNameSchema,
    width: z.number().int().min(240).max(7_680),
    height: z.number().int().min(240).max(4_320),
  })
  .strict();

export const VIEWPORT_PRESETS = {
  desktop: { name: 'desktop', width: 1_440, height: 1_000 },
  mobile: { name: 'mobile', width: 390, height: 844 },
  tablet: { name: 'tablet', width: 1_024, height: 768 },
} as const;

export const DEFAULT_VIEWPORTS = [VIEWPORT_PRESETS.desktop, VIEWPORT_PRESETS.mobile] as const;

export const DEFAULT_MAX_RESOURCE_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_CAPTURE_RESOURCE_BYTES = 512 * 1024 * 1024;
export const DEFAULT_RESOURCE_BODY_CONCURRENCY = 3;

export const RouteGlobSchema = z
  .string()
  .trim()
  .min(1)
  .max(1_024)
  .regex(/^\/(?!\/)[^\s\\\0#]*$/u, 'Route globs must start with one slash and omit fragments');

export const CrawlSeedSchema = z
  .string()
  .trim()
  .min(1)
  .max(8_192)
  .refine((value) => {
    if (/^\/(?!\/)[^#\s]*$/u.test(value)) return true;
    return HttpUrlSchema.safeParse(value).success;
  }, 'Seeds must be an absolute route or HTTP(S) URL without a fragment');

export const ReadinessStateSchema = z.enum(['domcontentloaded', 'load', 'networkidle']);

export const ScenarioStepNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[a-z0-9][a-z0-9._-]*$/u,
    'Scenario step names must use lowercase letters, numbers, dots, dashes, or underscores',
  );

const ScenarioSelectorSchema = z
  .string()
  .trim()
  .min(1, 'Scenario selectors cannot be blank')
  .max(2_048);

export const ScenarioStepSchema = z.discriminatedUnion('action', [
  z
    .object({
      name: ScenarioStepNameSchema,
      action: z.literal('wait'),
      durationMs: z.number().int().min(0).max(30_000),
    })
    .strict(),
  z
    .object({
      name: ScenarioStepNameSchema,
      action: z.literal('click'),
      selector: ScenarioSelectorSchema,
    })
    .strict(),
  z
    .object({
      name: ScenarioStepNameSchema,
      action: z.literal('hover'),
      selector: ScenarioSelectorSchema,
    })
    .strict(),
  z
    .object({
      name: ScenarioStepNameSchema,
      action: z.literal('focus'),
      selector: ScenarioSelectorSchema,
    })
    .strict(),
  z
    .object({
      name: ScenarioStepNameSchema,
      action: z.literal('press'),
      key: z.string().trim().min(1).max(64),
      selector: ScenarioSelectorSchema.optional(),
    })
    .strict(),
  z
    .object({
      name: ScenarioStepNameSchema,
      action: z.literal('dismiss'),
      selector: ScenarioSelectorSchema.optional(),
    })
    .strict(),
]);

function makeDefaultViewports(): Array<z.infer<typeof ViewportSchema>> {
  return DEFAULT_VIEWPORTS.map((viewport) => ({ ...viewport }));
}

export const CrawlConfigSchema = z
  .object({
    engine: BrowserEngineSchema.default('webkit'),
    maxDepth: z.number().int().min(0).max(10).default(2),
    maxPages: z.number().int().min(1).max(500).default(25),
    sameOriginOnly: z.boolean().default(true),
    includeSubdomains: z.boolean().default(false),
    includeRouteGlobs: z.array(RouteGlobSchema).max(100).default([]),
    excludeRouteGlobs: z.array(RouteGlobSchema).max(100).default([]),
    seedUrls: z.array(CrawlSeedSchema).max(100).default([]),
    discoverSitemap: z.boolean().default(false),
    respectRobotsTxt: z.boolean().default(true),
    requestDelayMs: z.number().int().min(0).max(60_000).default(0),
    readiness: ReadinessStateSchema.default('domcontentloaded'),
    waitForSelector: ScenarioSelectorSchema.nullable().default(null),
    scenario: z.array(ScenarioStepSchema).max(32).default([]),
    viewports: z.array(ViewportSchema).min(1).max(8).default(makeDefaultViewports),
    pageTimeoutMs: z.number().int().min(1_000).max(300_000).default(30_000),
    crawlConcurrency: z.number().int().min(1).max(8).default(3),
    maxElementsPerPage: z.number().int().min(100).max(100_000).default(10_000),
    maxResourceBytes: z
      .number()
      .int()
      .min(1)
      .max(1024 * 1024 * 1024)
      .default(DEFAULT_MAX_RESOURCE_BYTES),
    maxCaptureResourceBytes: z
      .number()
      .int()
      .min(1)
      .max(16 * 1024 * 1024 * 1024)
      .default(DEFAULT_MAX_CAPTURE_RESOURCE_BYTES),
    resourceBodyConcurrency: z
      .number()
      .int()
      .min(1)
      .max(16)
      .default(DEFAULT_RESOURCE_BODY_CONCURRENCY),
    userAgent: UserAgentStringSchema.nullable().default(null),
    headed: z.boolean().default(false),
  })
  .strict()
  .superRefine((config, context) => {
    const names = new Set<string>();
    for (const [index, viewport] of config.viewports.entries()) {
      if (names.has(viewport.name)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate viewport name: ${viewport.name}`,
          path: ['viewports', index, 'name'],
        });
      }
      names.add(viewport.name);
    }

    const uniqueCollections = [
      ['includeRouteGlobs', config.includeRouteGlobs],
      ['excludeRouteGlobs', config.excludeRouteGlobs],
      ['seedUrls', config.seedUrls],
    ] as const;
    for (const [field, values] of uniqueCollections) {
      const seen = new Set<string>();
      for (const [index, value] of values.entries()) {
        if (seen.has(value)) {
          context.addIssue({
            code: 'custom',
            message: `Duplicate ${field} entry: ${value}`,
            path: [field, index],
          });
        }
        seen.add(value);
      }
    }

    const scenarioNames = new Set<string>();
    for (const [index, step] of config.scenario.entries()) {
      if (scenarioNames.has(step.name)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate scenario step name: ${step.name}`,
          path: ['scenario', index, 'name'],
        });
      }
      scenarioNames.add(step.name);
    }
  });

export const DEFAULT_CRAWL_CONFIG = CrawlConfigSchema.parse({});

export const CrawlRequestSchema = z
  .object({
    url: HttpUrlSchema,
    outputDirectory: FileSystemPathSchema,
    config: CrawlConfigSchema.default(() => CrawlConfigSchema.parse({})),
  })
  .strict();

export type BrowserEngine = z.infer<typeof BrowserEngineSchema>;
export type CrawlSeed = z.infer<typeof CrawlSeedSchema>;
export type ReadinessState = z.infer<typeof ReadinessStateSchema>;
export type RouteGlob = z.infer<typeof RouteGlobSchema>;
export type ScenarioStep = z.infer<typeof ScenarioStepSchema>;
export type ViewportName = z.infer<typeof ViewportNameSchema>;
export type Viewport = z.infer<typeof ViewportSchema>;
export type CrawlConfig = z.infer<typeof CrawlConfigSchema>;
export type CrawlConfigInput = z.input<typeof CrawlConfigSchema>;
export type CrawlRequest = z.infer<typeof CrawlRequestSchema>;
export type CrawlRequestInput = z.input<typeof CrawlRequestSchema>;
