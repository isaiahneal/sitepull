import { z } from 'zod';

import { CrawlConfigSchema } from './config.js';
import { SitepullErrorSchema, type SitepullError } from './errors.js';
import { CaptureEventSchema } from './events.js';
import { CaptureManifestSchema } from './manifests.js';
import {
  ByteCountSchema,
  CaptureIdSchema,
  FileSystemPathSchema,
  HttpUrlSchema,
  SafeRelativePathSchema,
} from './primitives.js';
import {
  CaptureLibraryTagSchema,
  CaptureRecipeSchema,
  RecentCaptureSchema,
  RecentsIndexSchema,
} from './recents.js';
import { CaptureResultSummarySchema } from './results.js';
import { ProxyPoolRequestSchema } from './proxy.js';

export const SITEPULL_IPC_CHANNELS = {
  startCapture: 'sitepull:capture:start',
  cancelCapture: 'sitepull:capture:cancel',
  getCaptureJob: 'sitepull:capture:job:get',
  getCapture: 'sitepull:capture:get',
  exportCapture: 'sitepull:capture:export',
  listRecents: 'sitepull:recents:list',
  importCapture: 'sitepull:library:import',
  updateCaptureMetadata: 'sitepull:library:capture:update',
  manageCapture: 'sitepull:library:capture:manage',
  pruneCaptureLibrary: 'sitepull:library:prune',
  selectOutputDirectory: 'sitepull:dialog:select-output-directory',
  readCaptureFile: 'sitepull:capture:file:read',
  captureFileAction: 'sitepull:capture:file:action',
  openCaptureFolder: 'sitepull:capture:folder:open',
  revealCaptureInFinder: 'sitepull:capture:folder:reveal',
  copyAiContext: 'sitepull:capture:ai-context:copy',
  copyText: 'sitepull:clipboard:text:copy',
  captureEvent: 'sitepull:capture:event',
} as const;

export const EmptyPayloadSchema = z.object({}).strict();

export const StartCapturePayloadSchema = z
  .object({
    url: HttpUrlSchema,
    allowHttpFallback: z.boolean().optional(),
    outputDirectory: FileSystemPathSchema.optional(),
    config: CrawlConfigSchema.optional(),
    proxyPool: ProxyPoolRequestSchema.optional(),
  })
  .strict();

export const CaptureReferencePayloadSchema = z
  .object({
    captureId: CaptureIdSchema,
  })
  .strict();

export const CancelCapturePayloadSchema = CaptureReferencePayloadSchema;
export const GetCapturePayloadSchema = CaptureReferencePayloadSchema;
export const OpenCaptureFolderPayloadSchema = CaptureReferencePayloadSchema;
export const RevealCaptureInFinderPayloadSchema = CaptureReferencePayloadSchema;
export const CopyAiContextPayloadSchema = CaptureReferencePayloadSchema;

export const ExportModeSchema = z.enum(['ai-pack', 'full-capture']);

export const ExportCapturePayloadSchema = z
  .object({
    captureId: CaptureIdSchema,
    mode: ExportModeSchema,
  })
  .strict();

export const ReadCaptureFilePayloadSchema = z
  .object({
    captureId: CaptureIdSchema,
    relativePath: SafeRelativePathSchema,
    maxBytes: z
      .number()
      .int()
      .min(1_024)
      .max(10 * 1_024 * 1_024)
      .default(1_048_576),
  })
  .strict();

export const UpdateCaptureMetadataPayloadSchema = z
  .object({
    captureId: CaptureIdSchema,
    displayName: z.string().trim().min(1).max(120).nullable(),
    tags: z.array(CaptureLibraryTagSchema).max(12),
  })
  .strict()
  .superRefine((payload, context) => {
    const normalized = payload.tags.map((tag) => tag.toLocaleLowerCase());
    if (new Set(normalized).size !== normalized.length) {
      context.addIssue({
        code: 'custom',
        message: 'Capture tags must be unique ignoring case',
        path: ['tags'],
      });
    }
  });

export const CaptureLibraryActionSchema = z.enum(['forget', 'trash', 'restore', 'delete']);

