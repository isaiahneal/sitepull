import { copyFile, lstat, open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { clipboard, dialog, shell, type BrowserWindow } from 'electron';
import {
  CopyTextPayloadSchema,
  FilePreviewResultSchema,
  SystemActionResultSchema,
  type CaptureFileActionPayload,
  type CopyTextPayload,
  type FilePreviewResult,
  type ReadCaptureFilePayload,
  type SystemActionResult,
} from '@sitepull/contracts';

import type { CaptureRegistry } from './capture-registry.js';
import { DesktopError } from './errors.js';

const PREVIEW_LANGUAGES = new Map<string, string>([
  ['.css', 'css'],
  ['.html', 'html'],
  ['.js', 'javascript'],
  ['.json', 'json'],
  ['.jsonl', 'json'],
  ['.map', 'json'],
  ['.md', 'markdown'],
  ['.mjs', 'javascript'],
  ['.svg', 'xml'],
  ['.txt', 'plaintext'],
  ['.xml', 'xml'],
  ['.yaml', 'yaml'],
  ['.yml', 'yaml'],
]);

function languageFor(relativePath: string): string | null {
  return PREVIEW_LANGUAGES.get(path.extname(relativePath).toLowerCase()) ?? null;
}

function decodeUtf8(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new DesktopError({
      code: 'INTERNAL_ERROR',
      message: 'This file is binary or is not valid UTF-8 text.',
      stage: 'validation',
    });
  }
}

export async function readCaptureFile(
  registry: CaptureRegistry,
  payload: ReadCaptureFilePayload,
): Promise<FilePreviewResult> {
  const language = languageFor(payload.relativePath);
  if (language === null) {
    throw new DesktopError({
      code: 'INTERNAL_ERROR',
      message: 'Sitepull does not preview this binary file type as text.',
      stage: 'validation',
    });
  }

  const filePath = await registry.resolveManifestFile(payload.captureId, payload.relativePath);
  const fileStats = await stat(filePath);
  if (!fileStats.isFile()) {
    throw new DesktopError({
      code: 'INTERNAL_ERROR',
      message: 'The requested capture file is unavailable.',
      stage: 'validation',
    });
  }

  const bytesToRead = Math.min(fileStats.size, payload.maxBytes);
  const handle = await open(filePath, 'r');
  let content: Buffer;
  try {
    content = Buffer.alloc(bytesToRead);
    await handle.read(content, 0, bytesToRead, 0);
  } finally {
    await handle.close();
  }

  return FilePreviewResultSchema.parse({
    relativePath: payload.relativePath,
    content: decodeUtf8(content),
    byteSize: fileStats.size,
    truncated: fileStats.size > payload.maxBytes,
    language,
  });
}

export async function copyAiContext(
  registry: CaptureRegistry,
  captureId: string,
): Promise<SystemActionResult> {
  const manifest = await registry.readManifest(captureId);
  const contextPath = await registry.resolveManifestFile(captureId, manifest.artifacts.aiContext);
  const contextStats = await stat(contextPath);
  if (!contextStats.isFile() || contextStats.size > 5 * 1024 * 1024) {
    throw new DesktopError({
      code: 'INTERNAL_ERROR',
      message: 'AI_CONTEXT.md is missing or unexpectedly large.',
      stage: 'validation',
    });
  }
  await clipboard.writeText(await readFile(contextPath, 'utf8'));
  return SystemActionResultSchema.parse({ completed: true });
}

export async function copyText(payload: CopyTextPayload): Promise<SystemActionResult> {
  const parsed = CopyTextPayloadSchema.parse(payload);
  await clipboard.writeText(parsed.text);
  return SystemActionResultSchema.parse({ completed: true });
}

export async function captureFileAction(
  registry: CaptureRegistry,
  window: BrowserWindow,
  payload: CaptureFileActionPayload,
): Promise<SystemActionResult> {
  const filePath = await registry.resolveManifestFile(payload.captureId, payload.relativePath);

  if (payload.action === 'reveal') {
    shell.showItemInFolder(filePath);
    return SystemActionResultSchema.parse({ completed: true });
  }
  if (payload.action === 'copy-path') {
    await clipboard.writeText(filePath);
    return SystemActionResultSchema.parse({ completed: true });
  }
  const extension = path.extname(filePath).replace(/^\./u, '').toLowerCase();
  const selection = await dialog.showSaveDialog(window, {
    title: 'Save a Copy',
    buttonLabel: 'Save Copy',
    defaultPath: path.basename(filePath),
    ...(extension === ''
      ? {}
      : { filters: [{ name: 'Original file type', extensions: [extension] }] }),
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
  if (selection.canceled || selection.filePath === undefined) {
    return SystemActionResultSchema.parse({ completed: false });
  }

  const destination = path.resolve(selection.filePath);
  if (destination === filePath) {
    throw new DesktopError({
      code: 'INTERNAL_ERROR',
      message: 'Choose a different destination for the copied file.',
      stage: 'validation',
    });
  }
  try {
    const destinationEntry = await lstat(destination);
    if (!destinationEntry.isFile() || destinationEntry.isSymbolicLink()) {
      throw new DesktopError({
        code: 'PATH_TRAVERSAL',
        message: 'Sitepull will not replace a directory, symbolic link, or special file.',
        stage: 'validation',
      });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await copyFile(filePath, destination);
  return SystemActionResultSchema.parse({ completed: true });
}

export async function openCaptureFolder(
  registry: CaptureRegistry,
  captureId: string,
): Promise<SystemActionResult> {
  const root = await registry.rootFor(captureId);
  const errorMessage = await shell.openPath(root);
  if (errorMessage !== '') {
    throw new DesktopError({
      code: 'INTERNAL_ERROR',
      message: `The system file browser could not open the capture folder: ${errorMessage}`,
      stage: 'validation',
    });
  }
  return SystemActionResultSchema.parse({ completed: true });
}

export async function revealCaptureInFinder(
  registry: CaptureRegistry,
  captureId: string,
): Promise<SystemActionResult> {
  shell.showItemInFolder(await registry.rootFor(captureId));
  return SystemActionResultSchema.parse({ completed: true });
}
