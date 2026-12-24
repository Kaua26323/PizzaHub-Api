import type { Logger } from '@/application/services/logger';
import type { ImageStorage } from '@/application/services/image-storage';
import { CreateProductUseCase } from '@/application/use-cases/catalog/create-product';

import { CreateProductController } from '@/presentation/http/controllers/catalog/products/create-product-controller';
import type { ProductMultipartOptions } from '@/presentation/http/controllers/catalog/products/product-multipart-options';

import { SystemClock } from '@/infrastructure/time/system-clock';
import { pool } from '@/infrastructure/database/postgres/connection/pool';
import { NodeIdGenerator } from '@/infrastructure/identifiers/node-id-generator';
import { PostgresProductsRepository } from '@/infrastructure/database/postgres/repositories/postgres-products-repository';
import { PostgresCategoriesRepository } from '@/infrastructure/database/postgres/repositories/postgres-categories-repository';

export function makeCreateProductController(
  logger: Logger,
  options: ProductMultipartOptions,
  imageStorage: ImageStorage,
): CreateProductController {
  const clock = new SystemClock();
  const idGenerator = new NodeIdGenerator();
  const productsRepository = new PostgresProductsRepository(pool);
  const categoriesRepository = new PostgresCategoriesRepository(pool);

  const createProductUseCase = new CreateProductUseCase(
    clock,
    logger,
    idGenerator,
    imageStorage,
    productsRepository,
    categoriesRepository,
  );

  return new CreateProductController(createProductUseCase, options);
}
