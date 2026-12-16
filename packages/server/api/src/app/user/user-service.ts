import { AppSystemProp, cacheWrapper, system } from '@openops/server-shared';
import {
  ApplicationError,
  assertValidEmail,
  assertValidPassword,
  ErrorCode,
  isNil,
  openOpsId,
  OrganizationId,
  OrganizationRole,
  Principal,
  SeekPage,
  SignUpRequest,
  spreadIfDefined,
  User,
  UserId,
  UserMeta,
  UserStatus,
  UserWithOrganization,
} from '@openops/shared';
import bcrypt from 'bcrypt';
import dayjs from 'dayjs';
import { passwordHasher } from '../authentication/basic/password-hasher';
import { repoFactory } from '../core/db/repo-factory';
import { sendUserCreatedEvent } from '../telemetry/event-models';
import { getProjectPermissionsService } from './project-permissions-service-factory';
import { UserEntity } from './user-entity';

export const userRepo = repoFactory(UserEntity);

export const userService = {
  async create(params: CreateParams): Promise<User> {
    const hashedPassword = await passwordHasher.hash(params.password);

    return saveUser({
      id: openOpsId(),
      ...params,
      organizationRole: params.organizationRole,
      status: UserStatus.ACTIVE,
      password: hashedPassword,
    });
  },
  async createAdminUser(params: CreateParams): Promise<User> {
    const hashedPassword = await bcrypt.hash(params.password, getStaticSalt());

    return saveUser({
      id: openOpsId(),
      ...params,
      organizationRole: params.organizationRole,
      status: UserStatus.ACTIVE,
      password: hashedPassword,
    });
  },
  async update({
    id,
    status,
    organizationId,
    organizationRole,
  }: UpdateParams): Promise<User> {
    const updateResult = await userRepo().update(
      {
        id,
        organizationId,
      },
      {
        ...spreadIfDefined('status', status),
        ...spreadIfDefined('organizationRole', organizationRole),
      },
    );
    if (updateResult.affected !== 1) {
      throw new ApplicationError({
        code: ErrorCode.ENTITY_NOT_FOUND,
        params: {
          entityType: 'user',
          entityId: id,
        },
      });
    }
    return userRepo().findOneByOrFail({
      id,
      organizationId,
    });
  },
  async list({ organizationId }: ListParams): Promise<SeekPage<User>> {
    const users = await userRepo().findBy({
      organizationId,
    });

    return {
      data: users,
      next: null,
      previous: null,
    };
  },

  async verify({ id }: IdParams): Promise<User> {
    const user = await userRepo().findOneByOrFail({ id });
    if (user.verified) {
      throw new ApplicationError({
        code: ErrorCode.AUTHORIZATION,
        params: {
          message: 'User is already verified',
        },
      });
    }
    return userRepo().save({
      ...user,
      verified: true,
    });
  },

  async get({ id }: IdParams): Promise<User | null> {
    return userRepo().findOneBy({ id });
  },
  async getOneOrThrow({ id }: IdParams): Promise<User> {
    const user = await this.get({ id });
    if (isNil(user)) {
      throw new ApplicationError({
        code: ErrorCode.ENTITY_NOT_FOUND,
        params: {
          entityId: id,
          entityType: 'user',
        },
      });
    }
    return user;
  },

  async getDefaultAdmin(): Promise<User | null> {
    const adminUsers = await userRepo().findBy({
      organizationRole: OrganizationRole.ADMIN,
    });
    if (adminUsers.length === 0) {
      return null;
    }
    if (adminUsers.length > 1) {
      throw new Error(
        'More than one admin user found. Please delete admin users manually.',
      );
    }
    return adminUsers[0];
  },

  async getMetaInfo({
    principal,
  }: {
    principal: Principal;
  }): Promise<UserMeta | null> {
    const user = await this.get({ id: principal.id });

    if (isNil(user)) {
      return null;
    }

    const projectPermissions =
      await getProjectPermissionsService().getProjectPermissions(
        principal,
        user.organizationRole,
      );

    return {
      id: user.id,
      email: user.email,
      organizationId: user.organizationId,
      firstName: user.firstName,
      organizationRole: user.organizationRole,
      lastName: user.lastName,
      trackEvents: user.trackEvents,
      projectId: principal.projectId,
      projectPermissions,
    };
  },

  async delete({ id, organizationId }: DeleteParams): Promise<void> {
    const organizationWhereQuery = organizationId ? { organizationId } : {};

    await userRepo()
      .createQueryBuilder()
      .delete()
      .where({ id })
      .andWhere(organizationWhereQuery)
      .execute();
  },

  async getUserByEmailOrThrow(email: string): Promise<User> {
    const user = await userRepo().findOneBy({ email });
    if (isNil(user)) {
      throw new ApplicationError({
        code: ErrorCode.ENTITY_NOT_FOUND,
        params: {
          entityType: 'user',
          entityId: email,
        },
      });
    }
    return user;
  },

  async getUsersByEmail({ email }: { email: string }): Promise<User[]> {
    return userRepo()
      .createQueryBuilder()
      .andWhere('LOWER(email) = LOWER(:email)', { email })
      .getMany();
  },

  async getUserByEmail(email: string): Promise<User | null> {
    return userRepo()
      .createQueryBuilder()
      .where('LOWER(email) = LOWER(:email)', { email: email.trim() })
      .getOne();
  },

  async getByOrganizationAndEmail({
    organizationId,
    email,
  }: GetByOrganizationAndEmailParams): Promise<User | null> {
    const organizationWhereQuery = organizationId ? { organizationId } : {};

    return userRepo()
      .createQueryBuilder()
      .where(organizationWhereQuery)
      .andWhere('LOWER(email) = LOWER(:email)', { email })
      .getOne();
  },

  async getByOrganizationAndExternalId({
    organizationId,
    externalId,
  }: GetByOrganizationAndExternalIdParams): Promise<User | null> {
    return userRepo().findOneBy({
      organizationId,
      externalId,
    });
  },

  async updateAdminPassword({
    id,
    newPassword,
  }: UpdatePasswordParams): Promise<User> {
    assertValidPassword(newPassword);

    const hashedPassword = await bcrypt.hash(newPassword, getStaticSalt());

    await userRepo().update(id, {
      updated: dayjs().toISOString(),
      password: hashedPassword,
    });

    return userService.getOneOrThrow({ id });
  },

  async updateEmail({ id, newEmail }: UpdateEmailParams): Promise<void> {
    assertValidEmail(newEmail);

    await userRepo().update(id, {
      updated: dayjs().toISOString(),
      email: newEmail,
    });
  },

  async updateExternalId({
    id,
    newExternalId,
  }: UpdateExternalIdParams): Promise<void> {
    await userRepo().update(id, {
      updated: dayjs().toISOString(),
      externalId: newExternalId,
    });
  },

  async updateTracking({
    id,
    trackEvents,
  }: UpdateTrackingParams): Promise<void> {
    const updateResult = await userRepo().update(id, {
      trackEvents,
    });

    if (updateResult.affected !== 1) {
      throw new ApplicationError({
        code: ErrorCode.ENTITY_NOT_FOUND,
        params: {
          entityType: 'user',
          entityId: id,
        },
      });
    }

    await cacheWrapper.setKey(`track-events-${id}`, trackEvents.toString());
  },

  async getTrackEventsConfig(userId: string): Promise<string> {
    const trackEventsKey = `track-events-${userId}`;

    let trackEvents = await cacheWrapper.getKey(trackEventsKey);
    if (trackEvents) {
      return trackEvents;
    }

    const user = await userService.get({ id: userId });
    if (!user) {
      return 'false';
    }

    trackEvents = user.trackEvents?.toString() ?? 'false';
    await cacheWrapper.setKey(trackEventsKey, trackEvents);
    return trackEvents;
  },

  async addOwnerToOrganization({
    id,
    organizationId,
  }: UpdateOrganizationIdParams): Promise<void> {
    await userRepo().update(id, {
      updated: dayjs().toISOString(),
      organizationRole: OrganizationRole.ADMIN,
      organizationId,
    });
  },

  async addUserToOrganization(
    user: User,
    organizationId: OrganizationId,
  ): Promise<UserWithOrganization> {
    return userRepo().save({
      ...user,
      organizationRole: OrganizationRole.MEMBER,
      updated: dayjs().toISOString(),
      organizationId,
    });
  },
};

