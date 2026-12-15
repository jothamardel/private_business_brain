import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { GovernanceGuard } from './governance.guard';
import {
  canActorAccessDepartment,
  canActorAssignRole,
  getAllowedMinRoles,
  normalizeRole,
} from './roles.util';

describe('roles.util', () => {
  it('computes hierarchical allowed min_roles without alphabetical bugs', () => {
    expect(getAllowedMinRoles('staff')).toEqual(['staff']);
    expect(getAllowedMinRoles('manager')).toEqual(['staff', 'manager']);
    expect(getAllowedMinRoles('admin')).toEqual(['staff', 'manager', 'admin']);
  });

  it('validates role assignment limits', () => {
    expect(canActorAssignRole('staff', 'staff')).toBe(true);
    expect(canActorAssignRole('staff', 'manager')).toBe(false);
    expect(canActorAssignRole('manager', 'admin')).toBe(false);
    expect(canActorAssignRole('admin', 'admin')).toBe(true);
  });

  it('validates department access', () => {
    expect(canActorAccessDepartment('staff', 'engineering', 'general')).toBe(true);
    expect(canActorAccessDepartment('staff', 'engineering', 'engineering')).toBe(true);
    expect(canActorAccessDepartment('staff', 'engineering', 'finance')).toBe(false);
    expect(canActorAccessDepartment('admin', 'admin', 'finance')).toBe(true);
  });

  it('normalizes valid roles and rejects unknown ones', () => {
    expect(normalizeRole(' Manager ')).toBe('manager');
    expect(normalizeRole('executive')).toBeNull();
  });
});

describe('GovernanceGuard', () => {
  function createMockContext(headers: Record<string, string>) {
    const request: { headers: Record<string, string>; actor?: unknown } = { headers };
    return {
      request,
      context: {
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({
          getRequest: () => request,
        }),
      } as unknown as ExecutionContext,
    };
  }

  it('populates request.actor for valid identity headers', () => {
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) } as unknown as Reflector;
    const config = { get: jest.fn().mockReturnValue('') } as unknown as ConfigService;
    const guard = new GovernanceGuard(reflector, config);

    const { context, request } = createMockContext({
      'x-actor-id': 'user-1',
      'x-actor-role': 'Manager',
      'x-actor-department': 'Finance',
    });

    expect(guard.canActivate(context)).toBe(true);
    expect(request.actor).toEqual({
      id: 'user-1',
      role: 'manager',
      department: 'finance',
    });
  });

  it('throws UnauthorizedException when headers are missing', () => {
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) } as unknown as Reflector;
    const config = { get: jest.fn().mockReturnValue('') } as unknown as ConfigService;
    const guard = new GovernanceGuard(reflector, config);

    const { context } = createMockContext({ 'x-actor-id': 'user-1' });
    expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
  });

  it('throws ForbiddenException when actor lacks required role', () => {
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(['admin']) } as unknown as Reflector;
    const config = { get: jest.fn().mockReturnValue('') } as unknown as ConfigService;
    const guard = new GovernanceGuard(reflector, config);

    const { context } = createMockContext({
      'x-actor-id': 'user-2',
      'x-actor-role': 'staff',
      'x-actor-department': 'general',
    });
    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });

  it('enforces PBB_API_KEY when configured', () => {
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) } as unknown as Reflector;
    const config = { get: jest.fn().mockReturnValue('secret-key') } as unknown as ConfigService;
    const guard = new GovernanceGuard(reflector, config);

    const { context } = createMockContext({
      'x-actor-id': 'user-1',
      'x-actor-role': 'staff',
      'x-actor-department': 'general',
    });
    expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);

    const { context: authedContext } = createMockContext({
      'x-api-key': 'secret-key',
      'x-actor-id': 'user-1',
      'x-actor-role': 'staff',
      'x-actor-department': 'general',
    });
    expect(guard.canActivate(authedContext)).toBe(true);
  });
});

