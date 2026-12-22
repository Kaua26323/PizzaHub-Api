import type { ImageStorage } from '@/application/services/image-storage';
import { UpdateProductUseCase } from '@/application/use-cases/catalog/update-product';

import { UpdateProductController } from '@/presentation/http/controllers/catalog/products/update-product-controller';
import type { ProductMultipartOptions } from '@/presentation/http/controllers/catalog/products/product-multipart-options';

import { pool } from '@/infrastructure/database/postgres/connection/pool';
import { PostgresProductsRepository } from '@/infrastructure/database/postgres/repositories/postgres-products-repository';
import { PostgresCategoriesRepository } from '@/infrastructure/database/postgres/repositories/postgres-categories-repository';

export function makeUpdateProductController(
  options: ProductMultipartOptions,
  imageStorage: ImageStorage,
): UpdateProductController {
  const productsRepository = new PostgresProductsRepository(pool);
  const categoriesRepository = new PostgresCategoriesRepository(pool);

  const updateProductUseCase = new UpdateProductUseCase(
    imageStorage,
    productsRepository,
    categoriesRepository,
  );

  return new UpdateProductController(updateProductUseCase, options);
}
