import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { testPool } from '@tests/setup/postgres';

import { PostgresUsersRepository } from '@/infrastructure/database/postgres/repositories/postgres-users-repository';
import { PostgresAuthSessionsRepository } from '@/infrastructure/database/postgres/repositories/postgres-auth-sessions-repository';

type SessionRow = {
  id: string;
  user_id: string;
  token_family_id: string;
  refresh_token_hash: string;
  revoked_at: Date | null;
  expires_at: Date;
};

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function seed() {
  const now = new Date();
  const revokedAt = new Date(now.getTime() + 1000);
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const userId = randomUUID();
  const familyId = randomUUID();
  const firstId = randomUUID();
  const firstHash = `hash:${firstId}`;

  await testPool.query(
    `INSERT INTO users (id, name, email, role, password_hash, created_at, updated_at)
     VALUES ($1, 'Race target', $2, 'STAFF', 'test-hash', $3, $3)`,
    [userId, `${userId}@example.test`, now],
  );

  await testPool.query(
    `INSERT INTO auth_sessions
       (id, user_id, token_family_id, refresh_token_hash, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [firstId, userId, familyId, firstHash, expiresAt, now],
  );

  return { userId, familyId, firstId, firstHash, now, revokedAt, expiresAt };
}

async function connectThree(): Promise<[PoolClient, PoolClient, PoolClient]> {
  const clients: PoolClient[] = [];
  try {
    for (let i = 0; i < 3; i += 1) clients.push(await testPool.connect());
    return clients as [PoolClient, PoolClient, PoolClient];
  } catch (error) {
    for (const client of clients) client.release();
    throw error;
  }
}

async function rows(observer: PoolClient, userId: string): Promise<SessionRow[]> {
  const result = await observer.query<SessionRow>(
    `SELECT id, user_id, token_family_id, refresh_token_hash, revoked_at, expires_at
     FROM auth_sessions WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );

  return result.rows;
}

