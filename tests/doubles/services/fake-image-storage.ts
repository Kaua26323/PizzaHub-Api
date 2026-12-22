import { Readable } from 'node:stream';

import type { ImageMimeTypeProps } from '@/domain/entities/product';
import type {
  ImageStorage,
  StoredImage,
  StoredImageStream,
  TemporaryImage,
} from '@/application/services/image-storage';

type StoredImageContent = {
  content: Buffer;
  contentType: ImageMimeTypeProps;
  includeContentLength: boolean;
};

class FakeImageStorage implements ImageStorage {
  public readonly finalizedImages: TemporaryImage[] = [];
  public readonly storedImages: StoredImage[] = [];
  public readonly deletedKeys: string[] = [];
  private readonly contents = new Map<string, StoredImageContent>();

  seed(
    key: string,
    content: Buffer,
    contentType: ImageMimeTypeProps,
    options: { includeContentLength?: boolean } = {},
  ): void {
    this.contents.set(key, {
      content: Buffer.from(content),
      contentType,
      includeContentLength: options.includeContentLength ?? true,
    });
  }

  async get(key: string): Promise<StoredImageStream | null> {
    const entry = this.contents.get(key);

    if (entry) {
      return {
        stream: Readable.from([Buffer.from(entry.content)]),
        contentType: entry.contentType,
        ...(entry.includeContentLength ? { contentLength: entry.content.length } : {}),
      };
    }

    const storedImage = this.storedImages.find((image) => image.key === key);

    if (!storedImage) {
      return null;
    }

    return {
      stream: Readable.from([Buffer.alloc(storedImage.size)]),
      contentType: storedImage.mimeType,
      contentLength: storedImage.size,
    };
  }

  async finalize(image: TemporaryImage): Promise<StoredImage> {
    const temporaryImage = { ...image };
    const storedImage = {
      ...temporaryImage,
      key: `stored/${temporaryImage.key}`,
    };

    this.finalizedImages.push(temporaryImage);
    this.storedImages.push(storedImage);

    return { ...storedImage };
  }

  async delete(key: string): Promise<void> {
    this.deletedKeys.push(key);
    this.contents.delete(key);

    const index = this.storedImages.findIndex((image) => image.key === key);

    if (index !== -1) {
      this.storedImages.splice(index, 1);
    }
  }
}

export { FakeImageStorage };
