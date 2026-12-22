import { pipeline } from 'node:stream/promises';

import { sendJson } from '../../responses/send-json';
import { getRequestContext } from '@/presentation/http/request/request-context';

import type { ImageStorage } from '@/application/services/image-storage';
import type { HttpRequestHandler } from '../../server/create-http-server';

class GetProductImageController {
  constructor(private readonly imageStorage: ImageStorage) {}

  handler: HttpRequestHandler = async (request, response) => {
    const { params } = getRequestContext(request);

    const imageKey = params.imageKey;

    if (!imageKey || !this.isValidKey(imageKey)) {
      sendJson({
        response,
        statusCode: 400,
        body: {
          success: false,
          data: null,
          error: {
            code: 'INVALID_ROUTE_PARAMETER',
            message: 'Invalid image key.',
          },
        },
      });

      return;
    }

    const image = await this.imageStorage.get(imageKey);

    if (!image) {
      sendJson({
        response,
        statusCode: 404,
        body: {
          success: false,
          data: null,
          error: {
            code: 'IMAGE_NOT_FOUND',
            message: 'Product image not found.',
          },
        },
      });

      return;
    }
    try {
      response.statusCode = 200;
      response.setHeader('Content-Type', image.contentType);

      if (image.contentLength !== undefined) {
        response.setHeader('Content-Length', image.contentLength);
      }

      await pipeline(image.stream, response);
    } catch (error) {
      if (!image.stream.destroyed) {
        image.stream.destroy();
      }

      throw error;
    }
  };

  private isValidKey(key: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg|webp)$/.test(
      key,
    );
  }
}

export { GetProductImageController };