async function confirmBlocked(
  observer: PoolClient,
  waiterPid: number,
  blockerPid: number,
) {
  const deadline = Date.now() + 5000;

  while (Date.now() < deadline) {
    const result = await observer.query<{
      wait_event_type: string | null;
      blockers: number[];
    }>(
      `SELECT wait_event_type, pg_blocking_pids(pid) AS blockers
       FROM pg_stat_activity WHERE pid = $1`,
      [waiterPid],
    );

    if (
      result.rows[0]?.wait_event_type === 'Lock' &&
      result.rows[0]?.blockers.includes(blockerPid)
    ) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error(`PID ${waiterPid} did not wait on PID ${blockerPid}`);
}

function clientPool(client: PoolClient): Pool {
  // The repositories only use connect/query; the test retains and releases the client.
  return {
    connect: async () =>
      new Proxy(client, {
        get(target, key) {
          if (key === 'release') return () => undefined;
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
    query: (...args: unknown[]) => Reflect.apply(client.query, client, args),
  } as unknown as Pool;
}

function pausedRotationPool(
  client: PoolClient,
  inserted: ReturnType<typeof deferred>,
  releaseInsert: ReturnType<typeof deferred>,
): Pool {
  return {
    connect: async () =>
      new Proxy(client, {
        get(target, key) {
          if (key === 'release') return () => undefined;
          if (key === 'query') {
            return async (sql: string, values?: unknown[]) => {
              const result = await target.query(sql, values);
              if (/^\s*INSERT INTO auth_sessions\b/i.test(sql)) {
                inserted.resolve();
                await releaseInsert.promise;
              }
              return result;
            };
          }
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
  } as unknown as Pool;
}

function pausedRevocationPool(
  client: PoolClient,
  kind: 'logout-all' | 'role-change' | 'family' | 'current',
  locked: ReturnType<typeof deferred>,
  releaseLock: ReturnType<typeof deferred>,
): Pool {
  return {
    connect: async () =>
      new Proxy(client, {
        get(target, key) {
          if (key === 'release') return () => undefined;
          if (key === 'query') {
            return async (sql: string, values?: unknown[]) => {
              const result = await target.query(sql, values);
              if (
                (kind !== 'role-change' &&
                  /SELECT id\s+FROM users\s+WHERE id = \$1\s+FOR UPDATE/i.test(sql)) ||
                (kind === 'role-change' && /^\s*UPDATE users\b/i.test(sql))
              ) {
                locked.resolve();
                await releaseLock.promise;
              }
              return result;
            };
          }
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
  } as unknown as Pool;
}

async function prepareClient(client: PoolClient): Promise<number> {
  await client.query("SET statement_timeout = '8s'");
  const result = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return result.rows[0]!.pid;
}

async function cleanup(client: PoolClient) {
  try {
    await client.query('ROLLBACK');
    await client.query('RESET statement_timeout');
    client.release();
  } catch (error) {
    client.release(error as Error);
  }
}

describe('SEC-02 cross-operation revocation races', () => {
  async function repositoryRace(
    kind: 'logout-all' | 'role-change' | 'reuse' | 'family' | 'current',
  ) {
    const target = await seed();
    const { now, revokedAt, expiresAt } = target;
    const auth = new PostgresAuthSessionsRepository(testPool);
    let currentHash = target.firstHash;

    if (kind === 'reuse') {
      const middleId = randomUUID();
      currentHash = `hash:${middleId}`;
      expect(
        await auth.rotate({
          currentRefreshTokenHash: target.firstHash,
          revokedAt,
          successor: {
            id: middleId,
            refreshTokenHash: currentHash,
            ipAddress: null,
            userAgent: null,
            createdAt: now,
          },
        }),
      ).toEqual({ status: 'rotated' });
    }

    const successorId = randomUUID();
    const successorHash = `hash:${successorId}`;
    const [rotation, revocation, observer] = await connectThree();
    const inserted = deferred();
    const releaseInsert = deferred();
    let rotationPromise: Promise<unknown> | undefined;
    let revocationPromise: Promise<unknown> | undefined;

    try {
      const rotationPid = await prepareClient(rotation);
      const revocationPid = await prepareClient(revocation);
      rotationPromise = new PostgresAuthSessionsRepository(
        pausedRotationPool(rotation, inserted, releaseInsert),
      ).rotate({
        currentRefreshTokenHash: currentHash,
        revokedAt,
        successor: {
          id: successorId,
          refreshTokenHash: successorHash,
          ipAddress: null,
          userAgent: null,
          createdAt: now,
        },
      });
      void rotationPromise.catch((error: unknown) => inserted.reject(error));
      await inserted.promise;
      const revocationPool = clientPool(revocation);

      if (kind === 'logout-all') {
        revocationPromise = new PostgresAuthSessionsRepository(
          revocationPool,
        ).revokeAllByUserId({ userId: target.userId, revokedAt });
      } else if (kind === 'role-change') {
        revocationPromise = new PostgresUsersRepository(
          revocationPool,
        ).changeRoleAndRevokeSessions({
          userId: target.userId,
          role: 'ADMIN',
          revokedAt,
        });
      } else if (kind === 'family') {
        revocationPromise = new PostgresAuthSessionsRepository(
          revocationPool,
        ).revokeFamily({ tokenFamilyId: target.familyId, revokedAt });
      } else if (kind === 'current') {
        revocationPromise = new PostgresAuthSessionsRepository(
          revocationPool,
        ).revokeCurrent({ refreshTokenHash: target.firstHash, revokedAt });
      } else {
        revocationPromise = new PostgresAuthSessionsRepository(revocationPool).rotate({
          currentRefreshTokenHash: target.firstHash,
          revokedAt,
          successor: {
            id: randomUUID(),
            refreshTokenHash: `unused:${randomUUID()}`,
            ipAddress: null,
            userAgent: null,
            createdAt: now,
          },
        });
      }

      await confirmBlocked(observer, revocationPid, rotationPid);
      releaseInsert.resolve();
      expect(await rotationPromise).toEqual({ status: 'rotated' });

      const revocationResult = await revocationPromise;

      if (kind === 'role-change') {
        expect(revocationResult).toEqual({ status: 'changed' });
      }

      if (kind === 'reuse') {
        expect(revocationResult).toEqual({
          status: 'reuse-detected',
          tokenFamilyId: target.familyId,
        });
      }

      const committed = await rows(observer, target.userId);
      const successor = committed.find((row) => row.refresh_token_hash === successorHash);
      expect(successor).toMatchObject({
        user_id: target.userId,
        token_family_id: target.familyId,
        refresh_token_hash: successorHash,
        expires_at: expiresAt,
      });

      if (kind === 'role-change') {
        const role = await observer.query<{ role: string }>(
          'SELECT role FROM users WHERE id = $1',
          [target.userId],
        );
        expect(role.rows[0]?.role).toBe('ADMIN');
      }

      expect(successor?.revoked_at).not.toBeNull();
      expect(
        committed.filter((row) => row.revoked_at === null && row.expires_at > now),
      ).toHaveLength(0);
    } finally {
      releaseInsert.resolve();
      if (rotationPromise) await rotationPromise.catch(() => undefined);
      if (revocationPromise) await revocationPromise.catch(() => undefined);
      await cleanup(rotation);
      await cleanup(revocation);
      observer.release();
    }
  }

  async function revocationFirst(
    kind: 'logout-all' | 'role-change' | 'family' | 'current',
  ) {
    const target = await seed();
    const { now, revokedAt } = target;
    const [revocation, rotation, observer] = await connectThree();
    const locked = deferred();
    const releaseLock = deferred();
    let revocationPromise: Promise<unknown> | undefined;
    let rotationPromise: Promise<unknown> | undefined;
    const successorHash = `hash:${randomUUID()}`;

    try {
      const revocationPid = await prepareClient(revocation);
      const rotationPid = await prepareClient(rotation);
      const pool = pausedRevocationPool(revocation, kind, locked, releaseLock);
      revocationPromise =
        kind === 'logout-all'
          ? new PostgresAuthSessionsRepository(pool).revokeAllByUserId({
              userId: target.userId,
              revokedAt,
            })
          : kind === 'current'
            ? new PostgresAuthSessionsRepository(pool).revokeCurrent({
                refreshTokenHash: target.firstHash,
                revokedAt,
              })
            : kind === 'family'
              ? new PostgresAuthSessionsRepository(pool).revokeFamily({
                  tokenFamilyId: target.familyId,
                  revokedAt,
                })
              : new PostgresUsersRepository(pool).changeRoleAndRevokeSessions({
                  userId: target.userId,
                  role: 'ADMIN',
                  revokedAt,
                });
      void revocationPromise.catch((error: unknown) => locked.reject(error));
      await locked.promise;

      rotationPromise = new PostgresAuthSessionsRepository(clientPool(rotation)).rotate({
        currentRefreshTokenHash: target.firstHash,
        revokedAt,
        successor: {
          id: randomUUID(),
          refreshTokenHash: successorHash,
          ipAddress: null,
          userAgent: null,
          createdAt: now,
        },
      });
      await confirmBlocked(observer, rotationPid, revocationPid);
      releaseLock.resolve();
      if (kind === 'role-change')
        expect(await revocationPromise).toEqual({ status: 'changed' });
      else await revocationPromise;
      expect(await rotationPromise).toEqual({ status: 'revoked' });
      expect(await rows(observer, target.userId)).toMatchObject([
        { refresh_token_hash: target.firstHash, revoked_at: revokedAt },
      ]);
      expect(
        (await rows(observer, target.userId)).some(
          (row) => row.refresh_token_hash === successorHash,
        ),
      ).toBe(false);
    } finally {
      releaseLock.resolve();
      if (revocationPromise) await revocationPromise.catch(() => undefined);
      if (rotationPromise) await rotationPromise.catch(() => undefined);
      await cleanup(revocation);
      await cleanup(rotation);
      observer.release();
    }
  }

  it(
    'repository: logout-all revokes a concurrently rotated successor',
    () => repositoryRace('logout-all'),
    20000,
  );
  it(
    'repository: role change revokes a concurrently rotated successor',
    () => repositoryRace('role-change'),
    20000,
  );
  it(
    'repository: reuse detection revokes a concurrently rotated successor',
    () => repositoryRace('reuse'),
    20000,
  );
  it(
    'repository: family revocation catches a concurrently rotated successor',
    () => repositoryRace('family'),
    20000,
  );
  it(
    'repository: logout-current closes a concurrently rotated session',
    () => repositoryRace('current'),
    20000,
  );
  it(
    'repository: rotation revalidates after logout-all holds the user lock',
    () => revocationFirst('logout-all'),
    20000,
  );
  it(
    'repository: rotation revalidates after role change holds the user lock',
    () => revocationFirst('role-change'),
    20000,
  );
  it(
    'repository: rotation revalidates after family revocation holds the user lock',
    () => revocationFirst('family'),
    20000,
  );
  it(
    'repository: rotation revalidates after logout-current holds the user lock',
    () => revocationFirst('current'),
    20000,
  );
});
