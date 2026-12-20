import type { Server } from 'node:http';
import { describe, expect, it, vi } from 'vitest';

import { createApplicationServer } from '@/main/server';
import { pool } from '@/infrastructure/database/postgres/connection/pool';

async function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    const handleError = (error: Error): void => reject(error);

    server.once('error', handleError);

    server.listen(0, '127.0.0.1', () => {
      server.off('error', handleError);
      resolve();
    });
  });
}

async function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

describe('Application health and readiness', () => {
  it('should start the HTTP server and respond to the health check', async () => {
    const server = createApplicationServer();

    await listen(server);
    try {
      const address = server.address();

      if (address === null || typeof address === 'string') {
        throw new Error('The  HTTP server did not expose a TCP address.');
      }

      const { port } = address;

      const response = await fetch(`http://127.0.0.1:${port}/health`);

      expect(response.status).toBe(200);

      await expect(response.json()).resolves.toEqual({
        success: true,
        data: {
          status: 'ok',
        },
        error: null,
      });
    } finally {
      await close(server);
    }
  });

  it('should return 200 from health even when the database is unavailable', async () => {
    const server = createApplicationServer();

    await listen(server);

    const querySpy = vi
      .spyOn(pool, 'query')
      .mockRejectedValue(new Error('Database unavailable'));

    try {
      const address = server.address();

      if (address === null || typeof address === 'string') {
        throw new Error('The HTTP server did not expose a TCP address.');
      }

      const { port } = address;

      const response = await fetch(`http://127.0.0.1:${port}/health`);

      expect(response.status).toBe(200);

      await expect(response.json()).resolves.toEqual({
        success: true,
        data: {
          status: 'ok',
        },
        error: null,
      });

      expect(querySpy).not.toHaveBeenCalled();
    } finally {
      querySpy.mockRestore();
      await close(server);
    }
  });

  it('should return 200 when the database is available', async () => {
    const server = createApplicationServer();

    await listen(server);
    try {
      const address = server.address();

      if (address === null || typeof address === 'string') {
        throw new Error('The  HTTP server did not expose a TCP address.');
      }

      const { port } = address;

      const response = await fetch(`http://127.0.0.1:${port}/ready`);

      expect(response.status).toBe(200);

      await expect(response.json()).resolves.toEqual({
        success: true,
        data: {
          status: 'ready',
        },
        error: null,
      });
    } finally {
      await close(server);
    }
  });

  it('should return 503 when the database is unavailable', async () => {
    const server = createApplicationServer();

    await listen(server);

    const querySpy = vi
      .spyOn(pool, 'query')
      .mockRejectedValueOnce(new Error('Database unavailable'));

    try {
      const address = server.address();

      if (address === null || typeof address === 'string') {
        throw new Error('The  HTTP server did not expose a TCP address.');
      }

      const { port } = address;

      const response = await fetch(`http://127.0.0.1:${port}/ready`);

      expect(response.status).toBe(503);

      await expect(response.json()).resolves.toEqual({
        success: false,
        data: null,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Application is not ready.',
        },
      });

      expect(querySpy).toHaveBeenCalledExactlyOnceWith('SELECT 1');
    } finally {
      querySpy.mockRestore();
      await close(server);
    }
  });
});