export const ManageCapturePayloadSchema = z
  .object({
    captureId: CaptureIdSchema,
    action: CaptureLibraryActionSchema,
  })
  .strict();

export const PruneCaptureLibraryPayloadSchema = z
  .object({
    olderThanDays: z.number().int().min(0).max(365).default(30),
  })
  .strict();

export const CaptureFileActionSchema = z.enum(['reveal', 'copy-path', 'save-copy']);

export const CaptureFileActionPayloadSchema = z
  .object({
    captureId: CaptureIdSchema,
    relativePath: SafeRelativePathSchema,
    action: CaptureFileActionSchema,
  })
  .strict();

export const CopyTextPayloadSchema = z
  .object({
    text: z
      .string()
      .min(1)
      .max(100_000)
      .refine((value) => value.trim().length > 0, 'Clipboard text cannot be blank'),
  })
  .strict();

export const StartCaptureResultSchema = z
  .object({
    captureId: CaptureIdSchema,
    recipe: CaptureRecipeSchema,
  })
  .strict();

export const CancelCaptureResultSchema = z
  .object({
    captureId: CaptureIdSchema,
    cancellationRequested: z.boolean(),
  })
  .strict();

export const CAPTURE_EVENT_REPLAY_LIMIT = 1_000;

const CaptureEventReplaySchema = z.array(CaptureEventSchema).max(CAPTURE_EVENT_REPLAY_LIMIT);

export const CaptureJobSnapshotSchema = z
  .discriminatedUnion('state', [
    z
      .object({
        state: z.literal('starting'),
        captureId: z.null(),
        recipe: CaptureRecipeSchema,
        events: z.tuple([]),
      })
      .strict(),
    z
      .object({
        state: z.literal('active'),
        captureId: CaptureIdSchema,
        recipe: CaptureRecipeSchema,
        events: CaptureEventReplaySchema,
      })
      .strict(),
    z
      .object({
        state: z.literal('terminal'),
        captureId: CaptureIdSchema,
        recipe: CaptureRecipeSchema,
        events: CaptureEventReplaySchema.min(1),
      })
      .strict(),
  ])
  .superRefine((snapshot, context) => {
    if (snapshot.captureId === null) return;

    let previousSequence = -1;
    for (const [index, event] of snapshot.events.entries()) {
      if (event.captureId !== snapshot.captureId) {
        context.addIssue({
          code: 'custom',
          message: 'Replay events must belong to the snapshot capture',
          path: ['events', index, 'captureId'],
        });
      }
      if (event.sequence <= previousSequence) {
        context.addIssue({
          code: 'custom',
          message: 'Replay event sequences must be strictly increasing',
          path: ['events', index, 'sequence'],
        });
      }
      previousSequence = event.sequence;
    }

    const terminalIndex = snapshot.events.findIndex(
      (event) => event.type === 'complete' || event.type === 'error',
    );
    if (snapshot.state === 'active' && terminalIndex !== -1) {
      context.addIssue({
        code: 'custom',
        message: 'Active snapshots cannot contain terminal events',
        path: ['events', terminalIndex],
      });
    }
    if (snapshot.state === 'terminal' && terminalIndex !== snapshot.events.length - 1) {
      context.addIssue({
        code: 'custom',
        message: 'Terminal snapshots must end with their only terminal event',
        path: ['events'],
      });
    }
  });

export const CaptureJobSnapshotResultSchema = CaptureJobSnapshotSchema.nullable();

export const ExportCaptureResultSchema = z
  .object({
    captureId: CaptureIdSchema,
    mode: ExportModeSchema,
    archivePath: FileSystemPathSchema,
    byteSize: ByteCountSchema,
  })
  .strict();

export const FilePreviewResultSchema = z
  .object({
    relativePath: SafeRelativePathSchema,
    content: z.string(),
    byteSize: ByteCountSchema,
    truncated: z.boolean(),
    language: z.string().max(128).nullable(),
  })
  .strict();

