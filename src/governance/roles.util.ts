export type Role = 'staff' | 'manager' | 'admin';

export interface ActorContext {
  id: string;
  role: Role;
  department: string;
}

export const ROLE_RANKS: Record<Role, number> = {
  staff: 1,
  manager: 2,
  admin: 3,
};

export const VALID_ROLES: readonly Role[] = ['staff', 'manager', 'admin'];

export function isValidRole(value: string): value is Role {
  return value === 'staff' || value === 'manager' || value === 'admin';
}

export function normalizeRole(value: string): Role | null {
  const normalized = value.trim().toLowerCase();
  return isValidRole(normalized) ? normalized : null;
}

export function normalizeDepartment(value: string): string {
  return value.trim().toLowerCase();
}

export function getAllowedMinRoles(actorRole: Role): Role[] {
  const actorRank = ROLE_RANKS[actorRole];
  return VALID_ROLES.filter((role) => ROLE_RANKS[role] <= actorRank);
}

export function canActorAssignRole(actorRole: Role, targetMinRole: Role): boolean {
  return ROLE_RANKS[actorRole] >= ROLE_RANKS[targetMinRole];
}

export function canActorAccessDepartment(
  actorRole: Role,
  actorDepartment: string,
  targetDepartment: string,
): boolean {
  const normalizedTarget = normalizeDepartment(targetDepartment);
  if (actorRole === 'admin') {
    return true;
  }
  return normalizedTarget === 'general' || normalizedTarget === normalizeDepartment(actorDepartment);
}

