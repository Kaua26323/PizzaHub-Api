import { describe, expect, it, vi } from 'vitest';

import { FakeLogger } from '@tests/doubles/services/fake-logger';
import { FakeImageStorage } from '@tests/doubles/services/fake-image-storage';
import { deleteImageBestEffort } from '@/application/use-cases/catalog/delete-image-best-effort';

describe('deleteImageBestEffort', () => {
  it('should delete the image without logging when storage succeeds', async () => {
    const imageStorage = new FakeImageStorage();
    const logger = new FakeLogger();

    await deleteImageBestEffort({
      imageStorage,
      logger,
      imageKey: 'stored-image.webp',
      operation: 'delete_product',
      phase: 'post_commit',
      productId: 'product-id',
    });

    expect(imageStorage.deletedKeys).toEqual(['stored-image.webp']);
    expect(logger.errors).toHaveLength(0);
  });

  it('should log structured error metadata with productId when deletion rejects with an Error', async () => {
    const imageStorage = new FakeImageStorage();
    const logger = new FakeLogger();

    const storageError = new TypeError('Access denied');
    vi.spyOn(imageStorage, 'delete').mockRejectedValueOnce(storageError);

    await expect(
      deleteImageBestEffort({
        imageStorage,
        logger,
        imageKey: 'stored-image.webp',
        operation: 'update_product',
        phase: 'post_commit',
        productId: 'product-id',
      }),
    ).resolves.toBeUndefined();

    expect(logger.errors).toEqual([
      {
        level: 'error',
        event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
        context: {
          operation: 'update_product',
          phase: 'post_commit',
          imageKey: 'stored-image.webp',
          productId: 'product-id',
          errorName: 'TypeError',
          errorMessage: 'Access denied',
        },
      },
    ]);
  });

  it('should omit productId when it is not provided', async () => {
    const imageStorage = new FakeImageStorage();
    const logger = new FakeLogger();

    vi.spyOn(imageStorage, 'delete').mockRejectedValueOnce(new Error('S3 unavailable'));

    await deleteImageBestEffort({
      imageStorage,
      logger,
      imageKey: 'temp-image.webp',
      operation: 'create_product',
      phase: 'rollback',
    });

    expect(logger.errors).toEqual([
      {
        level: 'error',
        event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
        context: {
          operation: 'create_product',
          phase: 'rollback',
          imageKey: 'temp-image.webp',
          errorName: 'Error',
          errorMessage: 'S3 unavailable',
        },
      },
    ]);
    expect('productId' in logger.errors[0]!.context).toBe(false);
  });

  it('should normalize non-Error rejections into UnknownError metadata', async () => {
    const imageStorage = new FakeImageStorage();
    const logger = new FakeLogger();

    vi.spyOn(imageStorage, 'delete').mockRejectedValueOnce('raw string failure');

    await expect(
      deleteImageBestEffort({
        imageStorage,
        logger,
        imageKey: 'stored-image.webp',
        operation: 'delete_product',
        phase: 'post_commit',
        productId: 'product-id',
      }),
    ).resolves.toBeUndefined();

    expect(logger.errors).toEqual([
      {
        level: 'error',
        event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
        context: {
          operation: 'delete_product',
          phase: 'post_commit',
          imageKey: 'stored-image.webp',
          productId: 'product-id',
          errorName: 'UnknownError',
          errorMessage: 'Non-Error rejection',
        },
      },
    ]);
  });

  it('should swallow logger failures during post_commit without rejecting', async () => {
    const imageStorage = new FakeImageStorage();
    const logger = new FakeLogger();

    vi.spyOn(imageStorage, 'delete').mockRejectedValueOnce(new Error('S3 timeout'));
    vi.spyOn(logger, 'error').mockImplementationOnce(() => {
      throw new Error('Logger sink failed');
    });

    await expect(
      deleteImageBestEffort({
        imageStorage,
        logger,
        imageKey: 'stored-image.webp',
        operation: 'delete_product',
        phase: 'post_commit',
        productId: 'product-id',
      }),
    ).resolves.toBeUndefined();
  });
});
