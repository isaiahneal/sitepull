import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  CaptureRecipeSchema,
  ManageCaptureResultSchema,
  PruneCaptureLibraryResultSchema,
  RecentCaptureSchema,
  RecentsIndexSchema,
  UpdateCaptureMetadataPayloadSchema,
  type CaptureRecipe,
  type ManageCaptureResult,
  type PruneCaptureLibraryResult,
  type RecentCapture,
  type RecentsIndex,
  type UpdateCaptureMetadataPayload,
} from '@sitepull/contracts';

import { DesktopError } from './errors.js';

const MAX_LIBRARY_CAPTURES = 1_000;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;

function emptyIndex(): RecentsIndex {
  return RecentsIndexSchema.parse({
    schemaVersion: 3,
    updatedAt: new Date().toISOString(),
    lastUsedRecipe: null,
    captures: [],
  });
}

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

function libraryError(message: string): DesktopError {
  return new DesktopError({
    code: 'INTERNAL_ERROR',
    message,
    stage: 'validation',
  });
}

function isPathInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return (
    relative !== '' &&
    relative !== '..' &&
    !path.isAbsolute(relative) &&
    !relative.startsWith(`..${path.sep}`)
  );
}

async function directoryAvailability(
  capture: RecentCapture,
): Promise<'available' | 'missing' | 'trashed'> {
  try {
    const requestedPath = path.resolve(capture.outputPath);
    const entry = await lstat(requestedPath);
    if (!entry.isDirectory() || entry.isSymbolicLink()) return 'missing';
    if ((await realpath(requestedPath)) !== requestedPath) return 'missing';
    return capture.trashedAt == null ? 'available' : 'trashed';
  } catch {
    return 'missing';
  }
}

function normalizeCapture(capture: RecentCapture): RecentCapture {
  return RecentCaptureSchema.parse({
    ...capture,
    origin: capture.origin ?? 'created',
    displayName: capture.displayName ?? null,
    tags: capture.tags ?? [],
    skippedRoutes: capture.skippedRoutes ?? [],
    trashedAt: capture.trashedAt ?? null,
    originalOutputPath: capture.originalOutputPath ?? null,
  });
}

export class RecentsStore {
  readonly #indexPath: string;
  readonly #trashDirectory: string;
  #queue: Promise<void> = Promise.resolve();

