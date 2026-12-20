import { randomUUID } from 'node:crypto';
import { beforeEach, describe, it } from 'vitest';

import {
  absentId,
  api,
  createDraft,
  database,
  expectError,
  seedActor,
  seedProduct,
  staff,
} from '../helpers/order-api';

beforeEach(seedActor);

describe('order route errors through the application server', () => {
  it.each([
    ['get', '/orders/not-a-uuid', undefined],
    ['post', '/orders/not-a-uuid/items', { productId: randomUUID(), quantity: 1 }],
    ['patch', `/orders/not-a-uuid/items/${randomUUID()}`, { quantity: 2 }],
    ['delete', `/orders/not-a-uuid/items/${randomUUID()}`, undefined],
    ['patch', '/orders/not-a-uuid/submit', undefined],
    ['patch', '/orders/not-a-uuid/complete', undefined],
    ['patch', '/orders/not-a-uuid/cancel', undefined],
  ] as const)(
    'returns 400 for an invalid order ID on %s %s',
    async (method, path, body) => {
      const operation = api()[method](path).set('Authorization', staff());
      const response = await (body ? operation.send(body) : operation).expect(400);
      expectError(response, 'VALIDATION_ERROR');
    },
  );

  it.each([
    ['post', `/orders/${absentId}/items`, { productId: randomUUID(), quantity: 1 }],
    ['patch', `/orders/${absentId}/items/${randomUUID()}`, { quantity: 2 }],
    ['delete', `/orders/${absentId}/items/${randomUUID()}`, undefined],
    ['patch', `/orders/${absentId}/submit`, undefined],
    ['patch', `/orders/${absentId}/complete`, undefined],
    ['patch', `/orders/${absentId}/cancel`, undefined],
  ] as const)('returns 404 for a missing order on %s %s', async (method, path, body) => {
    const operation = api()[method](path).set('Authorization', staff());
    const response = await (body ? operation.send(body) : operation).expect(404);
    expectError(response, 'ORDER_NOT_FOUND');
  });

  it.each(['patch', 'delete'] as const)(
    'returns 404 for a missing item on %s',
    async (method) => {
      const orderId = await createDraft(method === 'patch' ? 81 : 82);
      const client = api();
      const operation = client[method](`/orders/${orderId}/items/${randomUUID()}`).set(
        'Authorization',
        staff(),
      );
      const response = await (
        method === 'patch' ? operation.send({ quantity: 2 }) : operation
      ).expect(404);
      expectError(response, 'ORDER_ITEM_NOT_FOUND');
    },
  );

  it('returns 404 for a missing product when adding an item', async () => {
    const orderId = await createDraft(83);
    const response = await api()
      .post(`/orders/${orderId}/items`)
      .set('Authorization', staff())
      .send({ productId: randomUUID(), quantity: 1 })
      .expect(404);
    expectError(response, 'PRODUCT_NOT_FOUND');
  });

  it('returns 409 for an inactive product when adding an item', async () => {
    const productId = await seedProduct();
    const orderId = await createDraft(84);
    await database().query('UPDATE products SET is_active = false WHERE id = $1', [
      productId,
    ]);
    const response = await api()
      .post(`/orders/${orderId}/items`)
      .set('Authorization', staff())
      .send({ productId, quantity: 1 })
      .expect(409);
    expectError(response, 'ORDER_STATE_CONFLICT');
  });
});
