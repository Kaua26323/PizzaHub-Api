import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import type { ImageMimeTypeProps } from '@/domain/entities/product';

import type {
  StoredImage,
  ImageStorage,
  TemporaryImage,
  StoredImageStream,
} from '@/application/services/image-storage';

type LocalImageStorageConfig = {
  temporaryDirectory: string;
  permanentDirectory: string;
};

const extensionByMimeType = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
} as const;

class LocalImageStorage implements ImageStorage {
  constructor(private readonly config: LocalImageStorageConfig) {}

  async get(key: string): Promise<StoredImageStream | null> {
    const safeKey = this.validateKey(key);

    const imagePath = join(this.config.permanentDirectory, safeKey);

    let fileHandle;

    try {
      fileHandle = await open(imagePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      if (this.isFileNotFound(error)) {
        return null;
      }

      throw error;
    }

    try {
      const imageInfo = await fileHandle.stat();

      if (!imageInfo.isFile()) {
        throw new Error('Image path is not a regular file.');
      }

      const contentType = this.getContentType(safeKey);
      const stream = fileHandle.createReadStream({ autoClose: true });

      return {
        stream,
        contentType,
        contentLength: imageInfo.size,
      };
    } catch (error) {
      await fileHandle.close();
      throw error;
    }
  }

  async finalize(image: TemporaryImage): Promise<StoredImage> {
    await this.ensureDirectories();

    const temporaryKey = this.validateKey(image.key);

    const extension = extensionByMimeType[image.mimeType];

    const storedKey = `${randomUUID()}${extension}`;

    const temporaryPath = join(this.config.temporaryDirectory, temporaryKey);

    const permanentPath = join(this.config.permanentDirectory, storedKey);

    await rename(temporaryPath, permanentPath);

    return {
      key: storedKey,
      mimeType: image.mimeType,
      size: image.size,
    };
  }

  async delete(key: string): Promise<void> {
    const safeKey = this.validateKey(key);

    const temporaryPath = join(this.config.temporaryDirectory, safeKey);

    const permanentPath = join(this.config.permanentDirectory, safeKey);

    await this.deleteIfExists(temporaryPath);
    await this.deleteIfExists(permanentPath);
  }

  private async ensureDirectories(): Promise<void> {
    await Promise.all([
      mkdir(this.config.temporaryDirectory, {
        recursive: true,
      }),

      mkdir(this.config.permanentDirectory, {
        recursive: true,
      }),
    ]);
  }

  private validateKey(key: string): string {
    if (basename(key) !== key || key === '.' || key === '..') {
      throw new Error('Invalid image key.');
    }

    return key;
  }

  private isFileNotFound(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
  }

  private getContentType(key: string): ImageMimeTypeProps {
    switch (extname(key).toLowerCase()) {
      case '.jpg':
      case '.jpeg':
        return 'image/jpeg';
      case '.png':
        return 'image/png';
      case '.webp':
        return 'image/webp';

      default:
        throw new Error('Unsupported image format');
    }
  }

  private async deleteIfExists(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch (error) {
      if (this.isFileNotFound(error)) {
        return;
      }

      throw error;
    }
  }
}

export { LocalImageStorage };
