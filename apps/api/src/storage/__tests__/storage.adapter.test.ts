import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalStorageAdapter, StorageObjectNotFoundError } from '../storage.adapter';

describe('LocalStorageAdapter', () => {
  let tempDir = '';
  let adapter: LocalStorageAdapter;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mca-storage-test-'));
    adapter = new LocalStorageAdapter(tempDir);
  });

  afterAll(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('writes, checks, reads, and deletes objects under nested keys', async () => {
    const payload = Buffer.from('%PDF-1.4\nmock-label-bytes');
    const savedKey = await adapter.putObject('labels/DTDC-1234567890.pdf', payload, 'application/pdf');

    expect(savedKey).toBe('labels/DTDC-1234567890.pdf');
    expect(await adapter.exists(savedKey)).toBe(true);

    const readBack = await adapter.getObject(savedKey);
    expect(readBack.equals(payload)).toBe(true);

    await adapter.deleteObject(savedKey);
    expect(await adapter.exists(savedKey)).toBe(false);
  });

  it('throws StorageObjectNotFoundError for missing keys', async () => {
    await expect(adapter.getObject('labels/does-not-exist.pdf')).rejects.toThrow(
      StorageObjectNotFoundError,
    );
  });

  it('rejects empty keys and directory traversal attempts', async () => {
    await expect(adapter.putObject('', Buffer.from('x'))).rejects.toThrow();
    await expect(adapter.putObject('../escape.txt', Buffer.from('x'))).rejects.toThrow();
    await expect(adapter.getObject('labels/../../etc/passwd')).rejects.toThrow();
    await expect(adapter.exists('labels/./test.pdf')).rejects.toThrow();
  });
});
