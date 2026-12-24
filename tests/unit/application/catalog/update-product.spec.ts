import { describe, expect, it, vi } from 'vitest';

import { Product } from '@/domain/entities/product';
import type { ProductProps } from '@/domain/entities/product';
import { Category } from '@/domain/entities/category';

import type { AuthenticatedActor } from '@/application/authenticated-actor';

import { ConflictError } from '@/application/errors/conflict-error';
import { InvalidProductError } from '@/domain/errors/invalid-product-error';
import { AuthorizationError } from '@/application/errors/authorization-error';
import { ResourceNotFoundError } from '@/application/errors/resource-not-found-error';

import type { TemporaryImage } from '@/application/services/image-storage';
import { UpdateProductUseCase } from '@/application/use-cases/catalog/update-product';

import { FakeLogger } from '@tests/doubles/services/fake-logger';
import { FakeImageStorage } from '@tests/doubles/services/fake-image-storage';
import { InMemoryProductsRepository } from '@tests/doubles/repositories/in-memory-products-repository';
import { InMemoryCategoriesRepository } from '@tests/doubles/repositories/in-memory-categories-repository';

const currentDate = new Date('2026-01-01T00:00:00.000Z');

function makeSut() {
  const logger = new FakeLogger();
  const imageStorage = new FakeImageStorage();

  const productsRepository = new InMemoryProductsRepository();
  const categoriesRepository = new InMemoryCategoriesRepository();

  const sut = new UpdateProductUseCase(
    logger,
    imageStorage,
    productsRepository,
    categoriesRepository,
  );

  return {
    sut,
    logger,
    imageStorage,
    productsRepository,
    categoriesRepository,
  };
}

function makeActor(overrides: Partial<AuthenticatedActor> = {}): AuthenticatedActor {
  return {
    id: 'admin-user-id',
    role: 'ADMIN',
    ...overrides,
  };
}

function makeProduct(overrides: Partial<ProductProps> = {}): Product {
  return new Product({
    id: 'product-id',
    name: 'Margherita',
    description: 'Tomato sauce, mozzarella and basil.',
    price: '39.90',
    imageKey: 'old-image.webp',
    imageMimeType: 'image/webp',
    imageSize: 4_000,
    categoryId: 'category-id',
    isActive: true,
    createdAt: currentDate,
    updatedAt: currentDate,
    ...overrides,
  });
}

function makeCategory(
  overrides: Partial<{
    id: string;
    name: string;
  }> = {},
): Category {
  return new Category({
    id: 'category-id',
    name: 'Pizzas',
    createdAt: currentDate,
    updatedAt: currentDate,
    ...overrides,
  });
}

function makeImage(): TemporaryImage {
  return {
    key: 'temporary-image.webp',
    mimeType: 'image/webp',
    size: 5_000,
  };
}

