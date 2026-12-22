import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { constants } from 'node:fs';
import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LocalImageStorage } from '@/infrastructure/storage/local-image-storage';

async function readStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];

  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

describe('LocalImageStorage', () => {
  let rootDirectory: string;
  let temporaryDirectory: string;
  let permanentDirectory: string;

  let sut: LocalImageStorage;

  beforeEach(async () => {
    rootDirectory = join(tmpdir(), `pizzahub-local-image-storage-${randomUUID()}`);

    temporaryDirectory = join(rootDirectory, 'uploads', '.tmp', 'products');

    permanentDirectory = join(rootDirectory, 'uploads', 'products');

    await mkdir(temporaryDirectory, {
      recursive: true,
    });

    sut = new LocalImageStorage({
      temporaryDirectory,
      permanentDirectory,
    });
  });

  afterEach(async () => {
    await rm(rootDirectory, {
      recursive: true,
      force: true,
    });
  });

  it('should move a temporary image to permanent storage', async () => {
    const temporaryKey = 'temporary-image.webp';
    const temporaryPath = join(temporaryDirectory, temporaryKey);

    const content = Buffer.from('fake-image-content');

    await writeFile(temporaryPath, content);

    const storedImage = await sut.finalize({
      key: temporaryKey,
      mimeType: 'image/webp',
      size: content.length,
    });

    const permanentPath = join(permanentDirectory, storedImage.key);

    await expect(access(temporaryPath)).rejects.toThrow();
    await expect(access(permanentPath)).resolves.toBeUndefined();

    const storedContent = await readFile(permanentPath);

    expect(storedContent).toEqual(content);
  });

  it('should generate a server-controlled permanent key', async () => {
    const temporaryKey = 'temporary-image.png';
    const content = Buffer.from('fake-image-content');

    await writeFile(join(temporaryDirectory, temporaryKey), content);

    const storedImage = await sut.finalize({
      key: temporaryKey,
      mimeType: 'image/png',
      size: content.length,
    });

    expect(storedImage.key).not.toBe(temporaryKey);
    expect(storedImage.key).toMatch(/\.png$/);
  });

  it('should derive the permanent extension from the validated MIME type', async () => {
    const temporaryKey = 'temporary-file.fake';
    const content = Buffer.from('fake-image-content');

    await writeFile(join(temporaryDirectory, temporaryKey), content);

    const storedImage = await sut.finalize({
      key: temporaryKey,
      mimeType: 'image/jpeg',
      size: content.length,
    });

    expect(storedImage.key).toMatch(/\.jpg$/);
  });

  it.each([
    ['image/jpeg', '.jpg'],
    ['image/png', '.png'],
    ['image/webp', '.webp'],
  ] as const)('should use %s images with %s extension', async (mimeType, extension) => {
    const temporaryKey = `temporary-${randomUUID()}`;
    const content = Buffer.from('fake-image-content');

    await writeFile(join(temporaryDirectory, temporaryKey), content);

    const storedImage = await sut.finalize({
      key: temporaryKey,
      mimeType,
      size: content.length,
    });

    expect(storedImage.key).toMatch(new RegExp(`${extension.replace('.', '\\.')}$`));
  });

  it('should return only the stored image metadata', async () => {
    const temporaryKey = 'temporary-image.webp';
    const content = Buffer.from('fake-image-content');

    await writeFile(join(temporaryDirectory, temporaryKey), content);

    const storedImage = await sut.finalize({
      key: temporaryKey,
      mimeType: 'image/webp',
      size: content.length,
    });

    expect(storedImage).toEqual({
      key: expect.any(String),
      mimeType: 'image/webp',
      size: content.length,
    });
  });

  it('should reject an unsafe temporary image key', async () => {
    await expect(
      sut.finalize({
        key: '../outside.webp',
        mimeType: 'image/webp',
        size: 100,
      }),
    ).rejects.toThrow('Invalid image key.');
  });

  it.each([
    ['png', 'image/png'],
    ['jpg', 'image/jpeg'],
    ['jpeg', 'image/jpeg'],
    ['webp', 'image/webp'],
  ] as const)(
    'should read a stored %s image as a stream with content type and length',
    async (extension, contentType) => {
      await mkdir(permanentDirectory, {
        recursive: true,
      });

      const key = `${randomUUID()}.${extension}`;
      const content = Buffer.from([0, 1, 2, 3, 255, 254, 128, 4]);

      await writeFile(join(permanentDirectory, key), content);

      const storedImage = await sut.get(key);

      expect(storedImage).not.toBeNull();
      expect(storedImage!.contentType).toBe(contentType);
      expect(storedImage!.contentLength).toBe(content.length);

      const streamedContent = await readStream(storedImage!.stream);

      expect(streamedContent).toEqual(content);
    },
  );

  it('should return null when reading an image that does not exist', async () => {
    await mkdir(permanentDirectory, {
      recursive: true,
    });

    await expect(sut.get(`${randomUUID()}.webp`)).resolves.toBeNull();
  });

  it.each(['../outside.webp', '.', '..', 'nested/image.png'])(
    'should reject an unsafe image key on get: %s',
    async (key) => {
      await expect(sut.get(key)).rejects.toThrow('Invalid image key.');
    },
  );

  it('should reject a directory even when its name matches the image-key format', async () => {
    await mkdir(permanentDirectory, {
      recursive: true,
    });

    const key = `${randomUUID()}.png`;

    await mkdir(join(permanentDirectory, key));

    await expect(sut.get(key)).rejects.toThrow('Image path is not a regular file.');
  });

  it.skipIf(process.platform !== 'linux')(
    'should refuse a symbolic link pointing outside the permanent directory',
    async () => {
      expect(constants.O_NOFOLLOW).toBeDefined();

      await mkdir(permanentDirectory, {
        recursive: true,
      });

      const outsideFile = join(rootDirectory, 'outside.txt');
      await writeFile(outsideFile, 'sensitive contents');

      const key = `${randomUUID()}.png`;
      await symlink(outsideFile, join(permanentDirectory, key));

      await expect(sut.get(key)).rejects.toMatchObject({
        code: 'ELOOP',
      });
    },
  );

  it('should reject an unsupported image extension on get', async () => {
    await mkdir(permanentDirectory, {
      recursive: true,
    });

    const key = `${randomUUID()}.svg`;
    await writeFile(join(permanentDirectory, key), Buffer.from('<svg></svg>'));

    await expect(sut.get(key)).rejects.toThrow('Unsupported image format');
  });

  it('should delete a temporary image', async () => {
    const key = 'temporary-image.webp';
    const path = join(temporaryDirectory, key);

    await writeFile(path, Buffer.from('fake-image-content'));

    await sut.delete(key);

    await expect(access(path)).rejects.toThrow();
  });

  it('should delete a permanent image', async () => {
    await mkdir(permanentDirectory, {
      recursive: true,
    });

    const key = 'stored-image.webp';
    const path = join(permanentDirectory, key);

    await writeFile(path, Buffer.from('fake-image-content'));

    await sut.delete(key);

    await expect(access(path)).rejects.toThrow();
  });

  it('should not fail when deleting an image that does not exist', async () => {
    await expect(sut.delete('missing-image.webp')).resolves.toBeUndefined();
  });

  it('should reject unsafe image keys', async () => {
    await expect(sut.delete('../outside.webp')).rejects.toThrow('Invalid image key.');
  });
});
