import { ConflictError } from '@/application/errors/conflict-error';
import { AuthorizationError } from '@/application/errors/authorization-error';
import { ResourceNotFoundError } from '@/application/errors/resource-not-found-error';

import type { AuthenticatedActor } from '@/application/authenticated-actor';
import type { ProductsRepository } from '@/application/repositories/products-repository';

export type ChangeProductStatusDTO = {
  actor: AuthenticatedActor;
  productId: string;
  isActive: boolean;
  expectedVersion: number;
};

class ChangeProductStatusUseCase {
  constructor(private readonly productsRepository: ProductsRepository) {}

  async execute({
    actor,
    productId,
    isActive,
    expectedVersion,
  }: ChangeProductStatusDTO): Promise<void> {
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

    const product = current.product;

    if (isActive) {
      product.activate();
    } else {
      product.deactivate();
    }

    const updated = await this.productsRepository.update(product, expectedVersion);

    if (updated === null) {
      if (!(await this.productsRepository.findById(productId))) {
        throw new ResourceNotFoundError('PRODUCT_NOT_FOUND', 'Product not found.');
      }

      throw new ConflictError('PRODUCT_CONFLICT', 'Product changed during update.');
    }
  }
}

export { ChangeProductStatusUseCase };
