import { describe, it } from 'vitest';
import { absentId, admin, api, expectError } from '../helpers/product-api';

describe('product route errors through the application server', () => {
  it('returns 404 for a missing product status target', async () => {
    const response = await api()
      .patch(`/products/${absentId}/status`)
      .set('Authorization', admin())
      .send({ isActive: false })
      .expect(404);
    expectError(response, 'PRODUCT_NOT_FOUND');
  });

  it('returns 404 for a missing product deletion target', async () => {
    const response = await api()
      .delete(`/products/${absentId}`)
      .set('Authorization', admin())
      .expect(404);
    expectError(response, 'PRODUCT_NOT_FOUND');
  });
});