describe('UpdateProductUseCase', () => {
  it('rejects stale field and image edits without changing the current product', async () => {
    const { sut, imageStorage, productsRepository } = makeSut();
    await productsRepository.create(makeProduct());
    await sut.execute({
      actor: makeActor(),
      productId: 'product-id',
      expectedVersion: 1,
      changes: { price: '49.90' },
    });

    await expect(
      sut.execute({
        actor: makeActor(),
        productId: 'product-id',
        expectedVersion: 1,
        changes: { name: 'Stale name' },
        image: makeImage(),
      }),
    ).rejects.toMatchObject({ code: 'PRODUCT_CONFLICT' });

    expect(await productsRepository.findById('product-id')).toMatchObject({
      version: 2,
      product: { name: 'Margherita', price: '49.90', imageKey: 'old-image.webp' },
    });
    expect(imageStorage.deletedKeys).toContain('temporary-image.webp');
    expect(imageStorage.deletedKeys).not.toContain('old-image.webp');
  });

  it('should update the provided product fields when the actor is ADMIN', async () => {
    const { sut, imageStorage, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    await sut.execute({
      actor: makeActor(),
      productId: 'product-id',
      expectedVersion: 1,
      changes: {
        name: 'Pepperoni',
        description: 'Pepperoni and mozzarella.',
        price: '49.90',
      },
    });

    const product = await productsRepository.findById('product-id');

    expect(product?.product).toMatchObject({
      id: 'product-id',
      name: 'Pepperoni',
      description: 'Pepperoni and mozzarella.',
      price: '49.90',

      // unchanged
      categoryId: 'category-id',
      imageKey: 'old-image.webp',
      imageMimeType: 'image/webp',
      imageSize: 4_000,
      isActive: true,
    });

    expect(imageStorage.finalizedImages).toHaveLength(0);
    expect(imageStorage.deletedKeys).toHaveLength(0);
  });

  it('should update the product category when the target category exists', async () => {
    const { sut, productsRepository, categoriesRepository } = makeSut();

    await productsRepository.create(makeProduct());

    await categoriesRepository.create(
      makeCategory({
        id: 'new-category-id',
        name: 'Premium Pizzas',
      }),
    );

    await sut.execute({
      actor: makeActor(),
      productId: 'product-id',
      expectedVersion: 1,
      changes: {
        categoryId: 'new-category-id',
      },
    });

    const product = await productsRepository.findById('product-id');

    expect(product?.product.categoryId).toBe('new-category-id');
  });

  it('should reject product update when the actor is not ADMIN', async () => {
    const { sut, imageStorage, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    const execution = sut.execute({
      actor: makeActor({
        role: 'STAFF',
      }),
      productId: 'product-id',
      expectedVersion: 1,
      changes: {
        name: 'Pepperoni',
      },
      image: makeImage(),
    });

    await expect(execution).rejects.toThrow(AuthorizationError);

    expect(imageStorage.finalizedImages).toHaveLength(0);
    expect(imageStorage.deletedKeys).toEqual(['temporary-image.webp']);

    const product = await productsRepository.findById('product-id');

    expect(product?.product.name).toBe('Margherita');
  });

  it('should reject update when the product does not exist', async () => {
    const { sut, imageStorage, productsRepository } = makeSut();

    const execution = sut.execute({
      actor: makeActor(),
      productId: 'missing-product-id',
      expectedVersion: 1,
      changes: {
        name: 'Pepperoni',
      },
      image: makeImage(),
    });

    await expect(execution).rejects.toThrow(ResourceNotFoundError);
    await expect(execution).rejects.toThrow('Product not found.');

    expect(imageStorage.finalizedImages).toHaveLength(0);
    expect(imageStorage.deletedKeys).toEqual(['temporary-image.webp']);
    expect(productsRepository.products).toHaveLength(0);
  });

  it('should reject update when the target category does not exist', async () => {
    const { sut, imageStorage, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    const execution = sut.execute({
      actor: makeActor(),
      productId: 'product-id',
      expectedVersion: 1,
      changes: {
        categoryId: 'missing-category-id',
      },
      image: makeImage(),
    });

    await expect(execution).rejects.toThrow(ResourceNotFoundError);
    await expect(execution).rejects.toThrow('Category not found.');

    expect(imageStorage.finalizedImages).toHaveLength(0);
    expect(imageStorage.deletedKeys).toEqual(['temporary-image.webp']);
  });

  it('should let the domain reject invalid provided product data', async () => {
    const { sut, imageStorage, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    const execution = sut.execute({
      actor: makeActor(),
      productId: 'product-id',
      expectedVersion: 1,
      changes: {
        name: '',
      },
      image: makeImage(),
    });

    await expect(execution).rejects.toThrow(InvalidProductError);

    expect(imageStorage.finalizedImages).toHaveLength(0);
    expect(imageStorage.deletedKeys).toEqual(['temporary-image.webp']);

    const product = await productsRepository.findById('product-id');

    expect(product?.product.name).toBe('Margherita');
  });

  it('should replace the product image and delete the old image after a successful update', async () => {
    const { sut, imageStorage, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    await sut.execute({
      actor: makeActor(),
      productId: 'product-id',
      expectedVersion: 1,
      changes: {},
      image: makeImage(),
    });

    expect(imageStorage.finalizedImages).toEqual([
      {
        key: 'temporary-image.webp',
        mimeType: 'image/webp',
        size: 5_000,
      },
    ]);

    const product = await productsRepository.findById('product-id');

    expect(product?.product).toMatchObject({
      imageKey: 'stored/temporary-image.webp',
      imageMimeType: 'image/webp',
      imageSize: 5_000,
    });

    expect(imageStorage.deletedKeys).toEqual(['old-image.webp']);
  });

  it('should delete the temporary image when image finalization fails', async () => {
    const { sut, imageStorage, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    vi.spyOn(imageStorage, 'finalize').mockRejectedValueOnce(
      new Error('Image finalization failed.'),
    );

    const execution = sut.execute({
      actor: makeActor(),
      productId: 'product-id',
      expectedVersion: 1,
      changes: {},
      image: makeImage(),
    });

    await expect(execution).rejects.toThrow('Image finalization failed.');

    expect(imageStorage.finalizedImages).toHaveLength(0);
    expect(imageStorage.deletedKeys).toEqual(['temporary-image.webp']);

    const product = await productsRepository.findById('product-id');

    expect(product?.product.imageKey).toBe('old-image.webp');
  });

  it('should delete the new stored image when product persistence fails', async () => {
    const { sut, imageStorage, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    vi.spyOn(productsRepository, 'update').mockRejectedValueOnce(
      new Error('Product persistence failed.'),
    );

    const execution = sut.execute({
      actor: makeActor(),
      productId: 'product-id',
      expectedVersion: 1,
      changes: {},
      image: makeImage(),
    });

    await expect(execution).rejects.toThrow('Product persistence failed.');

    expect(imageStorage.finalizedImages).toHaveLength(1);
    expect(imageStorage.deletedKeys).toEqual(['stored/temporary-image.webp']);
    expect(imageStorage.deletedKeys).not.toContain('old-image.webp');
  });

  it('should not delete the new image when old-image cleanup fails after persistence succeeds', async () => {
    const { sut, imageStorage, logger, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    const deleteSpy = vi
      .spyOn(imageStorage, 'delete')
      .mockRejectedValueOnce(new Error('Old image cleanup failed.'));

    const productId = 'product-id';

    await sut.execute({
      actor: makeActor(),
      productId,
      expectedVersion: 1,
      changes: {},
      image: makeImage(),
    });

    expect(logger.errors).toEqual([
      {
        level: 'error',
        event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
        context: {
          errorMessage: 'Old image cleanup failed.',
          errorName: 'Error',
          imageKey: 'old-image.webp',
          operation: 'update_product',
          phase: 'post_commit',
          productId,
        },
      },
    ]);

    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith('old-image.webp');

    const product = await productsRepository.findById('product-id');

    expect(product?.product.imageKey).toBe('stored/temporary-image.webp');
  });

  it('should preserve the original error and log when rollback cleanup fails after replacing image', async () => {
    const { sut, imageStorage, logger, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    const conflictError = new ConflictError(
      'PRODUCT_CONFLICT',
      'Duplicate product name.',
    );

    vi.spyOn(productsRepository, 'update').mockRejectedValueOnce(conflictError);
    vi.spyOn(imageStorage, 'delete').mockRejectedValueOnce(new Error('S3 unavailable'));

    const productId = 'product-id';

    await expect(
      sut.execute({
        actor: makeActor(),
        productId,
        changes: {},
        expectedVersion: 1,
        image: makeImage(),
      }),
    ).rejects.toBe(conflictError);

    expect(logger.errors).toEqual([
      {
        level: 'error',
        event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
        context: {
          operation: 'update_product',
          phase: 'rollback',
          imageKey: imageStorage.storedImages[0]?.key,
          productId,
          errorName: 'Error',
          errorMessage: 'S3 unavailable',
        },
      },
    ]);
  });

  it('should not call imageStorage.delete or log when update fails without a new image', async () => {
    const { sut, imageStorage, logger, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    const deleteSpy = vi.spyOn(imageStorage, 'delete');

    vi.spyOn(productsRepository, 'update').mockRejectedValueOnce(
      new ConflictError('PRODUCT_CONFLICT', 'Duplicate product name.'),
    );

    const productId = 'product-id';

    await expect(
      sut.execute({
        actor: makeActor(),
        productId,
        changes: {},
        expectedVersion: 1,
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    expect(deleteSpy).not.toHaveBeenCalled();
    expect(logger.errors).toHaveLength(0);
  });

  it('should preserve the original error and log when rollback cleanup fails before finalize', async () => {
    const { sut, imageStorage, logger, productsRepository } = makeSut();

    await productsRepository.create(makeProduct());

    const temporaryImage = makeImage();

    vi.spyOn(imageStorage, 'delete').mockRejectedValueOnce(new Error('S3 timeout'));

    const productId = 'product-id';

    await expect(
      sut.execute({
        actor: makeActor(),
        productId,
        changes: { categoryId: 'missing-category-id' },
        expectedVersion: 1,
        image: temporaryImage,
      }),
    ).rejects.toBeInstanceOf(ResourceNotFoundError);

    expect(imageStorage.finalizedImages).toHaveLength(0);
    expect(logger.errors).toEqual([
      {
        level: 'error',
        event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
        context: {
          operation: 'update_product',
          phase: 'rollback',
          imageKey: temporaryImage.key,
          productId,
          errorName: 'Error',
          errorMessage: 'S3 timeout',
        },
      },
    ]);
  });
});
