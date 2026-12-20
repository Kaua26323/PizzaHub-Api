import type { Product } from '@/domain/entities/product';

export type ListProductsFilters = {
  categoryId: string;
};

export type VersionedProduct = { product: Product; version: number };

export type ProductsRepository = {
  create(product: Product): Promise<void>;
  findById(productId: string): Promise<VersionedProduct | null>;
  listAll(filters?: ListProductsFilters): Promise<VersionedProduct[]>;
  hasOrderHistory(productId: string): Promise<boolean>;
  update(product: Product, expectedVersion: number): Promise<number | null>;
  delete(productId: string, expectedVersion: number): Promise<boolean>;
};
