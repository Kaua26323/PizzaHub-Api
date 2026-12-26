import { constants } from 'node:fs';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import {
  type S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';

import type { ImageMimeTypeProps } from '@/domain/entities/product';

import type {
  StoredImage,
  ImageStorage,
  TemporaryImage,
  StoredImageStream,
} from '@/application/services/image-storage';

export type S3ImageStorageConfig = {
  client: Pick<S3Client, 'send'>;
  bucket: string;
  prefix: string;
  temporaryDirectory: string;
};

const extensionByMimeType = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
} as const;

class S3ImageStorage implements ImageStorage {
  private readonly prefix: string;

  constructor(private readonly config: S3ImageStorageConfig) {
    this.prefix = config.prefix.endsWith('/') ? config.prefix : `${config.prefix}/`;
  }

  async get(key: string): Promise<StoredImageStream | null> {
    const safeKey = this.validateKey(key);

    let result;
    try {
      result = await this.config.client.send(
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: this.toObjectKey(safeKey),
        }),
      );
    } catch (error) {
      if (this.isNotFoundError(error)) {
        return null;
      }

      throw error;
    }

    if (!(result.Body instanceof Readable)) {
      throw new Error('S3 object body is not a readable stream.');
    }

    try {
      const contentType = this.resolveContentType(result.ContentType, safeKey);

      return {
        stream: result.Body,
        contentType,
        ...(result.ContentLength !== undefined && {
          contentLength: result.ContentLength,
        }),
      };
    } catch (error) {
      result.Body.destroy();
      throw error;
    }
  }

  async finalize(image: TemporaryImage): Promise<StoredImage> {
    const temporaryKey = this.validateKey(image.key);
    const extension = extensionByMimeType[image.mimeType];
    const storedKey = `${randomUUID()}${extension}`;
    const temporaryPath = join(this.config.temporaryDirectory, temporaryKey);

    const fileContent = await this.readTemporaryFile(temporaryPath);

    await this.config.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: this.toObjectKey(storedKey),
        Body: fileContent,
        ContentType: image.mimeType,
        ContentLength: fileContent.length,
      }),
    );

    await this.deleteLocalTemporaryFile(temporaryPath);

    return {
      key: storedKey,
      mimeType: image.mimeType,
      size: image.size,
    };
  }

  async delete(key: string): Promise<void> {
    const safeKey = this.validateKey(key);
    const temporaryPath = join(this.config.temporaryDirectory, safeKey);

    const deletedTemporary = await this.deleteLocalTemporaryFile(temporaryPath);
    if (deletedTemporary) {
      return;
    }

    await this.config.client.send(
      new DeleteObjectCommand({
        Bucket: this.config.bucket,
        Key: this.toObjectKey(safeKey),
      }),
    );
  }

  private validateKey(key: string): string {
    if (
      key.length === 0 ||
      basename(key) !== key ||
      key === '.' ||
      key === '..' ||
      key.includes('\\')
    ) {
      throw new Error('Invalid image key.');
    }

    return key;
  }

  private toObjectKey(safeKey: string): string {
    return `${this.prefix}${safeKey}`;
  }

  private async readTemporaryFile(temporaryPath: string): Promise<Buffer> {
    const fileHandle = await open(
      temporaryPath,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );

    try {
      const fileInfo = await fileHandle.stat();

      if (!fileInfo.isFile()) {
        throw new Error('Image path is not a regular file.');
      }

      return await fileHandle.readFile();
    } finally {
      await fileHandle.close();
    }
  }

  private async deleteLocalTemporaryFile(path: string): Promise<boolean> {
    try {
      await unlink(path);
      return true;
    } catch (error) {
      if (this.isFileNotFound(error)) {
        return false;
      }

      throw error;
    }
  }

  private isFileNotFound(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
  }

  private isNotFoundError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
      return false;
    }

    const candidate = error as {
      name?: unknown;
      Code?: unknown;
      $metadata?: { httpStatusCode?: unknown };
    };

    if (candidate.name === 'NoSuchBucket' || candidate.Code === 'NoSuchBucket') {
      return false;
    }

    return (
      candidate.name === 'NoSuchKey' ||
      candidate.Code === 'NoSuchKey' ||
      candidate.$metadata?.httpStatusCode === 404
    );
  }

  private resolveContentType(
    contentType: string | undefined,
    key: string,
  ): ImageMimeTypeProps {
    const normalized = contentType?.split(';', 1)[0]?.trim().toLowerCase();

    if (
      normalized === 'image/jpeg' ||
      normalized === 'image/png' ||
      normalized === 'image/webp'
    ) {
      return normalized;
    }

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
}

export { S3ImageStorage };
