import { deleteImageBestEffort } from './delete-image-best-effort';

import { ConflictError } from '@/application/errors/conflict-error';
import { AuthorizationError } from '@/application/errors/authorization-error';
import { ResourceNotFoundError } from '@/application/errors/resource-not-found-error';

import type { Logger } from '@/application/services/logger';
import type { AuthenticatedActor } from '@/application/authenticated-actor';
import type { ProductsRepository } from '@/application/repositories/products-repository';
import type { CategoriesRepository } from '@/application/repositories/categories-repository';
import type {
  StoredImage,
  ImageStorage,
  TemporaryImage,
} from '@/application/services/image-storage';

export type UpdateProductDTO = {
  actor: AuthenticatedActor;
  productId: string;
  expectedVersion: number;
  changes: {
    categoryId?: string;
    name?: string;
    description?: string;
    price?: string;
  };
  image?: TemporaryImage;
};

class UpdateProductUseCase {
  constructor(
    private readonly logger: Logger,
    private readonly imageStorage: ImageStorage,

    private readonly productsRepository: ProductsRepository,
    private readonly categoriesRepository: CategoriesRepository,
  ) {}

  async execute({
    actor,
    productId,
    expectedVersion,
    changes,
    image,
  }: UpdateProductDTO): Promise<void> {
    let storedImage: StoredImage | null = null;
    let oldImageKey: string | null = null;

    try {
      if (actor.role !== 'ADMIN') {
        throw new AuthorizationError('FORBIDDEN');
      }

      const current = await this.productsRepository.findById(productId);

      if (!current) {
        throw new ResourceNotFoundError('PRODUCT_NOT_FOUND', 'Product not found.');
      }

      if (current.version !== expectedVersion) {
        throw new ConflictError('PRODUCT_CONFLICT', 'Product changed during update.');
      }

      const productToUpdate = current.product;

      if (changes.categoryId !== undefined) {
        const category = await this.categoriesRepository.findById(changes.categoryId);

        if (!category) {
          throw new ResourceNotFoundError('CATEGORY_NOT_FOUND', 'Category not found.');
        }

        productToUpdate.changeCategory(category.id);
      }

      if (changes.name !== undefined) {
        productToUpdate.changeName(changes.name);
      }

      if (changes.description !== undefined) {
        productToUpdate.changeDescription(changes.description);
      }

      if (changes.price !== undefined) {
        productToUpdate.changePrice(changes.price);
      }

      if (image) {
        oldImageKey = productToUpdate.imageKey;

        storedImage = await this.imageStorage.finalize(image);

        productToUpdate.changeImage(
          storedImage.key,
          storedImage.mimeType,
          storedImage.size,
        );
      }

      const updated = await this.productsRepository.update(
        productToUpdate,
        expectedVersion,
      );

      if (updated === null) {
        if (!(await this.productsRepository.findById(productId))) {
          throw new ResourceNotFoundError('PRODUCT_NOT_FOUND', 'Product not found.');
        }

        throw new ConflictError('PRODUCT_CONFLICT', 'Product changed during update.');
      }
    } catch (error) {
      if (image) {
        await deleteImageBestEffort({
          imageStorage: this.imageStorage,
          logger: this.logger,
          imageKey: storedImage?.key ?? image.key,
          operation: 'update_product',
          phase: 'rollback',
          productId,
        });
      }

      throw error;
    }

    if (storedImage && oldImageKey) {
      await deleteImageBestEffort({
        imageStorage: this.imageStorage,
        logger: this.logger,
        imageKey: oldImageKey,
        operation: 'update_product',
        phase: 'post_commit',
        productId,
      });
    }
  }
}

export { UpdateProductUseCase };
