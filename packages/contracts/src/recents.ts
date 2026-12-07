import { z } from 'zod';

import { CrawlConfigSchema } from './config.js';
import {
  ByteCountSchema,
  CaptureIdSchema,
  FileSystemPathSchema,
  HostnameSchema,
  HttpUrlSchema,
  IsoDateTimeSchema,
  NonNegativeIntegerSchema,
} from './primitives.js';
import { CaptureStatusSchema } from './results.js';
import { ProxyPoolRecipeSchema } from './proxy.js';

export const CaptureAvailabilitySchema = z.enum(['available', 'missing', 'trashed']);
export const CaptureLibraryOriginSchema = z.enum(['created', 'imported']);
export const CaptureLibraryTagSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._/-]*$/u, 'Tags contain unsupported characters');

/**
 * The complete, effective desktop request needed to reproduce a capture.
 * `outputDirectory` is the authorized parent rather than the finalized capture
 * directory so a repeat capture always receives a fresh timestamped child.
 */
export const CaptureRecipeSchema = z
  .object({
    url: HttpUrlSchema,
    allowHttpFallback: z.boolean(),
    outputDirectory: FileSystemPathSchema,
    config: CrawlConfigSchema,
    proxyPool: ProxyPoolRecipeSchema.nullable().default(null),
  })
  .strict();

export const RecentCaptureSchema = z
  .object({
    captureId: CaptureIdSchema,
    url: HttpUrlSchema,
    hostname: HostnameSchema,
    capturedAt: IsoDateTimeSchema,
    outputPath: FileSystemPathSchema,
    pageCount: NonNegativeIntegerSchema,
    assetCount: NonNegativeIntegerSchema,
    byteSize: ByteCountSchema,
    status: CaptureStatusSchema,
    availability: CaptureAvailabilitySchema,
    recipe: CaptureRecipeSchema.nullable().default(null),
    /** Optional on disk so schema-v1/v2 capture history remains readable. */
    origin: CaptureLibraryOriginSchema.optional(),
    displayName: z.string().trim().min(1).max(120).nullable().optional(),
    tags: z.array(CaptureLibraryTagSchema).max(12).optional(),
    skippedRoutes: z.array(z.string().min(1).max(8_192)).max(500).optional(),
    trashedAt: IsoDateTimeSchema.nullable().optional(),
    originalOutputPath: FileSystemPathSchema.nullable().optional(),
  })
  .strict()
  .superRefine((capture, context) => {
    const normalizedTags = (capture.tags ?? []).map((tag) => tag.toLocaleLowerCase());
    if (new Set(normalizedTags).size !== normalizedTags.length) {
      context.addIssue({
        code: 'custom',
        message: 'Capture tags must be unique ignoring case',
        path: ['tags'],
      });
    }
    const hasCompleteTrashMetadata =
      capture.trashedAt != null && capture.originalOutputPath != null;
    const hasAnyTrashMetadata = capture.trashedAt != null || capture.originalOutputPath != null;
    if (capture.availability === 'trashed' && !hasCompleteTrashMetadata) {
      context.addIssue({
        code: 'custom',
        message: 'Trashed captures require recovery metadata',
        path: ['availability'],
      });
    }
    if (capture.availability === 'available' && hasAnyTrashMetadata) {
      context.addIssue({
        code: 'custom',
        message: 'Available captures cannot retain trash recovery metadata',
        path: ['availability'],
      });
    }
  });

export const RecentsIndexSchema = z
  .object({
    schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    updatedAt: IsoDateTimeSchema,
    lastUsedRecipe: CaptureRecipeSchema.nullable().default(null),
    captures: z.array(RecentCaptureSchema).max(1_000),
  })
  .strict()
  .superRefine((index, context) => {
    const ids = new Set<string>();
    for (const [captureIndex, capture] of index.captures.entries()) {
      if (ids.has(capture.captureId)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate captureId: ${capture.captureId}`,
          path: ['captures', captureIndex, 'captureId'],
        });
      }
      ids.add(capture.captureId);
    }
  });

export type CaptureAvailability = z.infer<typeof CaptureAvailabilitySchema>;
export type CaptureLibraryOrigin = z.infer<typeof CaptureLibraryOriginSchema>;
export type CaptureLibraryTag = z.infer<typeof CaptureLibraryTagSchema>;
export type CaptureRecipe = z.infer<typeof CaptureRecipeSchema>;
export type RecentCapture = z.infer<typeof RecentCaptureSchema>;
export type RecentsIndex = z.infer<typeof RecentsIndexSchema>;
