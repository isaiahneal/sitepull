import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import {
  CaptureManifestSchema,
  SafeRelativePathSchema,
  ScenarioStatesManifestSchema,
  type CaptureManifest,
} from '@sitepull/contracts';

import { loadCore } from './core.js';
import { DesktopError } from './errors.js';

interface RegisteredCapture {
  readonly root: string;
  readonly device: number;
  readonly inode: number;
}

export interface InspectedCapture {
  readonly root: string;
  readonly manifest: CaptureManifest;
}

export interface CapturePreviewFile {
  readonly filePath: string;
  readonly contentType: string | null;
  readonly kind: 'screenshot' | 'image' | 'svg' | 'icon';
}

const MAX_MANIFEST_BYTES = 25 * 1024 * 1024;

function validationError(message: string): DesktopError {
  return new DesktopError({
    code: 'PATH_TRAVERSAL',
    message,
    stage: 'validation',
  });
}

async function inspectCaptureRoot(root: string): Promise<RegisteredCapture> {
  const requestedRoot = path.resolve(root);
  const entry = await lstat(requestedRoot);
  const canonicalRoot = await realpath(requestedRoot);
  if (!entry.isDirectory() || entry.isSymbolicLink() || canonicalRoot !== requestedRoot) {
    throw validationError('The capture folder is not a trusted directory.');
  }
  return { root: canonicalRoot, device: entry.dev, inode: entry.ino };
}

async function readManifestAtRoot(record: RegisteredCapture): Promise<CaptureManifest> {
  const { resolvePathWithoutSymlinks } = await loadCore();
  const manifestPath = await resolvePathWithoutSymlinks(record.root, 'manifest.json');
  const manifestStats = await stat(manifestPath);
  if (!manifestStats.isFile() || manifestStats.size > MAX_MANIFEST_BYTES) {
    throw validationError('The capture manifest is missing or unexpectedly large.');
  }
  return CaptureManifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
}

/** Returns the exact files listed in the capture manifest. */
export function manifestReferencedPaths(manifest: CaptureManifest): ReadonlySet<string> {
  const paths = new Set<string>([
    manifest.artifacts.readme,
    manifest.artifacts.aiContext,
    manifest.artifacts.sitepullMetadata,
    manifest.artifacts.manifest,
    'assets/manifest.json',
    'logs/sitepull.jsonl',
    ...Object.values(manifest.designFiles),
  ]);
  for (const page of manifest.pages) {
    if (page.files !== null) {
      for (const filePath of Object.values(page.files)) {
        if (filePath !== undefined) paths.add(filePath);
      }
    }
    for (const screenshot of page.screenshots) {
      paths.add(screenshot.viewportPath);
      paths.add(screenshot.fullPagePath);
    }
  }
  for (const resource of manifest.resources) {
    if (resource.captured && resource.localPath !== null) paths.add(resource.localPath);
  }
  for (const component of manifest.design.components) {
    for (const example of component.examples) {
      if (example.screenshotPath !== undefined) paths.add(example.screenshotPath);
    }
  }
  return paths;
}

export class CaptureRegistry {
  readonly #captures = new Map<string, RegisteredCapture>();

  async registerCompleted(
    captureId: string,
    outputDirectory: string,
    manifest: CaptureManifest,
  ): Promise<void> {
    const parsedManifest = CaptureManifestSchema.parse(manifest);
    if (parsedManifest.captureId !== captureId) {
      throw new DesktopError({
        code: 'INTERNAL_ERROR',
        message: 'The completed capture identity did not match its manifest.',
        stage: 'building-project',
      });
    }
    this.#captures.set(captureId, await inspectCaptureRoot(outputDirectory));
  }

  async registerExisting(captureId: string, outputDirectory: string): Promise<boolean> {
    try {
      const record = await inspectCaptureRoot(outputDirectory);
      const manifest = await readManifestAtRoot(record);
      if (manifest.captureId !== captureId) return false;
      this.#captures.set(captureId, record);
      return true;
    } catch {
      this.#captures.delete(captureId);
      return false;
    }
  }

  async inspectExisting(outputDirectory: string): Promise<InspectedCapture> {
    const record = await inspectCaptureRoot(outputDirectory);
    const manifest = await readManifestAtRoot(record);
    return { root: record.root, manifest };
  }

  unregister(captureId: string): void {
    this.#captures.delete(captureId);
  }