export const ImportCaptureResultSchema = z
  .object({
    cancelled: z.boolean(),
    capture: RecentCaptureSchema.nullable(),
  })
  .strict()
  .refine((result) => result.cancelled === (result.capture === null), {
    message: 'Cancelled imports cannot include a capture',
    path: ['capture'],
  });

export const ManageCaptureResultSchema = z
  .object({
    captureId: CaptureIdSchema,
    action: CaptureLibraryActionSchema,
    capture: RecentCaptureSchema.nullable(),
    reclaimedBytes: ByteCountSchema,
  })
  .strict();

export const PruneCaptureLibraryResultSchema = z
  .object({
    forgottenMissing: z.number().int().nonnegative(),
    deletedTrashed: z.number().int().nonnegative(),
    reclaimedBytes: ByteCountSchema,
  })
  .strict();

export const OutputDirectorySelectionResultSchema = z
  .object({
    cancelled: z.boolean(),
    path: FileSystemPathSchema.nullable(),
  })
  .strict()
  .refine((selection) => selection.cancelled === (selection.path === null), {
    message: 'Cancelled selections must have a null path',
    path: ['path'],
  });

export const IpcSuccessSchema = z
  .object({
    ok: z.literal(true),
    data: z.unknown(),
  })
  .strict();

export const IpcFailureSchema = z
  .object({
    ok: z.literal(false),
    error: SitepullErrorSchema,
  })
  .strict();

export const IpcResponseSchema = z.discriminatedUnion('ok', [IpcSuccessSchema, IpcFailureSchema]);

const StartCaptureRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.startCapture),
    payload: StartCapturePayloadSchema,
  })
  .strict();

const CancelCaptureRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.cancelCapture),
    payload: CancelCapturePayloadSchema,
  })
  .strict();

const GetCaptureJobRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.getCaptureJob),
    payload: EmptyPayloadSchema,
  })
  .strict();

const GetCaptureRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.getCapture),
    payload: GetCapturePayloadSchema,
  })
  .strict();

const ExportCaptureRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.exportCapture),
    payload: ExportCapturePayloadSchema,
  })
  .strict();

const ListRecentsRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.listRecents),
    payload: EmptyPayloadSchema,
  })
  .strict();

const ImportCaptureRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.importCapture),
    payload: EmptyPayloadSchema,
  })
  .strict();

const UpdateCaptureMetadataRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.updateCaptureMetadata),
    payload: UpdateCaptureMetadataPayloadSchema,
  })
  .strict();

const ManageCaptureRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.manageCapture),
    payload: ManageCapturePayloadSchema,
  })
  .strict();

const PruneCaptureLibraryRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.pruneCaptureLibrary),
    payload: PruneCaptureLibraryPayloadSchema,
  })
  .strict();

const SelectOutputDirectoryRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.selectOutputDirectory),
    payload: EmptyPayloadSchema,
  })
  .strict();

const ReadCaptureFileRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.readCaptureFile),
    payload: ReadCaptureFilePayloadSchema,
  })
  .strict();

const CaptureFileActionRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.captureFileAction),
    payload: CaptureFileActionPayloadSchema,
  })
  .strict();

const OpenCaptureFolderRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.openCaptureFolder),
    payload: OpenCaptureFolderPayloadSchema,
  })
  .strict();

const RevealCaptureRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.revealCaptureInFinder),
    payload: RevealCaptureInFinderPayloadSchema,
  })
  .strict();

const CopyAiContextRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.copyAiContext),
    payload: CopyAiContextPayloadSchema,
  })
  .strict();

const CopyTextRequestSchema = z
  .object({
    channel: z.literal(SITEPULL_IPC_CHANNELS.copyText),
    payload: CopyTextPayloadSchema,
  })
  .strict();

