import { mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ProjectWriter, listFilesRecursively } from './project.js';
import { ResourceStore } from './resource-store.js';
import { sha256Hex } from './resources.js';

const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import('node:fs/promises');
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('ResourceStore', () => {
  it('serializes concurrent records for one URL without losing page references or writing an orphan', async () => {
    const root = path.join(os.tmpdir(), `sitepull-resource-store-${crypto.randomUUID()}`);
    roots.push(root);
    await mkdir(root);
    const writer = await ProjectWriter.create(root, 'https://example.com');
    const store = new ResourceStore(writer);
    const firstBody = Buffer.alloc(1024 * 1024, 0x61);
    const secondBody = Buffer.alloc(1024 * 1024, 0x62);
    const shared = {
      originalUrl: 'https://example.com/shared.css',
      finalUrl: 'https://example.com/shared.css',
      status: 200,
      contentType: 'text/css',
      headers: { 'content-type': 'text/css' },
    } as const;

    const results = await Promise.all([
      store.record({ ...shared, body: firstBody, referencedByPage: 'https://example.com/a' }),
      store.record({ ...shared, body: secondBody, referencedByPage: 'https://example.com/b' }),
    ]);

    expect(results.filter((result) => result.newlyWritten)).toHaveLength(1);
    expect(store.entries()).toEqual([
      expect.objectContaining({
        originalUrl: shared.originalUrl,
        sha256: sha256Hex(firstBody),
        referencedByPages: ['https://example.com/a', 'https://example.com/b'],
        captured: true,
      }),
    ]);
    expect(store.uniqueAssetCount).toBe(1);
    expect(
      (await listFilesRecursively(writer.stagingRoot)).filter((file) => file !== 'logs'),
    ).toHaveLength(1);
  });
});
