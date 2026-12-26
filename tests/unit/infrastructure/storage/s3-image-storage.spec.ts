import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants } from 'node:fs';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { access, mkdir, rm, symlink, writeFile } from 'node:fs/promises';

import {
  type S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { S3ImageStorage } from '@/infrastructure/storage/s3-image-storage';

async function readStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];

  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

describe('S3ImageStorage', () => {
  const bucket = 'pizzahub-api-images-bucket';
  const prefix = 'products/';

  let rootDirectory: string;
  let temporaryDirectory: string;
  let sendMock: ReturnType<typeof vi.fn>;
  let sut: S3ImageStorage;

  beforeEach(async () => {
    rootDirectory = join(tmpdir(), `pizzahub-s3-image-storage-${randomUUID()}`);
    temporaryDirectory = join(rootDirectory, 'uploads', '.tmp', 'products');
    await mkdir(temporaryDirectory, { recursive: true });

    sendMock = vi.fn();
    sut = new S3ImageStorage({
      client: { send: sendMock } as unknown as Pick<S3Client, 'send'>,
      bucket,
      prefix,
      temporaryDirectory,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(rootDirectory, { recursive: true, force: true });
  });

  describe('finalize()', () => {
    it.each([
      ['image/jpeg', '.jpg'],
      ['image/png', '.png'],
      ['image/webp', '.webp'],
    ] as const)(
      'should upload a %s temporary file to S3 with prefix and remove the local file',
      async (mimeType, extension) => {
        const temporaryKey = `temp-${randomUUID()}.upload`;
        const temporaryPath = join(temporaryDirectory, temporaryKey);
        const content = Buffer.from([0, 1, 2, 3, 255, 128]);

        await writeFile(temporaryPath, content);
        sendMock.mockResolvedValueOnce({});

        const storedImage = await sut.finalize({
          key: temporaryKey,
          mimeType,
          size: content.length,
        });

        expect(storedImage).toEqual({
          key: expect.stringMatching(
            new RegExp(`^[0-9a-f-]{36}${extension.replace('.', '\\.')}$`),
          ),
          mimeType,
          size: content.length,
        });
        expect(storedImage.key.startsWith(prefix)).toBe(false);

        expect(sendMock).toHaveBeenCalledTimes(1);
        const command = sendMock.mock.calls[0]?.[0];
        expect(command).toBeInstanceOf(PutObjectCommand);
        expect((command as PutObjectCommand).input).toEqual({
          Bucket: bucket,
          Key: `${prefix}${storedImage.key}`,
          Body: content,
          ContentType: mimeType,
          ContentLength: content.length,
        });

        await expect(access(temporaryPath)).rejects.toThrow();
      },
    );

    it('should normalize a prefix configured without a trailing slash', async () => {
      const storage = new S3ImageStorage({
        client: { send: sendMock } as unknown as Pick<S3Client, 'send'>,
        bucket,
        prefix: 'products/catalog',
        temporaryDirectory,
      });

      const temporaryKey = 'temp-image.webp';
      const content = Buffer.from('image-bytes');
      await writeFile(join(temporaryDirectory, temporaryKey), content);
      sendMock.mockResolvedValueOnce({});

      const storedImage = await storage.finalize({
        key: temporaryKey,
        mimeType: 'image/webp',
        size: content.length,
      });

      const command = sendMock.mock.calls[0]?.[0] as PutObjectCommand;
      expect(command.input.Key).toBe(`products/catalog/${storedImage.key}`);
    });

    it('should keep the local temporary file when the S3 upload fails', async () => {
      const temporaryKey = 'temp-image.png';
      const temporaryPath = join(temporaryDirectory, temporaryKey);
      const content = Buffer.from('image-bytes');

      await writeFile(temporaryPath, content);
      sendMock.mockRejectedValueOnce(new Error('S3 upload failed'));

      await expect(
        sut.finalize({
          key: temporaryKey,
          mimeType: 'image/png',
          size: content.length,
        }),
      ).rejects.toThrow('S3 upload failed');

      await expect(access(temporaryPath)).resolves.toBeUndefined();
    });

    it.each(['', '.', '..', '../outside.webp', 'nested/image.png', 'nested\\image.png'])(
      'should reject an unsafe temporary key on finalize: %s',
      async (key) => {
        await expect(
          sut.finalize({
            key,
            mimeType: 'image/webp',
            size: 10,
          }),
        ).rejects.toThrow('Invalid image key.');

        expect(sendMock).not.toHaveBeenCalled();
      },
    );

    it('should reject a directory in the temporary directory on finalize', async () => {
      const directoryKey = 'not-a-file.png';
      await mkdir(join(temporaryDirectory, directoryKey));

      await expect(
        sut.finalize({
          key: directoryKey,
          mimeType: 'image/png',
          size: 10,
        }),
      ).rejects.toThrow('Image path is not a regular file.');

      expect(sendMock).not.toHaveBeenCalled();
    });

    it.skipIf(process.platform !== 'linux')(
      'should refuse a symbolic link in the temporary directory on finalize',
      async () => {
        expect(constants.O_NOFOLLOW).toBeDefined();

        const outsideFile = join(rootDirectory, 'outside.txt');
        await writeFile(outsideFile, 'sensitive');

        const linkKey = 'linked.png';
        await symlink(outsideFile, join(temporaryDirectory, linkKey));

        await expect(
          sut.finalize({
            key: linkKey,
            mimeType: 'image/png',
            size: 9,
          }),
        ).rejects.toMatchObject({ code: 'ELOOP' });

        expect(sendMock).not.toHaveBeenCalled();
      },
    );
  });

  describe('get()', () => {
    it('should stream an image with contentType and contentLength from S3', async () => {
      const key = `${randomUUID()}.webp`;
      const content = Buffer.from([1, 2, 3, 4, 250]);

      sendMock.mockResolvedValueOnce({
        Body: Readable.from([content]),
        ContentType: 'image/webp; charset=binary',
        ContentLength: content.length,
      });

      const result = await sut.get(key);

      expect(sendMock).toHaveBeenCalledTimes(1);
      const command = sendMock.mock.calls[0]?.[0];
      expect(command).toBeInstanceOf(GetObjectCommand);
      expect((command as GetObjectCommand).input).toEqual({
        Bucket: bucket,
        Key: `${prefix}${key}`,
      });

      expect(result).not.toBeNull();
      expect(result!.contentType).toBe('image/webp');
      expect(result!.contentLength).toBe(content.length);
      expect(await readStream(result!.stream)).toEqual(content);
    });

    it('should omit contentLength when S3 does not provide ContentLength', async () => {
      const key = `${randomUUID()}.png`;
      const content = Buffer.from('png-bytes');

      sendMock.mockResolvedValueOnce({
        Body: Readable.from([content]),
        ContentType: 'image/png',
      });

      const result = await sut.get(key);

      expect(result).not.toBeNull();
      expect(result!.contentType).toBe('image/png');
      expect('contentLength' in result!).toBe(false);
      expect(await readStream(result!.stream)).toEqual(content);
    });

    it.each([
      ['png', 'image/png'],
      ['jpg', 'image/jpeg'],
      ['jpeg', 'image/jpeg'],
      ['webp', 'image/webp'],
    ] as const)(
      'should fall back to the .%s extension when S3 returns no supported ContentType',
      async (extension, expectedMimeType) => {
        const key = `${randomUUID()}.${extension}`;
        const content = Buffer.from('bytes');

        sendMock.mockResolvedValueOnce({
          Body: Readable.from([content]),
          ContentType: 'application/octet-stream',
          ContentLength: content.length,
        });

        const result = await sut.get(key);

        expect(result).not.toBeNull();
        expect(result!.contentType).toBe(expectedMimeType);
        expect(await readStream(result!.stream)).toEqual(content);
      },
    );

    it.each([
      {
        description: 'error name is NoSuchKey',
        error: Object.assign(new Error('The specified key does not exist.'), {
          name: 'NoSuchKey',
        }),
      },
      {
        description: 'error Code is NoSuchKey',
        error: { Code: 'NoSuchKey' },
      },
      {
        description: 'HTTP status code metadata is 404',
        error: Object.assign(new Error('Not Found'), {
          $metadata: { httpStatusCode: 404 },
        }),
      },
    ])('should return null when S3 reports $description', async ({ error }) => {
      const key = `${randomUUID()}.png`;
      sendMock.mockRejectedValueOnce(error);

      await expect(sut.get(key)).resolves.toBeNull();
    });

    it.each([
      {
        description: 'NoSuchBucket (name) with 404 metadata',
        error: Object.assign(new Error('The specified bucket does not exist.'), {
          name: 'NoSuchBucket',
          $metadata: { httpStatusCode: 404 },
        }),
      },
      {
        description: 'NoSuchBucket (Code) with 404 metadata',
        error: {
          Code: 'NoSuchBucket',
          $metadata: { httpStatusCode: 404 },
        },
      },
      {
        description: 'AccessDenied (403)',
        error: Object.assign(new Error('Access Denied'), {
          name: 'AccessDenied',
          $metadata: { httpStatusCode: 403 },
        }),
      },
      {
        description: 'network timeout error',
        error: new Error('ECONNRESET'),
      },
      {
        description: 'non-object rejection',
        error: 'unexpected failure',
      },
    ])('should rethrow $description errors', async ({ error }) => {
      const key = `${randomUUID()}.png`;
      sendMock.mockRejectedValueOnce(error);

      await expect(sut.get(key)).rejects.toBe(error);
    });

    it('should throw when S3 returns a body that is not a Readable stream', async () => {
      const key = `${randomUUID()}.png`;
      sendMock.mockResolvedValueOnce({
        Body: undefined,
        ContentType: 'image/png',
      });

      await expect(sut.get(key)).rejects.toThrow(
        'S3 object body is not a readable stream.',
      );
    });

    it('should destroy the stream and throw when the image format is unsupported', async () => {
      const key = `${randomUUID()}.svg`;
      const stream = Readable.from([Buffer.from('<svg></svg>')]);

      sendMock.mockResolvedValueOnce({
        Body: stream,
        ContentType: 'image/svg+xml',
        ContentLength: 11,
      });

      await expect(sut.get(key)).rejects.toThrow('Unsupported image format');
      expect(stream.destroyed).toBe(true);
    });

    it.each(['', '.', '..', '../outside.webp', 'products/image.png', 'bad\\image.png'])(
      'should reject an unsafe key on get: %s',
      async (key) => {
        await expect(sut.get(key)).rejects.toThrow('Invalid image key.');
        expect(sendMock).not.toHaveBeenCalled();
      },
    );
  });

  describe('delete()', () => {
    it('should remove a local temporary file without calling S3', async () => {
      const temporaryKey = 'temp-image.webp';
      const temporaryPath = join(temporaryDirectory, temporaryKey);

      await writeFile(temporaryPath, Buffer.from('temp-content'));

      await sut.delete(temporaryKey);

      await expect(access(temporaryPath)).rejects.toThrow();
      expect(sendMock).not.toHaveBeenCalled();
    });

    it('should send DeleteObjectCommand with prefix for permanent keys', async () => {
      const key = `${randomUUID()}.png`;
      sendMock.mockResolvedValueOnce({});

      await sut.delete(key);

      expect(sendMock).toHaveBeenCalledTimes(1);
      const command = sendMock.mock.calls[0]?.[0];
      expect(command).toBeInstanceOf(DeleteObjectCommand);
      expect((command as DeleteObjectCommand).input).toEqual({
        Bucket: bucket,
        Key: `${prefix}${key}`,
      });
    });

    it('should rethrow unexpected filesystem errors without calling S3', async () => {
      const directoryKey = 'directory.png';
      await mkdir(join(temporaryDirectory, directoryKey));

      await expect(sut.delete(directoryKey)).rejects.toThrow();
      expect(sendMock).not.toHaveBeenCalled();
    });

    it('should rethrow S3 errors when deleting a permanent key fails', async () => {
      const key = `${randomUUID()}.webp`;
      const s3Error = new Error('S3 delete failed');
      sendMock.mockRejectedValueOnce(s3Error);

      await expect(sut.delete(key)).rejects.toBe(s3Error);
    });

    it.each(['', '.', '..', '../outside.webp', 'products/image.png', 'bad\\image.png'])(
      'should reject an unsafe key on delete: %s',
      async (key) => {
        await expect(sut.delete(key)).rejects.toThrow('Invalid image key.');
        expect(sendMock).not.toHaveBeenCalled();
      },
    );
  });
});
