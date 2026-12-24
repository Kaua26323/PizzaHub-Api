import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ImageStorage, TemporaryImage } from '@/application/services/image-storage';

import { Product } from '@/domain/entities/product';
import { UpdateProductUseCase } from '@/application/use-cases/catalog/update-product';
import { DeleteProductUseCase } from '@/application/use-cases/catalog/delete-product';
import { ChangeProductStatusUseCase } from '@/application/use-cases/catalog/change-product-status';

import { LocalImageStorage } from '@/infrastructure/storage/local-image-storage';
import { PostgresProductsRepository } from '@/infrastructure/database/postgres/repositories/postgres-products-repository';
import { PostgresCategoriesRepository } from '@/infrastructure/database/postgres/repositories/postgres-categories-repository';

import { testPool } from '@tests/setup/postgres';
import { FakeLogger } from '@tests/doubles/services/fake-logger';

const actor = { id: randomUUID(), role: 'ADMIN' as const };

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

let root: string;
let temporaryDirectory: string;
let permanentDirectory: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pizzahub-image-races-'));
  temporaryDirectory = join(root, 'temporary');
  permanentDirectory = join(root, 'permanent');
});

beforeEach(async () => {
  await rm(temporaryDirectory, { recursive: true, force: true });
  await rm(permanentDirectory, { recursive: true, force: true });
  await mkdir(temporaryDirectory);
  await mkdir(permanentDirectory);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setupProduct() {
  const logger = new FakeLogger();
  const repository = new PostgresProductsRepository(testPool);
  const categories = new PostgresCategoriesRepository(testPool);
  const storage = new LocalImageStorage({ temporaryDirectory, permanentDirectory });
  const categoryId = randomUUID();
  const productId = randomUUID();
  const oldKey = `${randomUUID()}.png`;
  await testPool.query('INSERT INTO categories (id, name) VALUES ($1, $2)', [
    categoryId,
    `Category ${categoryId}`,
  ]);
  await repository.create(
    new Product({
      id: productId,
      name: 'Pizza',
      description: 'Original pizza',
      price: '30.00',
      imageKey: oldKey,
      imageMimeType: 'image/png',
      imageSize: 3,
      categoryId,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }),
  );
  await writeFile(join(permanentDirectory, oldKey), 'old');
  return { logger, repository, categories, storage, productId, oldKey };
}

async function temporaryImage(): Promise<TemporaryImage> {
  const key = `${randomUUID()}.png`;
  await writeFile(join(temporaryDirectory, key), 'new');
  return { key, mimeType: 'image/png', size: 3 };
}

async function imageState(repository: PostgresProductsRepository, productId: string) {
  const product = await repository.findById(productId);
  const files = await readdir(permanentDirectory);
  const temporaryFiles = await readdir(temporaryDirectory);
  return { product, files, temporaryFiles };
}

function delayedFinalize(
  storage: ImageStorage,
  until: Promise<void>,
  entered?: { release(): void },
): ImageStorage {
  return {
    get(key) {
      return storage.get(key);
    },
    async finalize(image) {
      entered?.release();
      await until;
      return storage.finalize(image);
    },
    delete(key) {
      return storage.delete(key);
    },
  };
}

describe('product image mutation races', () => {
  it('rejects a stale second replacement and removes only its new image', async () => {
    const { logger, repository, categories, storage, productId, oldKey } =
      await setupProduct();
    const bothRead = gate();
    const secondFinalize = gate();
    const seenKeys: string[] = [];
    const originalFind = repository.findById.bind(repository);
    vi.spyOn(repository, 'findById').mockImplementation(async (id) => {
      const product = await originalFind(id);
      if (seenKeys.length < 2) {
        seenKeys.push(product?.product.imageKey ?? 'missing');
        if (seenKeys.length === 2) bothRead.release();
        await bothRead.promise;
      }
      return product;
    });

    const first = new UpdateProductUseCase(logger, storage, repository, categories);
    const second = new UpdateProductUseCase(
      logger,
      delayedFinalize(storage, secondFinalize.promise),
      repository,
      categories,
    );
    const firstImage = await temporaryImage();
    const secondImage = await temporaryImage();
    const firstRun = first.execute({
      actor,
      productId,
      expectedVersion: 1,
      changes: {},
      image: firstImage,
    });
    const secondRun = second.execute({
      actor,
      productId,
      expectedVersion: 1,
      changes: {},
      image: secondImage,
    });
    await bothRead.promise;
    expect(seenKeys).toEqual([oldKey, oldKey]);
    await firstRun;
    secondFinalize.release();
    await expect(secondRun).rejects.toMatchObject({ code: 'PRODUCT_CONFLICT' });

    const { product, files, temporaryFiles } = await imageState(repository, productId);
    expect(product).not.toBeNull();
    expect(files).toEqual([product!.product.imageKey]);
    expect(temporaryFiles).toEqual([]);
  });

  it('rejects a replacement after deletion and removes its finalized image', async () => {
    const { logger, repository, categories, storage, productId } = await setupProduct();
    const read = gate();
    const continueFinalize = gate();
    const originalFind = repository.findById.bind(repository);
    vi.spyOn(repository, 'findById').mockImplementationOnce(async (id) => {
      const product = await originalFind(id);
      read.release();
      return product;
    });
    const update = new UpdateProductUseCase(
      logger,
      delayedFinalize(storage, continueFinalize.promise),
      repository,
      categories,
    );
    const deletion = new DeleteProductUseCase(logger, storage, repository);
    const image = await temporaryImage();
    const updateRun = update.execute({
      actor,
      productId,
      expectedVersion: 1,
      changes: {},
      image,
    });
    await read.promise;
    await deletion.execute({ actor, productId, expectedVersion: 1 });
    continueFinalize.release();
    await expect(updateRun).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
    const state = await imageState(repository, productId);
    expect(state.product).toBeNull();
    expect(state.files).toEqual([]);
    expect(state.temporaryFiles).toEqual([]);
  });

  it('rejects a stale deletion after replacement and preserves the referenced image', async () => {
    const { logger, repository, categories, storage, productId } = await setupProduct();
    const historyRead = gate();
    const continueDeletion = gate();
    const originalHistory = repository.hasOrderHistory.bind(repository);
    vi.spyOn(repository, 'hasOrderHistory').mockImplementationOnce(async (id) => {
      const result = await originalHistory(id);
      historyRead.release();
      await continueDeletion.promise;
      return result;
    });
    const deletion = new DeleteProductUseCase(logger, storage, repository);
    const update = new UpdateProductUseCase(logger, storage, repository, categories);
    const deleteRun = deletion.execute({ actor, productId, expectedVersion: 1 });
    await historyRead.promise;
    const image = await temporaryImage();
    await update.execute({ actor, productId, expectedVersion: 1, changes: {}, image });
    continueDeletion.release();
    await expect(deleteRun).rejects.toMatchObject({ code: 'PRODUCT_CONFLICT' });
    const { product, files, temporaryFiles } = await imageState(repository, productId);
    expect(product).not.toBeNull();
    expect(files).toEqual([product!.product.imageKey]);
    expect(temporaryFiles).toEqual([]);
  });

  it('allows another product to complete while an image finalization is blocked', async () => {
    const first = await setupProduct();
    const second = await setupProduct();
    const finalization = gate();
    const enteredFinalization = gate();
    const firstUpdate = new UpdateProductUseCase(
      first.logger,
      delayedFinalize(first.storage, finalization.promise, enteredFinalization),
      first.repository,
      first.categories,
    );
    const secondUpdate = new UpdateProductUseCase(
      second.logger,
      second.storage,
      second.repository,
      second.categories,
    );
    const firstImage = await temporaryImage();
    const secondImage = await temporaryImage();
    const waiting = firstUpdate.execute({
      actor,
      productId: first.productId,
      expectedVersion: 1,
      changes: {},
      image: firstImage,
    });
    await enteredFinalization.promise;
    await secondUpdate.execute({
      actor,
      productId: second.productId,
      expectedVersion: 1,
      changes: {},
      image: secondImage,
    });
    const secondProduct = await second.repository.findById(second.productId);
    expect(secondProduct?.product.imageKey).not.toBe(second.oldKey);
    finalization.release();
    await waiting;

    const firstProduct = await first.repository.findById(first.productId);
    const files = await readdir(permanentDirectory);
    expect(files.sort()).toEqual(
      [firstProduct!.product.imageKey, secondProduct!.product.imageKey].sort(),
    );
    expect(await readdir(temporaryDirectory)).toEqual([]);
  });

  it('does not restore a stale image through a concurrent status change', async () => {
    const { logger, repository, categories, storage, productId } = await setupProduct();
    const statusReady = gate();
    const continueStatus = gate();
    const originalUpdate = repository.update.bind(repository);
    vi.spyOn(repository, 'update').mockImplementationOnce(
      async (product, expectedVersion) => {
        statusReady.release();
        await continueStatus.promise;
        return originalUpdate(product, expectedVersion);
      },
    );
    const changeStatus = new ChangeProductStatusUseCase(repository);
    const replace = new UpdateProductUseCase(logger, storage, repository, categories);
    const statusRun = changeStatus.execute({
      actor,
      productId,
      expectedVersion: 1,
      isActive: false,
    });
    await statusReady.promise;
    const image = await temporaryImage();
    await replace.execute({ actor, productId, expectedVersion: 1, changes: {}, image });
    continueStatus.release();
    await expect(statusRun).rejects.toMatchObject({ code: 'PRODUCT_CONFLICT' });

    const { product, files, temporaryFiles } = await imageState(repository, productId);
    expect(product?.product.isActive).toBe(true);
    expect(files).toEqual([product!.product.imageKey]);
    expect(temporaryFiles).toEqual([]);
  });
});
