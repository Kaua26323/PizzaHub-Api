import type { Readable } from 'node:stream';
import type { ImageMimeTypeProps } from '@/domain/entities/product';

export type TemporaryImage = {
  key: string;
  mimeType: ImageMimeTypeProps;
  size: number;
};

export type StoredImage = {
  key: string;
  mimeType: ImageMimeTypeProps;
  size: number;
};

export type StoredImageStream = {
  stream: Readable;
  contentType: ImageMimeTypeProps;
  contentLength?: number;
};

export type ImageStorage = {
  get(key: string): Promise<StoredImageStream | null>;
  finalize(image: TemporaryImage): Promise<StoredImage>;
  delete(key: string): Promise<void>;
};