function saveUser(user: NewUser): Promise<User> {
  sendUserCreatedEvent(user.id, user.organizationId);

  return userRepo().save(user);
}

function getStaticSalt(): string {
  return system.getOrThrow<string>(AppSystemProp.OPENOPS_ADMIN_PASSWORD_SALT);
}

type DeleteParams = {
  id: UserId;
  organizationId: OrganizationId | null;
};

type ListParams = {
  organizationId: OrganizationId;
};

type UpdateParams = {
  id: UserId;
  status?: UserStatus;
  organizationId: OrganizationId;
  organizationRole?: OrganizationRole;
};

type CreateParams = SignUpRequest & {
  verified: boolean;
  organizationId: string | null;
  externalId?: string;
  organizationRole: OrganizationRole;
};

type NewUser = Omit<User, 'created' | 'updated'>;

type GetByOrganizationAndEmailParams = {
  organizationId: string | null;
  email: string;
};

type GetByOrganizationAndExternalIdParams = {
  organizationId: string;
  externalId: string;
};

type IdParams = {
  id: UserId;
};

type UpdatePasswordParams = {
  id: UserId;
  newPassword: string;
};

type UpdateEmailParams = {
  id: UserId;
  newEmail: string;
};

type UpdateExternalIdParams = {
  id: UserId;
  newExternalId?: string;
};

type UpdateTrackingParams = {
  id: UserId;
  trackEvents: boolean;
};

type UpdateOrganizationIdParams = {
  id: UserId;
  organizationId: string;
};
