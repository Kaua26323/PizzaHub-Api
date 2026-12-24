import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LocalImageStorage } from '@/infrastructure/storage/local-image-storage';

import {
  admin,
  api,
  createRequest,
  database,
  expectError,
  expectNoTemporaryFiles,
  png,
  seedCategory,
  seedProduct,
  storedDirectory,
  storedNames,
  storedPath,
} from '../helpers/product-api';

describe('product image compensation through HTTP', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should remove a finalized image when PostgreSQL rejects product creation', async () => {
    await seedCategory();
    const suffix = randomUUID().replaceAll('-', '');
    const functionName = `t115_reject_insert_${suffix}`;
    const triggerName = `t115_reject_insert_${suffix}`;
    const productName = `T115 ${suffix}`;
    try {
      await database().query(`CREATE FUNCTION ${functionName}() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'injected insert failure'; END; $$ LANGUAGE plpgsql`);
      await database().query(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON products
        FOR EACH ROW WHEN (NEW.name = '${productName}')
        EXECUTE FUNCTION ${functionName}()`);
      const response = await createRequest(productName)
        .attach('image', png, 'pizza.png')
        .expect(500);
      expectError(response, 'INTERNAL_ERROR');
      expect((await database().query('SELECT id FROM products')).rowCount).toBe(0);
      expect(await storedNames()).toEqual([]);
      await expectNoTemporaryFiles();
    } finally {
      try {
        await database().query(`DROP TRIGGER IF EXISTS ${triggerName} ON products`);
      } finally {
        await database().query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      }
    }
  });

  it('should keep the old image and remove the new one when PostgreSQL rejects replacement', async () => {
    await seedCategory();
    const product = await seedProduct();
    const suffix = randomUUID().replaceAll('-', '');
    const functionName = `t115_reject_update_${suffix}`;
    const triggerName = `t115_reject_update_${suffix}`;
    try {
      await database().query(`CREATE FUNCTION ${functionName}() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'injected update failure'; END; $$ LANGUAGE plpgsql`);
      await database().query(`CREATE TRIGGER ${triggerName} BEFORE UPDATE ON products
        FOR EACH ROW WHEN (NEW.id = '${product.id}' AND OLD.image_key IS DISTINCT FROM NEW.image_key)
        EXECUTE FUNCTION ${functionName}()`);
      const response = await api()
        .patch(`/products/${product.id}`)
        .set('Authorization', admin())
      .set('If-Match', '"product-v1"')
        .attach('image', png, 'new.png')
        .expect(500);
      expectError(response, 'INTERNAL_ERROR');
      const result = await database().query(
        'SELECT image_key FROM products WHERE id=$1',
        [product.id],
      );
      expect(result.rows[0].image_key).toBe(product.imageKey);
      expect(await storedNames()).toEqual([product.imageKey]);
      expect(await readFile(storedPath(product.imageKey))).toEqual(product.bytes);
      await expectNoTemporaryFiles();
    } finally {
      try {
        await database().query(`DROP TRIGGER IF EXISTS ${triggerName} ON products`);
      } finally {
        await database().query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      }
    }
  });

  it('should keep the product when image finalization cannot use storage', async () => {
    await seedCategory();
    const product = await seedProduct();
    const originalDirectory = storedDirectory();
    const backupDirectory = `${originalDirectory}-${randomUUID()}`;
    let moved = false;
    // A regular file at the storage directory makes mkdir fail for every user.
    try {
      await rename(originalDirectory, backupDirectory);
      moved = true;
      await writeFile(originalDirectory, 'storage unavailable', { flag: 'wx' });
      const response = await api()
        .patch(`/products/${product.id}`)
        .set('Authorization', admin())
      .set('If-Match', '"product-v1"')
        .attach('image', png, 'new.png')
        .expect(500);
      expectError(response, 'INTERNAL_ERROR');
    } finally {
      if (moved) {
        // Without recursive, rm cannot remove a directory or its images.
        await rm(originalDirectory, { force: true });
        await rename(backupDirectory, originalDirectory);
      }
    }
    const result = await database().query('SELECT image_key FROM products WHERE id=$1', [
      product.id,
    ]);
    expect(result.rows[0].image_key).toBe(product.imageKey);
    expect(await storedNames()).toEqual([product.imageKey]);
    expect(await readFile(storedPath(product.imageKey))).toEqual(product.bytes);
    await expectNoTemporaryFiles();
  });

  it('should preserve the original 404 error and log when rollback cleanup fails during product creation', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(LocalImageStorage.prototype, 'delete').mockRejectedValueOnce(
      new Error('Storage delete failed'),
    );

    const response = await createRequest().attach('image', png, 'pizza.png').expect(404);

    expectError(response, 'CATEGORY_NOT_FOUND');
    expect((await database().query('SELECT id FROM products')).rowCount).toBe(0);
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);

    const logEntry = JSON.parse(consoleErrorSpy.mock.calls[0]?.[0] as string);
    expect(logEntry).toEqual({
      timestamp: expect.any(String),
      level: 'error',
      event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
      context: {
        operation: 'create_product',
        phase: 'rollback',
        imageKey: expect.any(String),
        errorName: 'Error',
        errorMessage: 'Storage delete failed',
      },
    });
  });

  it('should preserve the original 412 error and log when rollback cleanup fails during product replacement', async () => {
    await seedCategory();
    const product = await seedProduct();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(LocalImageStorage.prototype, 'delete').mockRejectedValueOnce(
      new Error('Storage delete failed'),
    );

    const response = await api()
      .patch(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', '"product-v99"')
      .attach('image', png, 'new.png')
      .expect(412);

    expectError(response, 'PRODUCT_CONFLICT');

    const result = await database().query('SELECT image_key FROM products WHERE id=$1', [
      product.id,
    ]);
    expect(result.rows[0].image_key).toBe(product.imageKey);
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);

    const logEntry = JSON.parse(consoleErrorSpy.mock.calls[0]?.[0] as string);
    expect(logEntry).toEqual({
      timestamp: expect.any(String),
      level: 'error',
      event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
      context: {
        operation: 'update_product',
        phase: 'rollback',
        imageKey: expect.any(String),
        productId: product.id,
        errorName: 'Error',
        errorMessage: 'Storage delete failed',
      },
    });
  });

  it('should still return 204 and log when post-commit cleanup of the replaced image fails', async () => {
    await seedCategory();
    const product = await seedProduct();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(LocalImageStorage.prototype, 'delete').mockRejectedValueOnce(
      new Error('Storage delete failed'),
    );

    await api()
      .patch(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', '"product-v1"')
      .attach('image', png, 'new.png')
      .expect(204);

    const result = await database().query('SELECT image_key FROM products WHERE id=$1', [
      product.id,
    ]);
    const newImageKey = result.rows[0].image_key as string;
    expect(newImageKey).not.toBe(product.imageKey);
    expect((await storedNames()).sort()).toEqual([product.imageKey, newImageKey].sort());
    await expectNoTemporaryFiles();
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);

    const logEntry = JSON.parse(consoleErrorSpy.mock.calls[0]?.[0] as string);
    expect(logEntry).toEqual({
      timestamp: expect.any(String),
      level: 'error',
      event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
      context: {
        operation: 'update_product',
        phase: 'post_commit',
        imageKey: product.imageKey,
        productId: product.id,
        errorName: 'Error',
        errorMessage: 'Storage delete failed',
      },
    });
  });

  it('should still return 204 and log when post-commit cleanup of the deleted product image fails', async () => {
    await seedCategory();
    const product = await seedProduct();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(LocalImageStorage.prototype, 'delete').mockRejectedValueOnce(
      new Error('Storage delete failed'),
    );

    await api()
      .delete(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', '"product-v1"')
      .expect(204);

    expect(
      (await database().query('SELECT id FROM products WHERE id=$1', [product.id]))
        .rowCount,
    ).toBe(0);
    expect(await storedNames()).toEqual([product.imageKey]);
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);

    const logEntry = JSON.parse(consoleErrorSpy.mock.calls[0]?.[0] as string);
    expect(logEntry).toEqual({
      timestamp: expect.any(String),
      level: 'error',
      event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
      context: {
        operation: 'delete_product',
        phase: 'post_commit',
        imageKey: product.imageKey,
        productId: product.id,
        errorName: 'Error',
        errorMessage: 'Storage delete failed',
      },
    });
  });
});
