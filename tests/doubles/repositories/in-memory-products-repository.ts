import type {
  ListProductsFilters,
  ProductsRepository,
  VersionedProduct,
} from '@/application/repositories/products-repository';
import { Product } from '@/domain/entities/product';

function cloneProduct(product: Product): Product {
  return new Product({
    id: product.id,
    name: product.name,
    description: product.description,
    price: product.price,
    imageKey: product.imageKey,
    imageMimeType: product.imageMimeType,
    imageSize: product.imageSize,
    categoryId: product.categoryId,
    isActive: product.isActive,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  });
}

class InMemoryProductsRepository implements ProductsRepository {
  public readonly products: Product[] = [];
  public readonly productIdsWithOrderHistory = new Set<string>();
  private readonly versions = new Map<string, number>();

  async create(product: Product): Promise<void> {
    this.products.push(cloneProduct(product));
    this.versions.set(product.id, 1);
  }

  async findById(productId: string): Promise<VersionedProduct | null> {
    const product = this.products.find((item) => item.id === productId);

    return product
      ? { product: cloneProduct(product), version: this.versions.get(productId)! }
      : null;
  }

  async listAll(filters?: ListProductsFilters): Promise<VersionedProduct[]> {
    const products = filters
      ? this.products.filter((product) => product.categoryId === filters.categoryId)
      : this.products;

    return products.map((product) => ({
      product: cloneProduct(product),
      version: this.versions.get(product.id) ?? 1,
    }));
  }

  async hasOrderHistory(productId: string): Promise<boolean> {
    return this.productIdsWithOrderHistory.has(productId);
  }

  async update(product: Product, expectedVersion: number): Promise<number | null> {
    const index = this.products.findIndex((item) => item.id === product.id);

    if (index === -1 || this.versions.get(product.id) !== expectedVersion) return null;

    this.products[index] = cloneProduct(product);
    const version = expectedVersion + 1;
    this.versions.set(product.id, version);
    return version;
  }

  async delete(productId: string, expectedVersion: number): Promise<boolean> {
    const index = this.products.findIndex((product) => product.id === productId);

    if (index === -1 || this.versions.get(productId) !== expectedVersion) return false;

    this.products.splice(index, 1);
    this.productIdsWithOrderHistory.delete(productId);
    this.versions.delete(productId);
    return true;
  }
}

export { InMemoryProductsRepository };
