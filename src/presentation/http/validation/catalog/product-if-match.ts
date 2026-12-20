import { ValidationError } from '@/application/errors/validation-error';

export class ProductPreconditionRequiredError extends Error {
  constructor() {
    super('If-Match is required for product mutations.');
  }
}

/** A strong entity tag for the product version shown in product responses. */
export function parseProductIfMatch(value: string | string[] | undefined): number {
  if (value === undefined) throw new ProductPreconditionRequiredError();

  const match = typeof value === 'string' ? /^"product-v([1-9]\d*)"$/.exec(value) : null;
  const version = match ? Number(match[1]) : NaN;

  if (!Number.isSafeInteger(version) || version > 2_147_483_647) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'If-Match must be a strong product ETag such as "product-v1".',
    );
  }

  return version;
}
