import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import request from 'supertest';
import type { Response } from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ImageMimeTypeProps } from '@/domain/entities/product';
import { Router } from '@/presentation/http/routes/router';
import { createApplicationServer } from '@/main/server';
import { GetProductImageController } from '@/presentation/http/controllers/catalog/get-product-image-controller';
import { FakeImageStorage } from '@tests/doubles/services/fake-image-storage';

// Supertest converts some image responses to a Buffer automatically, but an
// explicit parser makes the binary assertion independent of Content-Type.
function binaryParser(
  response: Response,
  callback: (error: Error | null, body?: Buffer) => void,
): void {
  const chunks: Buffer[] = [];

  response.on('data', (chunk: Buffer) => chunks.push(chunk));
  response.on('end', () => callback(null, Buffer.concat(chunks)));
  response.on('error', (error: Error) => callback(error));
}

describe('GetProductImageController', () => {
  let imageStorage: FakeImageStorage;
  let server: Server;

  beforeEach(() => {
    imageStorage = new FakeImageStorage();

    const router = new Router();
    const controller = new GetProductImageController(imageStorage);
    router.get('/images/products/:imageKey', controller.handler);
    server = createApplicationServer(router);
  });

  afterEach(async () => {
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it.each([
    ['png', 'image/png'],
    ['jpg', 'image/jpeg'],
    ['webp', 'image/webp'],
  ] as const)(
    'should deliver a %s image with its original bytes and content type',
    async (extension, mimeType) => {
      const imageKey = `${randomUUID()}.${extension}`;
      const imageBytes = Buffer.from([0, 1, 2, 3, 255, 254, 128, 4]);
      imageStorage.seed(imageKey, imageBytes, mimeType);

      const response = await request(server)
        .get(`/images/products/${imageKey}`)
        .buffer(true)
        .parse(binaryParser)
        .expect(200);

      expect(response.headers['content-type']).toContain(mimeType);
      expect(Number(response.headers['content-length'])).toBe(imageBytes.length);
      expect(response.body).toEqual(imageBytes);
    },
  );

  it('should deliver an image when storage omits contentLength', async () => {
    const imageKey = `${randomUUID()}.png`;
    const imageBytes = Buffer.from([10, 20, 30, 40]);
    imageStorage.seed(imageKey, imageBytes, 'image/png', {
      includeContentLength: false,
    });

    const response = await request(server)
      .get(`/images/products/${imageKey}`)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);

    expect(response.headers['content-type']).toContain('image/png');
    expect(response.headers['content-length']).toBeUndefined();
    expect(response.body).toEqual(imageBytes);
  });

  it.each([
    'pizza.webp',
    'not-a-uuid.jpg',
    `${randomUUID()}.svg`,
    `${randomUUID()}.jpeg`,
    '00000000-0000-0000-0000-000000000000.png',
  ])('should reject an invalid image key: %s', async (imageKey) => {
    const getSpy = vi.spyOn(imageStorage, 'get');

    const response = await request(server)
      .get(`/images/products/${imageKey}`)
      .expect(400);

    expect(getSpy).not.toHaveBeenCalled();
    expect(response.body).toEqual({
      success: false,
      data: null,
      error: {
        code: 'INVALID_ROUTE_PARAMETER',
        message: 'Invalid image key.',
      },
    });
  });

  it('should return 404 when the image does not exist', async () => {
    const imageKey = `${randomUUID()}.webp`;

    const response = await request(server)
      .get(`/images/products/${imageKey}`)
      .expect(404);

    expect(response.body).toEqual({
      success: false,
      data: null,
      error: {
        code: 'IMAGE_NOT_FOUND',
        message: 'Product image not found.',
      },
    });
  });

  it('should return 500 when storage retrieval fails unexpectedly', async () => {
    const imageKey = `${randomUUID()}.png`;

    vi.spyOn(imageStorage, 'get').mockRejectedValueOnce(new Error('Storage unavailable'));

    const response = await request(server)
      .get(`/images/products/${imageKey}`)
      .expect(500);

    expect(response.body.error.code).toBe('INTERNAL_ERROR');
  });

  it('should destroy the image stream when preparing the response fails', async () => {
    const imageKey = `${randomUUID()}.png`;
    const stream = Readable.from([Buffer.from([1, 2, 3])]);

    vi.spyOn(imageStorage, 'get').mockResolvedValueOnce({
      stream,
      contentType: 'image/png\r\ninjected' as ImageMimeTypeProps,
      contentLength: 3,
    });

    const response = await request(server)
      .get(`/images/products/${imageKey}`)
      .expect(500);

    expect(stream.destroyed).toBe(true);
    expect(response.body.error.code).toBe('INTERNAL_ERROR');
  });

  it('should destroy the image stream when streaming fails', async () => {
    const imageKey = `${randomUUID()}.png`;
    const stream = new Readable({
      read() {
        this.destroy(new Error('Stream read error'));
      },
    });

    vi.spyOn(imageStorage, 'get').mockResolvedValueOnce({
      stream,
      contentType: 'image/png',
      contentLength: 4,
    });

    await expect(request(server).get(`/images/products/${imageKey}`)).rejects.toThrow();

    expect(stream.destroyed).toBe(true);
  });
});
