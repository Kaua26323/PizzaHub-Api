import { ConflictError } from '@/application/errors/conflict-error';
import { AuthorizationError } from '@/application/errors/authorization-error';
import { ResourceNotFoundError } from '@/application/errors/resource-not-found-error';

import type { ImageStorage } from '@/application/services/image-storage';
import type { AuthenticatedActor } from '@/application/authenticated-actor';
import type { ProductsRepository } from '@/application/repositories/products-repository';

export type DeleteProductDTO = {
  actor: AuthenticatedActor;
  productId: string;
  expectedVersion: number;
};

class DeleteProductUseCase {
  constructor(
    private readonly imageStorage: ImageStorage,
    private readonly productsRepository: ProductsRepository,
  ) {}

  async execute({ actor, productId, expectedVersion }: DeleteProductDTO): Promise<void> {
    if (actor.role !== 'ADMIN') {
      throw new AuthorizationError('FORBIDDEN');
    }

    const current = await this.productsRepository.findById(productId);

    if (!current) {
      throw new ResourceNotFoundError('PRODUCT_NOT_FOUND', 'Product not found.');
    }

    if (current.version !== expectedVersion) {
      throw new ConflictError('PRODUCT_CONFLICT', 'Product changed during deletion.');
    }

    const product = current.product;

    const orderHistory = await this.productsRepository.hasOrderHistory(productId);

    if (orderHistory) {
      throw new ConflictError(
        'PRODUCT_HAS_ORDER_HISTORY',
        'Product with order history cannot be deleted.',
      );
    }

    const deleted = await this.productsRepository.delete(productId, expectedVersion);

    if (!deleted) {
      if (!(await this.productsRepository.findById(productId))) {
        throw new ResourceNotFoundError('PRODUCT_NOT_FOUND', 'Product not found.');
      }

      throw new ConflictError('PRODUCT_CONFLICT', 'Product changed during deletion.');
    }

    await this.imageStorage.delete(product.imageKey);
  }
}

export { DeleteProductUseCase };
