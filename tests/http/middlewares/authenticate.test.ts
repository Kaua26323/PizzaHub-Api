import { describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { authenticate } from '@/presentation/http/middlewares/authenticate';
import { AuthenticationError } from '@/application/errors/authentication-error';
import { JwtAccessTokenProvider } from '@/infrastructure/authentication/jwt-access-token-provider';

import type {
  AccessTokenClaims,
  AccessTokenProvider,
} from '@/application/services/access-token-provider';
import type { UserAuthorizationState } from '@/application/repositories/users-repository';

import {
  parseRequestUrl,
  getRequestContext,
  setRequestContext,
  createRequestContext,
} from '@/presentation/http/request/request-context';

const claims: AccessTokenClaims = {
  userId: '00000000-0000-4000-8000-000000000001',
  role: 'STAFF',
};

function makeSut(authorization?: string) {
  const request = {
    headers: authorization === undefined ? {} : { authorization },
  } as IncomingMessage;

  const response = {} as ServerResponse;
  const context = createRequestContext(parseRequestUrl('/users/me'), '/users/me');
  setRequestContext(request, context);

  const accessTokenProvider: AccessTokenProvider = {
    issue: vi.fn(async () => 'unused-token'),
    verify: vi.fn(async () => claims),
  };

  const usersRepository = {
    findAuthorizationById: vi.fn(async (): Promise<UserAuthorizationState | null> => ({
      id: claims.userId,
      role: claims.role,
    })),
  };

  const next = vi.fn(async (): Promise<void> => {});
  const middleware = authenticate(accessTokenProvider, usersRepository);

  return { request, response, next, middleware, accessTokenProvider, usersRepository };
}

describe('authenticate', () => {
  it('should reject requests without an authorization header', async () => {
    const { middleware, request, response, next, accessTokenProvider } = makeSut();

    await expect(middleware(request, response, next)).rejects.toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
    });

    expect(accessTokenProvider.verify).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(getRequestContext(request).actor).toBeUndefined();
  });

  it.each([
    'Basic token-123',
    'Bearer',
    'Bearer ',
    'Bearer token-123 extra',
    'Bearer  token-123',
  ])('should reject malformed authorization header: %s', async (authorization) => {
    const { middleware, request, response, next, accessTokenProvider } =
      makeSut(authorization);

    await expect(middleware(request, response, next)).rejects.toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
    });

    expect(accessTokenProvider.verify).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('should store the authenticated actor and call next for a valid bearer token', async () => {
    const { middleware, request, response, next, accessTokenProvider, usersRepository } =
      makeSut('Bearer valid-token');

    await middleware(request, response, next);

    expect(accessTokenProvider.verify).toHaveBeenCalledExactlyOnceWith('valid-token');
    expect(usersRepository.findAuthorizationById).toHaveBeenCalledExactlyOnceWith(
      claims.userId,
    );

    expect(getRequestContext(request).actor).toEqual({
      id: claims.userId,
      role: claims.role,
    });

    expect(next).toHaveBeenCalledOnce();
  });

  it('accepts a matching ADMIN role and stores the database-confirmed actor', async () => {
    const { middleware, request, response, next, accessTokenProvider, usersRepository } =
      makeSut('Bearer valid-admin-token');
    vi.mocked(accessTokenProvider.verify).mockResolvedValueOnce({
      ...claims,
      role: 'ADMIN',
    });
    usersRepository.findAuthorizationById.mockResolvedValueOnce({
      id: claims.userId,
      role: 'ADMIN',
    });

    await middleware(request, response, next);

    expect(usersRepository.findAuthorizationById).toHaveBeenCalledExactlyOnceWith(
      claims.userId,
    );
    expect(getRequestContext(request).actor).toEqual({
      id: claims.userId,
      role: 'ADMIN',
    });
    expect(next).toHaveBeenCalledOnce();
  });

  it.each([
    ['INVALID_ACCESS_TOKEN', 'Invalid access token.'],
    ['ACCESS_TOKEN_EXPIRED', 'Access token has expired.'],
  ] as const)('should propagate the %s authentication error', async (code, message) => {
    const { middleware, request, response, next, accessTokenProvider, usersRepository } =
      makeSut('Bearer invalid-token');
    const expectedError = new AuthenticationError(code, message);
    vi.mocked(accessTokenProvider.verify).mockRejectedValueOnce(expectedError);

    await expect(middleware(request, response, next)).rejects.toBe(expectedError);

    expect(next).not.toHaveBeenCalled();
    expect(usersRepository.findAuthorizationById).not.toHaveBeenCalled();
    expect(getRequestContext(request).actor).toBeUndefined();
  });

  it('should propagate unexpected access token provider errors', async () => {
    const { middleware, request, response, next, accessTokenProvider } = makeSut(
      'Bearer valid-format-token',
    );
    const expectedError = new Error('Unexpected provider failure');
    vi.mocked(accessTokenProvider.verify).mockRejectedValueOnce(expectedError);

    await expect(middleware(request, response, next)).rejects.toBe(expectedError);

    expect(next).not.toHaveBeenCalled();
    expect(getRequestContext(request).actor).toBeUndefined();
  });

  it('rejects malformed, expired, and incorrectly signed JWTs before looking up a user', async () => {
    const config = {
      secret: 'a'.repeat(32),
      issuer: 'test-issuer',
      audience: 'test-audience',
      ttlSeconds: 60,
    };

    const provider = new JwtAccessTokenProvider(config);

    const expired = await new JwtAccessTokenProvider({
      ...config,
      ttlSeconds: -1,
    }).issue(claims);

    const wrongSignature = await new JwtAccessTokenProvider({
      ...config,
      secret: 'b'.repeat(32),
    }).issue(claims);

    for (const token of ['malformed.jwt', expired, wrongSignature]) {
      const { request, response, next, usersRepository } = makeSut(`Bearer ${token}`);

      await expect(
        authenticate(provider, usersRepository)(request, response, next),
      ).rejects.toMatchObject({
        code: token === expired ? 'ACCESS_TOKEN_EXPIRED' : 'INVALID_ACCESS_TOKEN',
      });
      expect(usersRepository.findAuthorizationById).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['ADMIN', 'STAFF'],
    ['STAFF', 'ADMIN'],
  ] as const)(
    'rejects a stale %s token after a role change to %s',
    async (tokenRole, currentRole) => {
      const {
        middleware,
        request,
        response,
        next,
        accessTokenProvider,
        usersRepository,
      } = makeSut('Bearer valid-token');
      vi.mocked(accessTokenProvider.verify).mockResolvedValueOnce({
        ...claims,
        role: tokenRole,
      });
      usersRepository.findAuthorizationById.mockResolvedValueOnce({
        id: claims.userId,
        role: currentRole,
      });

      await expect(middleware(request, response, next)).rejects.toMatchObject({
        code: 'INVALID_ACCESS_TOKEN',
        message: 'Invalid access token.',
      });
      expect(usersRepository.findAuthorizationById).toHaveBeenCalledOnce();
      expect(getRequestContext(request).actor).toBeUndefined();
      expect(next).not.toHaveBeenCalled();
    },
  );

  it('rejects a signed token for a deleted user', async () => {
    const { middleware, request, response, next, usersRepository } =
      makeSut('Bearer valid-token');
    usersRepository.findAuthorizationById.mockResolvedValueOnce(null);

    await expect(middleware(request, response, next)).rejects.toMatchObject({
      code: 'INVALID_ACCESS_TOKEN',
    });
    expect(getRequestContext(request).actor).toBeUndefined();
    expect(next).not.toHaveBeenCalled();
  });

  it('fails closed and propagates an infrastructure failure', async () => {
    const { middleware, request, response, next, usersRepository } =
      makeSut('Bearer valid-token');
    const failure = new Error('Database unavailable');
    usersRepository.findAuthorizationById.mockRejectedValueOnce(failure);

    await expect(middleware(request, response, next)).rejects.toBe(failure);
    expect(getRequestContext(request).actor).toBeUndefined();
    expect(next).not.toHaveBeenCalled();
  });

  it('should propagate errors thrown by subsequent handlers', async () => {
    const { middleware, request, response, next } = makeSut('Bearer valid-token');
    const expectedError = new Error('Controller failed');
    next.mockRejectedValueOnce(expectedError);

    await expect(middleware(request, response, next)).rejects.toBe(expectedError);

    expect(next).toHaveBeenCalledOnce();
    expect(getRequestContext(request).actor).toEqual({
      id: claims.userId,
      role: claims.role,
    });
  });
});