  constructor(indexPath: string, trashDirectory?: string) {
    this.#indexPath = path.resolve(indexPath);
    this.#trashDirectory = path.resolve(
      trashDirectory ?? path.join(path.dirname(this.#indexPath), 'Capture Trash'),
    );
  }

  async list(): Promise<RecentsIndex> {
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      let changed = index.schemaVersion !== 3;
      const captures: RecentCapture[] = [];
      for (const storedCapture of index.captures) {
        const capture = normalizeCapture(storedCapture);
        const availability = await directoryAvailability(capture);
        changed ||= availability !== capture.availability;
        captures.push(RecentCaptureSchema.parse({ ...capture, availability }));
      }
      const refreshed = RecentsIndexSchema.parse({
        ...index,
        schemaVersion: 3,
        updatedAt: changed ? new Date().toISOString() : index.updatedAt,
        captures,
      });
      if (changed) await this.#writeUnlocked(refreshed);
      return refreshed;
    });
  }

  async upsert(capture: RecentCapture): Promise<RecentsIndex> {
    const parsedCapture = RecentCaptureSchema.parse(capture);
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      const next = this.#upsertUnlocked(index, parsedCapture);
      await this.#writeUnlocked(next);
      return next;
    });
  }

  async importCapture(capture: RecentCapture): Promise<RecentCapture> {
    const parsedCapture = normalizeCapture({ ...capture, origin: 'imported', recipe: null });
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      const existing = index.captures.find((entry) => entry.captureId === parsedCapture.captureId);
      if (
        existing !== undefined &&
        path.resolve(existing.outputPath) !== path.resolve(parsedCapture.outputPath)
      ) {
        throw libraryError(
          'A different capture with this identifier is already present in the library.',
        );
      }
      if (existing?.availability === 'trashed' || existing?.trashedAt != null) {
        throw libraryError('Restore this capture from Sitepull Trash instead of importing it.');
      }
      const imported =
        existing === undefined
          ? parsedCapture
          : normalizeCapture({
              ...parsedCapture,
              origin: existing.origin ?? 'created',
              recipe: existing.recipe,
              displayName: existing.displayName ?? null,
              tags: existing.tags ?? [],
            });
      const next = this.#upsertUnlocked(index, imported);
      await this.#writeUnlocked(next);
      return normalizeCapture(
        next.captures.find((entry) => entry.captureId === imported.captureId) ?? imported,
      );
    });
  }

  async updateMetadata(payload: UpdateCaptureMetadataPayload): Promise<RecentCapture> {
    const parsed = UpdateCaptureMetadataPayloadSchema.parse(payload);
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      const captureIndex = index.captures.findIndex(
        (capture) => capture.captureId === parsed.captureId,
      );
      if (captureIndex === -1) throw libraryError('This capture is no longer in the library.');
      const updated = normalizeCapture({
        ...index.captures[captureIndex]!,
        displayName: parsed.displayName,
        tags: parsed.tags,
      });
      const captures = [...index.captures];
      captures[captureIndex] = updated;
      await this.#writeUnlocked(
        RecentsIndexSchema.parse({
          ...index,
          schemaVersion: 3,
          updatedAt: new Date().toISOString(),
          captures,
        }),
      );
      return updated;
    });
  }

  async rememberRecipe(recipe: CaptureRecipe): Promise<RecentsIndex> {
    const parsedRecipe = CaptureRecipeSchema.parse(recipe);
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      const next = RecentsIndexSchema.parse({
        ...index,
        schemaVersion: 3,
        updatedAt: new Date().toISOString(),
        lastUsedRecipe: parsedRecipe,
      });
      await this.#writeUnlocked(next);
      return next;
    });
  }

  async forget(captureId: string): Promise<ManageCaptureResult> {
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      this.#requireCapture(index, captureId);
      const next = RecentsIndexSchema.parse({
        ...index,
        schemaVersion: 3,
        updatedAt: new Date().toISOString(),
        captures: index.captures.filter((entry) => entry.captureId !== captureId),
      });
      await this.#writeUnlocked(next);
      return ManageCaptureResultSchema.parse({
        captureId,
        action: 'forget',
        capture: null,
        reclaimedBytes: 0,
      });
    });
  }

  async trash(captureId: string, trustedRoot: string): Promise<ManageCaptureResult> {
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      const capture = normalizeCapture(this.#requireCapture(index, captureId));
      const canonicalRoot = await this.#assertMovableCaptureRoot(capture, trustedRoot);
      const trashRoot = await this.#ensureTrashDirectory();
      const target = path.join(
        trashRoot,
        `${capture.captureId}-${Date.now()}-${randomUUID().slice(0, 8)}`,
      );
      try {
        await rename(canonicalRoot, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
          throw libraryError(
            'This capture is on another volume and cannot enter Sitepull Trash. Use Forget to leave its files untouched.',
          );
        }
        throw error;
      }

      const updated = normalizeCapture({
        ...capture,
        outputPath: target,
        availability: 'trashed',
        trashedAt: new Date().toISOString(),
        originalOutputPath: canonicalRoot,
      });
      const next = this.#replaceCapture(index, updated);
      try {
        await this.#writeUnlocked(next);
      } catch (error) {
        await rename(target, canonicalRoot).catch(() => undefined);
        throw error;
      }
      return ManageCaptureResultSchema.parse({
        captureId,
        action: 'trash',
        capture: updated,
        reclaimedBytes: 0,
      });
    });
  }

  async restore(captureId: string): Promise<ManageCaptureResult> {
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      const capture = normalizeCapture(this.#requireCapture(index, captureId));
      if (capture.trashedAt == null || capture.originalOutputPath == null) {
        throw libraryError('This capture is not in Sitepull Trash.');
      }
      const source = await this.#assertManagedTrashPath(capture.outputPath);
      const destination = path.resolve(capture.originalOutputPath);
      await this.#assertRestoreDestination(destination);
      await rename(source, destination);

      const updated = normalizeCapture({
        ...capture,
        outputPath: destination,
        availability: 'available',
        trashedAt: null,
        originalOutputPath: null,
      });
      const next = this.#replaceCapture(index, updated);
      try {
        await this.#writeUnlocked(next);
      } catch (error) {
        await rename(destination, source).catch(() => undefined);
        throw error;
      }
      return ManageCaptureResultSchema.parse({
        captureId,
        action: 'restore',
        capture: updated,
        reclaimedBytes: 0,
      });
    });
  }

  async deletePermanently(captureId: string): Promise<ManageCaptureResult> {
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      const capture = normalizeCapture(this.#requireCapture(index, captureId));
      if (capture.trashedAt == null) {
        throw libraryError('Move this capture to Sitepull Trash before deleting it permanently.');
      }
      const managedPath = await this.#assertManagedTrashPath(capture.outputPath);
      await rm(managedPath, { recursive: true, force: false, maxRetries: 2, retryDelay: 100 });
      const next = RecentsIndexSchema.parse({
        ...index,
        schemaVersion: 3,
        updatedAt: new Date().toISOString(),
        captures: index.captures.filter((entry) => entry.captureId !== captureId),
      });
      await this.#writeUnlocked(next);
      return ManageCaptureResultSchema.parse({
        captureId,
        action: 'delete',
        capture: null,
        reclaimedBytes: capture.byteSize,
      });
    });
  }

  async prune(olderThanDays: number): Promise<PruneCaptureLibraryResult> {
    return this.#exclusive(async () => {
      const index = await this.#readUnlocked();
      const cutoff = Date.now() - olderThanDays * 24 * 60 * 60 * 1_000;
      let forgottenMissing = 0;
      let deletedTrashed = 0;
      let reclaimedBytes = 0;
      const retained: RecentCapture[] = [];

      for (const storedCapture of index.captures) {
        const capture = normalizeCapture(storedCapture);
        const availability = await directoryAvailability(capture);
        if (capture.trashedAt != null && new Date(capture.trashedAt).getTime() <= cutoff) {
          try {
            const managedPath = await this.#assertManagedTrashPath(capture.outputPath);
            await rm(managedPath, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
          deletedTrashed += 1;
          reclaimedBytes += capture.byteSize;
          continue;
        }
        if (availability === 'missing' && capture.trashedAt == null) {
          forgottenMissing += 1;
          continue;
        }
        retained.push(RecentCaptureSchema.parse({ ...capture, availability }));
      }

      if (forgottenMissing > 0 || deletedTrashed > 0) {
        await this.#writeUnlocked(
          RecentsIndexSchema.parse({
            ...index,
            schemaVersion: 3,
            updatedAt: new Date().toISOString(),
            captures: retained,
          }),
        );
      }
      return PruneCaptureLibraryResultSchema.parse({
        forgottenMissing,
        deletedTrashed,
        reclaimedBytes,
      });
    });
  }

  #upsertUnlocked(index: RecentsIndex, capture: RecentCapture): RecentsIndex {
    const previous = index.captures.find((entry) => entry.captureId === capture.captureId);
    const normalized = normalizeCapture({
      ...capture,
      origin: capture.origin ?? previous?.origin ?? 'created',
      displayName:
        capture.displayName === undefined ? (previous?.displayName ?? null) : capture.displayName,
      tags: capture.tags === undefined ? (previous?.tags ?? []) : capture.tags,
      skippedRoutes:
        capture.skippedRoutes === undefined
          ? (previous?.skippedRoutes ?? [])
          : capture.skippedRoutes,
      trashedAt: capture.trashedAt ?? null,
      originalOutputPath: capture.originalOutputPath ?? null,
    });
    const captures = [
      normalized,
      ...index.captures.filter((entry) => entry.captureId !== normalized.captureId),
    ]
      .sort((left, right) => right.capturedAt.localeCompare(left.capturedAt))
      .slice(0, MAX_LIBRARY_CAPTURES);
    return RecentsIndexSchema.parse({
      schemaVersion: 3,
      updatedAt: new Date().toISOString(),
      lastUsedRecipe: index.lastUsedRecipe,
      captures,
    });
  }

  #replaceCapture(index: RecentsIndex, capture: RecentCapture): RecentsIndex {
    return RecentsIndexSchema.parse({
      ...index,
      schemaVersion: 3,
      updatedAt: new Date().toISOString(),
      captures: index.captures.map((entry) =>
        entry.captureId === capture.captureId ? capture : entry,
      ),
    });
  }

  #requireCapture(index: RecentsIndex, captureId: string): RecentCapture {
    const capture = index.captures.find((entry) => entry.captureId === captureId);
    if (capture === undefined) throw libraryError('This capture is no longer in the library.');
    return capture;
  }

  async #assertMovableCaptureRoot(capture: RecentCapture, trustedRoot: string): Promise<string> {
    if (capture.trashedAt != null) throw libraryError('This capture is already in Sitepull Trash.');
    const requested = path.resolve(capture.outputPath);
    const trusted = path.resolve(trustedRoot);
    const entry = await lstat(requested);
    const canonical = await realpath(requested);
    if (
      requested !== trusted ||
      canonical !== trusted ||
      !entry.isDirectory() ||
      entry.isSymbolicLink()
    ) {
      throw libraryError('The capture folder identity changed before it could be moved.');
    }
    if (
      canonical === path.parse(canonical).root ||
      canonical === path.resolve(os.homedir()) ||
      isPathInside(canonical, path.resolve(os.homedir())) ||
      canonical === this.#trashDirectory ||
      isPathInside(canonical, this.#indexPath) ||
      isPathInside(canonical, this.#trashDirectory)
    ) {
      throw libraryError('Sitepull refuses to move a broad or application-owned directory.');
    }
    return canonical;
  }

  async #ensureTrashDirectory(): Promise<string> {
    await mkdir(this.#trashDirectory, { recursive: true, mode: 0o700 });
    const entry = await lstat(this.#trashDirectory);
    const canonical = await realpath(this.#trashDirectory);
    if (!entry.isDirectory() || entry.isSymbolicLink() || canonical !== this.#trashDirectory) {
      throw libraryError('Sitepull Trash is not a trusted local directory.');
    }
    return canonical;
  }

  async #assertManagedTrashPath(candidate: string): Promise<string> {
    const trashRoot = await this.#ensureTrashDirectory();
    const requested = path.resolve(candidate);
    const entry = await lstat(requested);
    const canonical = await realpath(requested);
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      canonical !== requested ||
      !isPathInside(trashRoot, canonical)
    ) {
      throw libraryError('Sitepull will only delete captures inside its managed Trash directory.');
    }
    return canonical;
  }

  async #assertRestoreDestination(destination: string): Promise<void> {
    try {
      await lstat(destination);
      throw libraryError('The original capture path is already occupied.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(destination);
    await mkdir(parent, { recursive: true });
    const parentEntry = await lstat(parent);
    const canonicalParent = await realpath(parent);
    if (
      !parentEntry.isDirectory() ||
      parentEntry.isSymbolicLink() ||
      path.join(canonicalParent, path.basename(destination)) !== destination
    ) {
      throw libraryError('The original capture parent is no longer a trusted directory.');
    }
  }

  #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(operation, operation);
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #readUnlocked(): Promise<RecentsIndex> {
    try {
      const indexStats = await stat(this.#indexPath);
      if (!indexStats.isFile() || indexStats.size > MAX_INDEX_BYTES) return emptyIndex();
      const parsed = RecentsIndexSchema.safeParse(
        parseJson(await readFile(this.#indexPath, 'utf8')),
      );
      return parsed.success ? parsed.data : emptyIndex();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyIndex();
      if (error instanceof SyntaxError) return emptyIndex();
      throw error;
    }
  }

  async #writeUnlocked(index: RecentsIndex): Promise<void> {
    await mkdir(path.dirname(this.#indexPath), { recursive: true });
    const temporaryPath = `${this.#indexPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(index, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      });
      await rename(temporaryPath, this.#indexPath);
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  }
}
