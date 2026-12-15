import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import {
  ActorContext,
  ROLE_RANKS,
  Role,
  normalizeDepartment,
  normalizeRole,
} from './roles.util';

export const ROLES_KEY = 'pbb_required_roles';
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

export interface AuthenticatedRequest extends Request {
  actor: ActorContext;
}

export const Actor = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ActorContext => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    return request.actor;
  },
);

@Injectable()
export class GovernanceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    this.verifyOptionalApiKey(request);

    const actorId = this.readHeader(request, 'x-actor-id');
    const rawRole = this.readHeader(request, 'x-actor-role');
    const rawDepartment = this.readHeader(request, 'x-actor-department');

    if (!actorId || !rawRole || !rawDepartment) {
      throw new UnauthorizedException(
        'Missing required caller identity headers: x-actor-id, x-actor-role, x-actor-department',
      );
    }

    const role = normalizeRole(rawRole);
    if (!role) {
      throw new UnauthorizedException(
        `Invalid x-actor-role "${rawRole}". Expected one of: staff, manager, admin`,
      );
    }

    const department = normalizeDepartment(rawDepartment);
    if (!department) {
      throw new UnauthorizedException('Header x-actor-department cannot be empty');
    }

    const actor: ActorContext = {
      id: actorId,
      role,
      department,
    };
    request.actor = actor;

    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (requiredRoles && requiredRoles.length > 0) {
      const actorRank = ROLE_RANKS[actor.role];
      const allowed = requiredRoles.some((reqRole) => actorRank >= ROLE_RANKS[reqRole]);
      if (!allowed) {
        throw new ForbiddenException(
          `Role "${actor.role}" lacks required permission (${requiredRoles.join(', ')})`,
        );
      }
    }

    return true;
  }

  private verifyOptionalApiKey(request: Request): void {
    const configuredKey = this.configService.get<string>('PBB_API_KEY')?.trim();
    if (!configuredKey) {
      return;
    }

    const headerKey = this.readHeader(request, 'x-api-key');
    const authHeader = this.readHeader(request, 'authorization');
    const bearerKey = authHeader?.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : undefined;

    if (headerKey !== configuredKey && bearerKey !== configuredKey) {
      throw new UnauthorizedException('Invalid or missing API key');
    }
  }

  private readHeader(request: Request, name: string): string | undefined {
    const raw = request.headers[name];
    if (Array.isArray(raw)) {
      return raw[0]?.trim();
    }
    return typeof raw === 'string' ? raw.trim() : undefined;
  }
}