export const IpcRequestSchema = z.discriminatedUnion('channel', [
  StartCaptureRequestSchema,
  CancelCaptureRequestSchema,
  GetCaptureJobRequestSchema,
  GetCaptureRequestSchema,
  ExportCaptureRequestSchema,
  ListRecentsRequestSchema,
  ImportCaptureRequestSchema,
  UpdateCaptureMetadataRequestSchema,
  ManageCaptureRequestSchema,
  PruneCaptureLibraryRequestSchema,
  SelectOutputDirectoryRequestSchema,
  ReadCaptureFileRequestSchema,
  CaptureFileActionRequestSchema,
  OpenCaptureFolderRequestSchema,
  RevealCaptureRequestSchema,
  CopyAiContextRequestSchema,
  CopyTextRequestSchema,
]);

/** Request validators keyed by the exact channel registered in Electron main. */
export const SITEPULL_IPC_PAYLOAD_SCHEMAS = {
  [SITEPULL_IPC_CHANNELS.startCapture]: StartCapturePayloadSchema,
  [SITEPULL_IPC_CHANNELS.cancelCapture]: CancelCapturePayloadSchema,
  [SITEPULL_IPC_CHANNELS.getCaptureJob]: EmptyPayloadSchema,
  [SITEPULL_IPC_CHANNELS.getCapture]: GetCapturePayloadSchema,
  [SITEPULL_IPC_CHANNELS.exportCapture]: ExportCapturePayloadSchema,
  [SITEPULL_IPC_CHANNELS.listRecents]: EmptyPayloadSchema,
  [SITEPULL_IPC_CHANNELS.importCapture]: EmptyPayloadSchema,
  [SITEPULL_IPC_CHANNELS.updateCaptureMetadata]: UpdateCaptureMetadataPayloadSchema,
  [SITEPULL_IPC_CHANNELS.manageCapture]: ManageCapturePayloadSchema,
  [SITEPULL_IPC_CHANNELS.pruneCaptureLibrary]: PruneCaptureLibraryPayloadSchema,
  [SITEPULL_IPC_CHANNELS.selectOutputDirectory]: EmptyPayloadSchema,
  [SITEPULL_IPC_CHANNELS.readCaptureFile]: ReadCaptureFilePayloadSchema,
  [SITEPULL_IPC_CHANNELS.captureFileAction]: CaptureFileActionPayloadSchema,
  [SITEPULL_IPC_CHANNELS.openCaptureFolder]: OpenCaptureFolderPayloadSchema,
  [SITEPULL_IPC_CHANNELS.revealCaptureInFinder]: RevealCaptureInFinderPayloadSchema,
  [SITEPULL_IPC_CHANNELS.copyAiContext]: CopyAiContextPayloadSchema,
  [SITEPULL_IPC_CHANNELS.copyText]: CopyTextPayloadSchema,
} as const;

export const IpcCaptureEventPayloadSchema = CaptureEventSchema;
export const IpcCaptureManifestResultSchema = CaptureManifestSchema;
export const IpcRecentsResultSchema = RecentsIndexSchema;
export const IpcCaptureSummaryResultSchema = CaptureResultSummarySchema;

export const SystemActionResultSchema = z
  .object({
    completed: z.boolean(),
  })
  .strict();

export type SitepullIpcChannel = (typeof SITEPULL_IPC_CHANNELS)[keyof typeof SITEPULL_IPC_CHANNELS];

export type IpcResult<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: SitepullError };

