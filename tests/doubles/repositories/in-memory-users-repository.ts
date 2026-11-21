import type {
  ChangeRoleAndRevokeSessionsParams,
  ChangeRoleAndRevokeSessionsResult,
  CreateInitialAdminResult,
  UsersRepository,
} from '@/application/repositories/users-repository';
import type { AuthSessionsRepository } from '@/application/repositories/auth-sessions-repository';
import { User } from '@/domain/entities/user';

function cloneUser(user: User): User {
  return new User({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    passwordHash: user.passwordHash,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  });
}

class InMemoryUsersRepository implements UsersRepository {
  public readonly users: User[] = [];
  constructor(
    private readonly authSessionsRepository?: Pick<
      AuthSessionsRepository,
      'revokeAllByUserId'
    >,
  ) {}

  async create(data: User): Promise<void> {
    this.users.push(cloneUser(data));
  }

  async createInitialAdmin(data: User): Promise<CreateInitialAdminResult> {
    if (this.users.some((user) => user.role === 'ADMIN')) {
      return { status: 'admin-already-exists' };
    }

    this.users.push(cloneUser(data));

    return { status: 'created' };
  }

  async listUsers(): Promise<User[]> {
    return this.users.map(cloneUser);
  }

  async findById(userId: string): Promise<User | null> {
    const user = this.users.find((item) => item.id === userId);

    return user ? cloneUser(user) : null;
  }

  async findAuthorizationById(userId: string) {
    const user = this.users.find((item) => item.id === userId);
    return user ? { id: user.id, role: user.role } : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const normalizedEmail = email.trim().toLowerCase();
    const user = this.users.find((item) => item.email === normalizedEmail);

    return user ? cloneUser(user) : null;
  }

  async changeRoleAndRevokeSessions(
    params: ChangeRoleAndRevokeSessionsParams,
  ): Promise<ChangeRoleAndRevokeSessionsResult> {
    const user = this.users.find((item) => item.id === params.userId);

    if (!user) return { status: 'not-found' };

    if (!this.authSessionsRepository) {
      throw new Error('Auth sessions repository is required for role changes.');
    }

    user.changeRole(params.role);

    await this.authSessionsRepository.revokeAllByUserId({
      userId: params.userId,
      revokedAt: params.revokedAt,
    });

    return { status: 'changed' };
  }
}

export { InMemoryUsersRepository };
