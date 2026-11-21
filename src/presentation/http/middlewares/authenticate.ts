import type { Middleware } from './compose-middlewares';
import { setAuthenticatedActor } from '../request/request-context';
import { AuthenticationError } from '@/application/errors/authentication-error';

import type { UsersRepository } from '@/application/repositories/users-repository';
import type { AccessTokenProvider } from '@/application/services/access-token-provider';

export function authenticate(
  accessTokenProvider: AccessTokenProvider,
  usersRepository: Pick<UsersRepository, 'findAuthorizationById'>,
): Middleware {
  return async (request, _response, next) => {
    const authorization = request.headers.authorization;

    if (!authorization) {
      throw new AuthenticationError(
        'AUTHENTICATION_REQUIRED',
        'Authentication is required.',
      );
    }

    const match = /^Bearer ([^\s]+)$/i.exec(authorization);

    if (!match) {
      throw new AuthenticationError(
        'AUTHENTICATION_REQUIRED',
        'Invalid authorization header.',
      );
    }

    const token = match[1];

    if (!token) {
      throw new AuthenticationError(
        'AUTHENTICATION_REQUIRED',
        'Invalid authorization header.',
      );
    }

    const claims = await accessTokenProvider.verify(token);
    const currentUser = await usersRepository.findAuthorizationById(claims.userId);

    if (!currentUser || currentUser.role !== claims.role) {
      throw new AuthenticationError('INVALID_ACCESS_TOKEN', 'Invalid access token.');
    }

    setAuthenticatedActor(request, { id: currentUser.id, role: currentUser.role });

    return next();
  };
}
