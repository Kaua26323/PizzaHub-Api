import { describe, expect, it } from 'vitest';
import {
  admin,
  api,
  database,
  expectError,
  expectNoTemporaryFiles,
  png,
  seedCategory,
  seedProduct,
  storedNames,
} from '../helpers/product-api';

const firstVersion = '"product-v1"';

describe('product If-Match preconditions', () => {
  it('exposes a reusable ETag, increments the version, and rejects a stale text edit', async () => {
    await seedCategory();
    const product = await seedProduct();
    const listed = await api().get('/products').set('Authorization', admin()).expect(200);
    const etag = listed.body.data[0].etag;
    expect(etag).toBe(firstVersion);
    expect(listed.body.data[0]).not.toHaveProperty('version');

    await api()
      .patch(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', etag)
      .field('name', 'Renamed')
      .expect(204);

    const stale = await api()
      .patch(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', etag)
      .field('price', '99.00')
      .expect(412);
    expectError(stale, 'PRODUCT_CONFLICT');

    const row = await database().query<{ name: string; price: string; version: number }>(
      'SELECT name, price, version FROM products WHERE id = $1',
      [product.id],
    );
    expect(row.rows[0]).toEqual({ name: 'Renamed', price: '30.00', version: 2 });
  });

  it.each(['name', 'price'] as const)(
    'allows only one concurrent %s edit using the same version',
    async (field) => {
      await seedCategory();
      const product = await seedProduct();
      const values =
        field === 'name' ? ['First name', 'Second name'] : ['40.00', '50.00'];
      const responses = await Promise.all(
        values.map((value) =>
          api()
            .patch(`/products/${product.id}`)
            .set('Authorization', admin())
            .set('If-Match', firstVersion)
            .field(field, value),
        ),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([204, 412]);
      const row = await database().query<{ version: number }>(
        'SELECT version FROM products WHERE id = $1',
        [product.id],
      );
      expect(row.rows[0]?.version).toBe(2);
    },
  );

  it('applies the same precondition to status changes and deletion', async () => {
    await seedCategory();
    const product = await seedProduct();

    await api()
      .patch(`/products/${product.id}/status`)
      .set('Authorization', admin())
      .set('If-Match', firstVersion)
      .send({ isActive: false })
      .expect(204);

    const staleDelete = await api()
      .delete(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', firstVersion)
      .expect(412);
    expectError(staleDelete, 'PRODUCT_CONFLICT');
    expect(await storedNames()).toContain(product.imageKey);

    const staleStatus = await api()
      .patch(`/products/${product.id}/status`)
      .set('Authorization', admin())
      .set('If-Match', firstVersion)
      .send({ isActive: true })
      .expect(412);
    expectError(staleStatus, 'PRODUCT_CONFLICT');

    const row = await database().query<{ is_active: boolean; version: number }>(
      'SELECT is_active, version FROM products WHERE id = $1',
      [product.id],
    );
    expect(row.rows[0]).toEqual({ is_active: false, version: 2 });
  });

  it('rejects a status change based on a product edited through the ordinary PATCH route', async () => {
    await seedCategory();
    const product = await seedProduct();
    await api()
      .patch(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', firstVersion)
      .field('price', '35.00')
      .expect(204);

    const stale = await api()
      .patch(`/products/${product.id}/status`)
      .set('Authorization', admin())
      .set('If-Match', firstVersion)
      .send({ isActive: false })
      .expect(412);
    expectError(stale, 'PRODUCT_CONFLICT');
    const row = await database().query<{
      price: string;
      is_active: boolean;
      version: number;
    }>('SELECT price, is_active, version FROM products WHERE id = $1', [product.id]);
    expect(row.rows[0]).toEqual({ price: '35.00', is_active: true, version: 2 });
  });

  it('mutates two different products independently from version 1', async () => {
    await seedCategory();
    const first = await seedProduct();
    const second = await seedProduct();
    const responses = await Promise.all([
      api()
        .patch(`/products/${first.id}`)
        .set('Authorization', admin())
        .set('If-Match', firstVersion)
        .field('name', 'First'),
      api()
        .patch(`/products/${second.id}`)
        .set('Authorization', admin())
        .set('If-Match', firstVersion)
        .field('name', 'Second'),
    ]);
    expect(responses.map((response) => response.status)).toEqual([204, 204]);
    const rows = await database().query<{ id: string; version: number }>(
      'SELECT id, version FROM products WHERE id = ANY($1)',
      [[first.id, second.id]],
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.every((row) => row.version === 2)).toBe(true);
  });

  it('keeps the referenced image and cleans an uploaded image on stale replacement', async () => {
    await seedCategory();
    const product = await seedProduct();

    await api()
      .patch(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', firstVersion)
      .field('description', 'New recipe')
      .expect(204);

    const stale = await api()
      .patch(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', firstVersion)
      .attach('image', png, 'replacement.png')
      .expect(412);
    expectError(stale, 'PRODUCT_CONFLICT');
    expect(await storedNames()).toEqual([product.imageKey]);
    await expectNoTemporaryFiles();

    await api()
      .patch(`/products/${product.id}`)
      .set('Authorization', admin())
      .set('If-Match', '"product-v2"')
      .attach('image', png, 'replacement.png')
      .expect(204);
    const row = await database().query<{ image_key: string; version: number }>(
      'SELECT image_key, version FROM products WHERE id = $1',
      [product.id],
    );
    expect(row.rows[0]?.version).toBe(3);
    expect(row.rows[0]?.image_key).not.toBe(product.imageKey);
    expect(await storedNames()).toEqual([row.rows[0]!.image_key]);
    await expectNoTemporaryFiles();
  });

  it.each([
    undefined,
    '1',
    '-1',
    '1.5',
    '"product-v0"',
    'W/"product-v1"',
    '*',
    '"product-v2147483648"',
  ])('validates If-Match value %s consistently', async (value) => {
    await seedCategory();
    const product = await seedProduct();
    const mutate = (path: string, method: 'patch' | 'delete') => {
      const call = method === 'delete' ? api().delete(path) : api().patch(path);
      call.set('Authorization', admin());
      if (value !== undefined) call.set('If-Match', value);
      return call;
    };
    const status = value === undefined ? 428 : 400;
    const code = value === undefined ? 'PRECONDITION_REQUIRED' : 'VALIDATION_ERROR';

    expectError(
      await mutate(`/products/${product.id}`, 'patch')
        .field('name', 'New')
        .expect(status),
      code,
    );
    expectError(
      await mutate(`/products/${product.id}/status`, 'patch')
        .send({ isActive: false })
        .expect(status),
      code,
    );
    expectError(await mutate(`/products/${product.id}`, 'delete').expect(status), code);
    expect(
      (
        await database().query<{ version: number }>(
          'SELECT version FROM products WHERE id = $1',
          [product.id],
        )
      ).rows[0]?.version,
    ).toBe(1);
  });
});