  async rootFor(captureId: string): Promise<string> {
    const registered = this.#captures.get(captureId);
    if (registered === undefined) {
      throw new DesktopError({
        code: 'INTERNAL_ERROR',
        message: 'This capture is unavailable or is no longer registered.',
        stage: 'validation',
      });
    }

    try {
      const current = await lstat(registered.root);
      const canonical = await realpath(registered.root);
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== registered.device ||
        current.ino !== registered.inode ||
        canonical !== registered.root
      ) {
        throw new Error('Capture root identity changed');
      }
      return registered.root;
    } catch (error) {
      this.#captures.delete(captureId);
      throw new DesktopError({
        code: 'PATH_TRAVERSAL',
        message: 'The capture folder was moved, replaced, or deleted.',
        stage: 'validation',
        details: { cause: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  async resolveRelative(captureId: string, relativePath: string): Promise<string> {
    const parsedPath = SafeRelativePathSchema.parse(relativePath);
    const root = await this.rootFor(captureId);
    const { resolvePathWithoutSymlinks } = await loadCore();
    return resolvePathWithoutSymlinks(root, parsedPath);
  }

  async #isStateArtifact(manifest: CaptureManifest, relativePath: string): Promise<boolean> {
    const [prefix, pageId, folder] = relativePath.split('/');
    if (prefix !== 'pages' || folder !== 'states') return false;
    const indexPath = manifest.pages.find((page) => page.id === pageId)?.files?.scenarioStates;
    if (indexPath === undefined) return false;
    const filePath = await this.resolveRelative(manifest.captureId, indexPath);
    const info = await stat(filePath);
    if (!info.isFile() || info.size > 10 * 1024 * 1024) return false;
    const index = ScenarioStatesManifestSchema.parse(JSON.parse(await readFile(filePath, 'utf8')));
    return [...index.baseStates, ...index.states].some((state) =>
      [
        state.elementsPath,
        state.documentPath,
        state.renderedHtmlPath,
        state.screenshotPath,
      ].includes(relativePath),
    );
  }

  async resolveManifestFile(captureId: string, relativePath: string): Promise<string> {
    const parsedPath = SafeRelativePathSchema.parse(relativePath);
    const manifest = await this.readManifest(captureId);
    if (
      !manifestReferencedPaths(manifest).has(parsedPath) &&
      !(await this.#isStateArtifact(manifest, parsedPath))
    ) {
      throw validationError('The requested path is not referenced by this capture manifest.');
    }
    const filePath = await this.resolveRelative(captureId, parsedPath);
    const fileStats = await lstat(filePath);
    if (!fileStats.isFile() || fileStats.isSymbolicLink()) {
      throw validationError('The requested capture file is unavailable or untrusted.');
    }
    return filePath;
  }

  async resolvePreviewFile(captureId: string, relativePath: string): Promise<CapturePreviewFile> {
    const parsedPath = SafeRelativePathSchema.parse(relativePath);
    const manifest = await this.readManifest(captureId);
    const isScreenshot = manifest.pages.some((page) =>
      page.screenshots.some(
        (screenshot) =>
          screenshot.viewportPath === parsedPath || screenshot.fullPagePath === parsedPath,
      ),
    );
    if (
      isScreenshot ||
      (parsedPath.endsWith('/screenshot.png') &&
        (await this.#isStateArtifact(manifest, parsedPath)))
    ) {
      return {
        filePath: await this.resolveManifestFile(captureId, parsedPath),
        contentType: 'image/png',
        kind: 'screenshot',
      };
    }

    const resource = manifest.resources.find(
      (entry) => entry.captured && entry.localPath === parsedPath,
    );
    if (
      !resource ||
      (resource.kind !== 'image' && resource.kind !== 'svg' && resource.kind !== 'icon')
    ) {
      throw validationError('The requested capture file is not a previewable image asset.');
    }
    return {
      filePath: await this.resolveManifestFile(captureId, parsedPath),
      contentType: resource.contentType,
      kind: resource.kind,
    };
  }

  async readManifest(captureId: string): Promise<CaptureManifest> {
    const manifestPath = await this.resolveRelative(captureId, 'manifest.json');
    const manifestStats = await stat(manifestPath);
    if (!manifestStats.isFile() || manifestStats.size > MAX_MANIFEST_BYTES) {
      throw new DesktopError({
        code: 'INTERNAL_ERROR',
        message: 'The capture manifest is missing or unexpectedly large.',
        stage: 'validation',
      });
    }
    const manifest = CaptureManifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    if (manifest.captureId !== captureId) {
      throw new DesktopError({
        code: 'PATH_TRAVERSAL',
        message: 'The capture manifest identity does not match the registered folder.',
        stage: 'validation',
      });
    }
    return {
      ...manifest,
      summary: { ...manifest.summary, outputDirectory: path.dirname(manifestPath) },
    };
  }
}
