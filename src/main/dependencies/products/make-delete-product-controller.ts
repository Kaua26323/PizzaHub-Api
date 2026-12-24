import type { Logger } from '@/application/services/logger';
import type { ImageStorage } from '@/application/services/image-storage';
import { DeleteProductUseCase } from '@/application/use-cases/catalog/delete-product';

import { DeleteProductController } from '@/presentation/http/controllers/catalog/products/delete-product-controller';

import { pool } from '@/infrastructure/database/postgres/connection/pool';
import { PostgresProductsRepository } from '@/infrastructure/database/postgres/repositories/postgres-products-repository';

export function makeDeleteProductController(
  logger: Logger,
  imageStorage: ImageStorage,
): DeleteProductController {
  const productsRepository = new PostgresProductsRepository(pool);

  const deleteProductUseCase = new DeleteProductUseCase(
    logger,
    imageStorage,
    productsRepository,
  );

  return new DeleteProductController(deleteProductUseCase);
}
