import bcrypt from 'bcrypt';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';

import { Pool } from 'pg';

import {
  uploadRoot,
  assertPerformanceEnvironment,
  assertPerformanceDatabaseIdentity,
} from './safety';

assertPerformanceEnvironment();

const password = process.env.PERFORMANCE_PASSWORD;

if (!password || password.length < 12)
  throw new Error('PERFORMANCE_PASSWORD must have at least 12 characters.');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl7jKkAAAAASUVORK5CYII=',
  'base64',
);

const images: string[] = [];
const client = await pool.connect();

try {
  await assertPerformanceDatabaseIdentity(pool);
  await client.query('BEGIN');

  await client.query(
    'TRUNCATE TABLE order_items, auth_sessions, orders, products, categories, users RESTART IDENTITY CASCADE',
  );

  const hash = await bcrypt.hash(password, 12);
  const adminId = randomUUID();
  const staffId = randomUUID();
  for (const [id, name, email, role] of [
    [adminId, 'Performance Admin', 'admin@performance.invalid', 'ADMIN'],
    [staffId, 'Performance Staff', 'staff@performance.invalid', 'STAFF'],
  ]) {
    await client.query(
      'INSERT INTO users (id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
      [id, name, email, hash, role],
    );
  }

  const categories = Array.from({ length: 5 }, () => randomUUID());
  for (const [index, id] of categories.entries()) {
    await client.query('INSERT INTO categories (id, name) VALUES ($1, $2)', [
      id,
      `Performance Category ${index + 1}`,
    ]);
  }

  const products = Array.from({ length: 50 }, () => randomUUID());
  for (const [index, id] of products.entries()) {
    const key = `${id}.png`;
    images.push(key);
    await client.query(
      'INSERT INTO products (id, name, description, price, image_key, image_mime_type, image_size, is_active, category_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [
        id,
        `Performance Pizza ${index + 1}`,
        'Representative pizza for the performance baseline',
        '49.90',
        key,
        'image/png',
        image.length,
        true,
        categories[index % categories.length],
      ],
    );
  }

  const states = ['DRAFT', 'IN_PREPARATION', 'COMPLETED', 'CANCELLED'];
  for (let index = 0; index < 100; index++) {
    const orderId = randomUUID();
    const status = states[index % states.length];
    await client.query(
      'INSERT INTO orders (id, table_number, customer_name, status, created_by_user_id, submitted_at, completed_at, cancelled_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        orderId,
        (index % 20) + 1,
        `Customer ${index + 1}`,
        status,
        staffId,
        status === 'IN_PREPARATION' || status === 'COMPLETED' ? new Date() : null,
        status === 'COMPLETED' ? new Date() : null,
        status === 'CANCELLED' ? new Date() : null,
      ],
    );

    for (let item = 0; item < 2; item++) {
      const productIndex = (index * 2 + item) % products.length;
      await client.query(
        'INSERT INTO order_items (id, order_id, product_id, product_name, unit_price, quantity, notes) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [
          randomUUID(),
          orderId,
          products[productIndex],
          `Performance Pizza ${productIndex + 1}`,
          '49.90',
          item + 1,
          null,
        ],
      );
    }
  }
  await mkdir(path.join(uploadRoot, 'products'), { recursive: true });
  await mkdir(path.join(uploadRoot, 'tmp', 'products'), { recursive: true });

  for (const key of images) {
    await writeFile(path.join(uploadRoot, 'products', key), image);
  }

  await client.query('COMMIT');
  console.log(
    'Seeded 2 users, 5 categories, 50 products/images, 100 orders, and 200 order items.',
  );
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