/** The only capabilities exposed by the Electron preload bridge. */
export interface SitepullDesktopApi {
  readonly startCapture: (payload: StartCapturePayload) => Promise<IpcResult<StartCaptureResult>>;
  readonly cancelCapture: (
    payload: CancelCapturePayload,
  ) => Promise<IpcResult<CancelCaptureResult>>;
  readonly getCaptureJob: () => Promise<IpcResult<CaptureJobSnapshot | null>>;
  readonly getCapture: (
    payload: GetCapturePayload,
  ) => Promise<IpcResult<z.infer<typeof CaptureManifestSchema>>>;
  readonly exportCapture: (
    payload: ExportCapturePayload,
  ) => Promise<IpcResult<ExportCaptureResult>>;
  readonly listRecents: () => Promise<IpcResult<z.infer<typeof RecentsIndexSchema>>>;
  readonly importCapture: () => Promise<IpcResult<ImportCaptureResult>>;
  readonly updateCaptureMetadata: (
    payload: UpdateCaptureMetadataPayload,
  ) => Promise<IpcResult<z.infer<typeof RecentCaptureSchema>>>;
  readonly manageCapture: (
    payload: ManageCapturePayload,
  ) => Promise<IpcResult<ManageCaptureResult>>;
  readonly pruneCaptureLibrary: (
    payload?: PruneCaptureLibraryPayload,
  ) => Promise<IpcResult<PruneCaptureLibraryResult>>;
  readonly selectOutputDirectory: () => Promise<IpcResult<OutputDirectorySelectionResult>>;
  readonly readCaptureFile: (
    payload: ReadCaptureFilePayload,
  ) => Promise<IpcResult<FilePreviewResult>>;
  readonly captureFileAction: (
    payload: CaptureFileActionPayload,
  ) => Promise<IpcResult<SystemActionResult>>;
  readonly openCaptureFolder: (
    payload: CaptureReferencePayload,
  ) => Promise<IpcResult<SystemActionResult>>;
  readonly revealCaptureInFinder: (
    payload: CaptureReferencePayload,
  ) => Promise<IpcResult<SystemActionResult>>;
  readonly copyAiContext: (
    payload: CaptureReferencePayload,
  ) => Promise<IpcResult<SystemActionResult>>;
  readonly copyText: (payload: CopyTextPayload) => Promise<IpcResult<SystemActionResult>>;
  readonly onCaptureEvent: (
    listener: (event: z.infer<typeof CaptureEventSchema>) => void,
  ) => () => void;
}

export type StartCapturePayload = z.infer<typeof StartCapturePayloadSchema>;
export type CaptureReferencePayload = z.infer<typeof CaptureReferencePayloadSchema>;
export type CancelCapturePayload = z.infer<typeof CancelCapturePayloadSchema>;
export type GetCapturePayload = z.infer<typeof GetCapturePayloadSchema>;
export type ExportMode = z.infer<typeof ExportModeSchema>;
export type ExportCapturePayload = z.infer<typeof ExportCapturePayloadSchema>;
export type ReadCaptureFilePayload = z.infer<typeof ReadCaptureFilePayloadSchema>;
export type UpdateCaptureMetadataPayload = z.infer<typeof UpdateCaptureMetadataPayloadSchema>;
export type CaptureLibraryAction = z.infer<typeof CaptureLibraryActionSchema>;
export type ManageCapturePayload = z.infer<typeof ManageCapturePayloadSchema>;
export type PruneCaptureLibraryPayload = z.infer<typeof PruneCaptureLibraryPayloadSchema>;
export type CaptureFileAction = z.infer<typeof CaptureFileActionSchema>;
export type CaptureFileActionPayload = z.infer<typeof CaptureFileActionPayloadSchema>;
export type CopyTextPayload = z.infer<typeof CopyTextPayloadSchema>;
export type StartCaptureResult = z.infer<typeof StartCaptureResultSchema>;
export type CancelCaptureResult = z.infer<typeof CancelCaptureResultSchema>;
export type CaptureJobSnapshot = z.infer<typeof CaptureJobSnapshotSchema>;
export type ExportCaptureResult = z.infer<typeof ExportCaptureResultSchema>;
export type FilePreviewResult = z.infer<typeof FilePreviewResultSchema>;
export type ImportCaptureResult = z.infer<typeof ImportCaptureResultSchema>;
export type ManageCaptureResult = z.infer<typeof ManageCaptureResultSchema>;
export type PruneCaptureLibraryResult = z.infer<typeof PruneCaptureLibraryResultSchema>;
export type OutputDirectorySelectionResult = z.infer<typeof OutputDirectorySelectionResultSchema>;
export type IpcSuccess = z.infer<typeof IpcSuccessSchema>;
export type IpcFailure = z.infer<typeof IpcFailureSchema>;
export type IpcResponse = z.infer<typeof IpcResponseSchema>;
export type IpcRequest = z.infer<typeof IpcRequestSchema>;
export type SystemActionResult = z.infer<typeof SystemActionResultSchema>;
