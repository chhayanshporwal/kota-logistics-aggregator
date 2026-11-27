import { promises as fs } from 'fs';
import path from 'path';
import { env } from '../config/env';

/** S3-compatible storage abstraction for labels, manifests, KYC docs, and invoices. */
export interface IStorageAdapter {
  putObject(key: string, data: Buffer, contentType?: string): Promise<string>;
  getObject(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  deleteObject(key: string): Promise<void>;
}

export class StorageObjectNotFoundError extends Error {
  constructor(key: string) {
    super(`Storage object not found: ${key}`);
    this.name = 'StorageObjectNotFoundError';
  }
}

export class LocalStorageAdapter implements IStorageAdapter {
  private readonly rootDir: string;

  constructor(baseDir: string = env.storageLocalPath) {
    this.rootDir = path.resolve(baseDir);
  }

  private resolveSafePath(rawKey: string): { normalizedKey: string; fullPath: string } {
    if (!rawKey || rawKey.includes('\0')) {
      throw new Error('Invalid storage key');
    }

    const normalizedKey = rawKey.replace(/^\/+/, '').replace(/\\/g, '/');
    if (!normalizedKey || normalizedKey.split('/').some((seg) => seg === '..' || seg === '.')) {
      throw new Error(`Unsafe storage key: ${rawKey}`);
    }

    const fullPath = path.resolve(this.rootDir, normalizedKey);
    const rootWithSep = this.rootDir.endsWith(path.sep) ? this.rootDir : `${this.rootDir}${path.sep}`;
    if (!fullPath.startsWith(rootWithSep)) {
      throw new Error(`Storage key escapes base directory: ${rawKey}`);
    }

    return { normalizedKey, fullPath };
  }

  async putObject(key: string, data: Buffer, _contentType?: string): Promise<string> {
    const { normalizedKey, fullPath } = this.resolveSafePath(key);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, data);
    return normalizedKey;
  }

  async getObject(key: string): Promise<Buffer> {
    const { normalizedKey, fullPath } = this.resolveSafePath(key);
    try {
      return await fs.readFile(fullPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StorageObjectNotFoundError(normalizedKey);
      }
      throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    const { fullPath } = this.resolveSafePath(key);
    try {
      await fs.access(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  async deleteObject(key: string): Promise<void> {
    const { fullPath } = this.resolveSafePath(key);
    try {
      await fs.unlink(fullPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }
}

// shortcut: local disk adapter only; add S3StorageAdapter when STORAGE_PROVIDER=s3 is wired
export function createStorageAdapter(): IStorageAdapter {
  return new LocalStorageAdapter(env.storageLocalPath);
}
