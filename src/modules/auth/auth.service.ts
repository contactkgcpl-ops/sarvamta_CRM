import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../../config/db';
import { env } from '../../config/env';
import { AuthenticatedUser } from '../../middleware/auth.middleware';
import { SessionService } from '../sessions/session.service';
import {
  buildUserHierarchyTree,
  getDescendantUserIds,
  validateParentUserAssignment
} from '../../services/hierarchy.service';

const DEFAULT_PERMISSION_MODULES = [
  'DASHBOARD',
  'CRM',
  'SALES',
  'PURCHASE',
  'INVENTORY',
  'PRODUCTION',
  'ORDERS',
  'DISPATCH',
  'FINANCE',
  'HR',
  'REPORTS',
  'SETTINGS'
] as const;

const DEFAULT_PERMISSION_ACTIONS = [
  'VIEW',
  'CREATE',
  'EDIT',
  'DELETE',
  'APPROVE',
  'EXPORT',
  'PRINT'
] as const;

function createHttpError(message: string, statusCode: number, field?: string) {
  const err: any = new Error(message);
  err.statusCode = statusCode;
  err.errors = [field ? { field, message } : { message }];
  return err;
}

export class AuthService {
  /**
   * Ensures all standard RBAC permissions exist in the database (idempotent).
   */
  static async ensureDefaultPermissions(client: any = prisma) {
    const existing = await client.permission.findMany({
      select: { id: true, module: true, action: true }
    });
    const existingKeys = new Set(existing.map((p: any) => `${p.module}:${p.action}`));

    for (const mod of DEFAULT_PERMISSION_MODULES) {
      for (const action of DEFAULT_PERMISSION_ACTIONS) {
        const key = `${mod}:${action}`;
        if (!existingKeys.has(key)) {
          await client.permission.upsert({
            where: { module_action: { module: mod, action } },
            update: {},
            create: {
              module: mod,
              action,
              description: `Can ${action.toLowerCase()} in ${mod.toLowerCase()}`
            }
          });
        }
      }
    }

    return client.permission.findMany({
      orderBy: [{ module: 'asc' }, { action: 'asc' }]
    });
  }

  private static async validatePermissionIds(permissionIds: string[]) {
    if (permissionIds.length === 0) return;
    await this.ensureDefaultPermissions();
    const found = await prisma.permission.findMany({
      where: { id: { in: permissionIds } },
      select: { id: true }
    });
    if (found.length !== new Set(permissionIds).size) {
      throw createHttpError('One or more selected permissions do not exist.', 400, 'permissionIds');
    }
  }
  static validatePasswordStrength(password: string) {
    if (!password || password.length < 8) {
      const err: any = new Error('Password must be at least 8 characters long.');
      err.statusCode = 400;
      throw err;
    }
    if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
      const err: any = new Error('Password must contain at least one letter and one number.');
      err.statusCode = 400;
      throw err;
    }
  }

  static normalizeWebsite(website?: string | null): string | null {
    const raw = website?.trim();
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) return raw;
    return `https://${raw}`;
  }

  static validateLogoUrl(logoUrl?: string | null): string | null {
    const raw = logoUrl?.trim();
    if (!raw) return null;
    if (raw.length > 3_000_000) {
      const err: any = new Error('Company logo file is too large. Please upload an image under 2MB.');
      err.statusCode = 400;
      throw err;
    }
    const isDataImage = /^data:image\/(png|jpeg|jpg|webp|svg\+xml|gif);base64,/i.test(raw);
    const isHttpUrl = /^https?:\/\//i.test(raw);
    if (!isDataImage && !isHttpUrl) {
      const err: any = new Error('Invalid logo format. Upload PNG, JPG, WEBP, or SVG image.');
      err.statusCode = 400;
      throw err;
    }
    return raw;
  }

  static async getSetupStatus() {
    const [userCount, company] = await Promise.all([
      prisma.user.count(),
      prisma.company.findFirst({
        select: { id: true, name: true, website: true, logoUrl: true }
      })
    ]);
    return {
      isInitialized: userCount > 0,
      hasCompany: Boolean(company),
      companyName: company?.name || '',
      company: company
        ? {
            id: company.id,
            name: company.name,
            website: company.website || '',
            logoUrl: company.logoUrl || ''
          }
        : null
    };
  }

  static async setupCompany(data: {
    companyName?: string;
    name?: string;
    website?: string;
    logoUrl?: string;
    logo?: string;
  }) {
    const existingUsers = await prisma.user.count();
    if (existingUsers > 0) {
      const err: any = new Error('Initial software setup is already complete. Company creation is locked.');
      err.statusCode = 403;
      throw err;
    }

    const resolvedName = (data.companyName ?? data.name ?? '').trim();
    if (!resolvedName) {
      const err: any = new Error('Company name is required.');
      err.statusCode = 400;
      throw err;
    }

    const resolvedWebsite = this.normalizeWebsite(data.website);
    const resolvedLogo = this.validateLogoUrl(data.logoUrl ?? data.logo);

    const existingCompany = await prisma.company.findFirst();
    const company = existingCompany
      ? await prisma.company.update({
          where: { id: existingCompany.id },
          data: {
            name: resolvedName,
            website: resolvedWebsite,
            logoUrl: resolvedLogo
          }
        })
      : await prisma.company.create({
          data: {
            name: resolvedName,
            code: 'COMP',
            email: 'pending-setup@company.local',
            phone: '',
            website: resolvedWebsite,
            logoUrl: resolvedLogo,
            address: '',
            city: '',
            state: '',
            pincode: '',
            country: 'India',
            currency: 'INR'
          }
        });

    return {
      id: company.id,
      name: company.name,
      code: company.code,
      website: company.website || '',
      logoUrl: company.logoUrl || ''
    };
  }

  static async setupInitialAdmin(data: {
    companyName?: string;
    website?: string;
    logoUrl?: string;
    name?: string;
    firstName?: string;
    lastName?: string;
    email: string;
    password: string;
    phone?: string;
  }) {
    const existingUsers = await prisma.user.count();
    if (existingUsers > 0) {
      const err: any = new Error('Initial software setup is already complete. Admin registration is locked.');
      err.statusCode = 403;
      throw err;
    }

    let firstName = data.firstName?.trim() || '';
    let lastName = data.lastName?.trim() || '';
    if (!firstName && data.name?.trim()) {
      const parts = data.name.trim().split(/\s+/);
      firstName = parts[0] || '';
      lastName = parts.slice(1).join(' ');
    }

    if (!firstName) {
      const err: any = new Error('Administrator name is required.');
      err.statusCode = 400;
      throw err;
    }
    if (!data.email?.trim() || !data.email.includes('@')) {
      const err: any = new Error('A valid admin email address is required.');
      err.statusCode = 400;
      throw err;
    }
    this.validatePasswordStrength(data.password);

    const passwordHash = await bcrypt.hash(data.password, 12);
    const normalizedEmail = data.email.toLowerCase().trim();

    const created = await prisma.$transaction(async (tx) => {
      let company = await tx.company.findFirst();
      if (!company) {
        if (!data.companyName?.trim()) {
          const err: any = new Error('Please complete Step 1 (Create Company) first.');
          err.statusCode = 400;
          throw err;
        }
        company = await tx.company.create({
          data: {
            name: data.companyName.trim(),
            code: 'COMP',
            email: normalizedEmail,
            phone: data.phone?.trim() || '',
            website: this.normalizeWebsite(data.website),
            logoUrl: this.validateLogoUrl(data.logoUrl),
            address: '',
            city: '',
            state: '',
            pincode: '',
            country: 'India',
            currency: 'INR'
          }
        });
      } else {
        const companyUpdates: Record<string, any> = {};
        if (!company.email || company.email === 'pending-setup@company.local') {
          companyUpdates.email = normalizedEmail;
        }
        if (data.companyName?.trim()) {
          companyUpdates.name = data.companyName.trim();
        }
        if (data.website !== undefined) {
          companyUpdates.website = this.normalizeWebsite(data.website);
        }
        if (data.logoUrl !== undefined) {
          companyUpdates.logoUrl = this.validateLogoUrl(data.logoUrl);
        }
        if (Object.keys(companyUpdates).length > 0) {
          company = await tx.company.update({
            where: { id: company.id },
            data: companyUpdates
          });
        }
      }

      const allPerms = await this.ensureDefaultPermissions(tx);

      // Ensure SUPER_ADMIN role exists
      let superAdminRole = await tx.role.findFirst({
        where: { companyId: company.id, code: 'SUPER_ADMIN' }
      });
      if (!superAdminRole) {
        superAdminRole = await tx.role.create({
          data: {
            companyId: company.id,
            name: 'Super Administrator',
            code: 'SUPER_ADMIN',
            description: 'Master Administrator with full system control',
            isSystem: true,
            rolePermissions: {
              create: allPerms.map((p: any) => ({ permissionId: p.id }))
            }
          }
        });
      }

      const newUser = await tx.user.create({
        data: {
          companyId: company.id,
          email: normalizedEmail,
          passwordHash,
          firstName,
          lastName,
          phone: data.phone?.trim() || null,
          isActive: true,
          userRoles: {
            create: [{ roleId: superAdminRole.id }]
          }
        }
      });

      return { company, newUser };
    });

    // Immediately issue authenticated session for the newly created Admin
    return this.login(created.newUser.email, data.password);
  }

  static async login(email: string, password: string, meta?: { ipAddress?: string; userAgent?: string }) {
    if (!email?.trim() || !password) {
      const err: any = new Error('Email and password are required');
      err.statusCode = 400;
      throw err;
    }

    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: {
        company: true,
        branch: true,
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: { permission: true }
                }
              }
            }
          }
        }
      }
    });

    if (!user || !user.isActive) {
      const err: any = new Error('Invalid email or password');
      err.statusCode = 401;
      throw err;
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      await prisma.activityLog.create({
        data: {
          companyId: user.companyId,
          userId: user.id,
          module: 'AUTH',
          action: 'LOGIN_FAILED',
          ipAddress: meta?.ipAddress || null,
          userAgent: meta?.userAgent || null
        }
      }).catch(() => {});

      const err: any = new Error('Invalid email or password');
      err.statusCode = 401;
      throw err;
    }

    const roles: string[] = [];
    const permissions = new Set<string>();

    for (const ur of user.userRoles) {
      roles.push(ur.role.code);
      if (ur.role.code === 'SUPER_ADMIN') {
        permissions.add('*');
      }
      for (const rp of ur.role.rolePermissions) {
        permissions.add(`${rp.permission.module}:${rp.permission.action}`);
      }
    }

    const session = await SessionService.startSession({
      companyId: user.companyId,
      userId: user.id,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent
    });

    const payload = { userId: user.id, companyId: user.companyId, sessionId: session.id };

    const accessToken = jwt.sign(payload, env.JWT_SECRET, {
      expiresIn: env.JWT_EXPIRES_IN as any
    });

    const refreshToken = jwt.sign({ userId: user.id, companyId: user.companyId }, env.JWT_REFRESH_SECRET, {
      expiresIn: env.JWT_REFRESH_EXPIRES_IN as any
    });

    await prisma.user.update({
      where: { id: user.id },
      data: {
        lastLoginAt: session.loginAt,
        refreshToken
      }
    });

    return {
      accessToken,
      refreshToken,
      sessionId: session.id,
      loginAt: session.loginAt,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        phone: user.phone,
        avatarUrl: user.avatarUrl,
        parentUserId: user.parentUserId,
        company: {
          id: user.company.id,
          name: user.company.name,
          code: user.company.code,
          currency: user.company.currency,
          website: user.company.website,
          logoUrl: user.company.logoUrl
        },
        branch: user.branch ? { id: user.branch.id, name: user.branch.name } : null,
        roles,
        permissions: Array.from(permissions)
      }
    };
  }

  static async refresh(refreshToken: string) {
    try {
      if (!refreshToken) {
        throw createHttpError('Refresh token is required.', 401);
      }
      const decoded = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET) as { userId: string };

      const user = await prisma.user.findUnique({
        where: { id: decoded.userId }
      });

      if (!user || user.refreshToken !== refreshToken || !user.isActive) {
        throw createHttpError('Invalid refresh token', 401);
      }

      const activeSession = await prisma.userSessionLog.findFirst({
        where: { userId: user.id, isActive: true },
        orderBy: { loginAt: 'desc' },
        select: { id: true }
      });

      const payload: Record<string, any> = { userId: user.id, companyId: user.companyId };
      if (activeSession?.id) {
        payload.sessionId = activeSession.id;
      }

      const newAccessToken = jwt.sign(payload, env.JWT_SECRET, {
        expiresIn: env.JWT_EXPIRES_IN as any
      });

      return { accessToken: newAccessToken };
    } catch (err: any) {
      if (err?.statusCode) throw err;
      throw createHttpError('Invalid or expired refresh token', 401);
    }
  }

  static async logout(userId: string, sessionId?: string | null) {
    await SessionService.endSession(userId, sessionId, 'MANUAL');
    await prisma.user.update({
      where: { id: userId },
      data: { refreshToken: null }
    });
    return true;
  }

  static async me(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        company: true,
        branch: true,
        parentUser: {
          select: { id: true, firstName: true, lastName: true, email: true }
        },
        _count: {
          select: { subUsers: true }
        },
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: { permission: true }
                }
              }
            }
          }
        }
      }
    });

    if (!user) throw createHttpError('User not found', 404);

    const roles: string[] = [];
    const permissions = new Set<string>();

    for (const ur of user.userRoles) {
      roles.push(ur.role.code);
      if (ur.role.code === 'SUPER_ADMIN') {
        permissions.add('*');
      }
      for (const rp of ur.role.rolePermissions) {
        permissions.add(`${rp.permission.module}:${rp.permission.action}`);
      }
    }

    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      company: {
        id: user.company.id,
        name: user.company.name,
        code: user.company.code,
        taxNumber: user.company.taxNumber,
        currency: user.company.currency,
        website: user.company.website,
        logoUrl: user.company.logoUrl,
        address: user.company.address,
        city: user.company.city,
        state: user.company.state
      },
      branch: user.branch ? { id: user.branch.id, name: user.branch.name } : null,
      parentUserId: user.parentUserId,
      parentUser: user.parentUser,
      subUsersCount: user._count.subUsers,
      roles,
      permissions: Array.from(permissions)
    };
  }

  static async changePassword(userId: string, currentPass: string, newPass: string) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw createHttpError('User not found', 404);

    const isMatch = await bcrypt.compare(currentPass, user.passwordHash);
    if (!isMatch) {
      const err: any = new Error('Current password does not match');
      err.statusCode = 400;
      throw err;
    }

    this.validatePasswordStrength(newPass);

    const newHash = await bcrypt.hash(newPass, 12);
    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash: newHash, refreshToken: null }
    });

    return true;
  }

  private static async ensureRoleAssignmentAllowed(
    companyId: string,
    roleIds: string[] | undefined,
    actorRoles: string[]
  ) {
    if (!roleIds || roleIds.length === 0) {
      return;
    }
    const uniqueRoleIds = Array.from(new Set(roleIds.filter(Boolean)));
    const assignedRoles = await prisma.role.findMany({
      where: { id: { in: uniqueRoleIds }, companyId }
    });
    if (assignedRoles.length !== uniqueRoleIds.length) {
      throw createHttpError('One or more selected roles do not belong to this company.', 400, 'roleIds');
    }
    if (!actorRoles.includes('SUPER_ADMIN') && assignedRoles.some((r) => r.code === 'SUPER_ADMIN')) {
      throw createHttpError('Security Violation: Only Super Admin can assign the Super Administrator role.', 403, 'roleIds');
    }
  }

  static async getUsers(companyId: string) {
    const users = await prisma.user.findMany({
      where: { companyId },
      include: {
        branch: true,
        parentUser: {
          select: { id: true, firstName: true, lastName: true, email: true }
        },
        _count: {
          select: { subUsers: true }
        },
        userRoles: {
          include: { role: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return users.map(u => ({
      id: u.id,
      email: u.email,
      firstName: u.firstName,
      lastName: u.lastName,
      phone: u.phone,
      isActive: u.isActive,
      lastLoginAt: u.lastLoginAt,
      branchId: u.branchId,
      branch: u.branch ? u.branch.name : 'All Branches / Head Office',
      parentUserId: u.parentUserId,
      parentUser: u.parentUser,
      subUsersCount: u._count.subUsers,
      roleIds: u.userRoles.map(ur => ur.roleId),
      roles: u.userRoles.map(ur => ur.role.name),
      roleDetails: u.userRoles.map(ur => ({ id: ur.role.id, name: ur.role.name, code: ur.role.code }))
    }));
  }

  static async createUser(companyId: string, data: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
    phone?: string;
    branchId?: string;
    parentUserId?: string | null;
    roleIds: string[];
  }, actorRoles: string[] = []) {
    this.validatePasswordStrength(data.password);

    const existing = await prisma.user.findUnique({
      where: { email: data.email.toLowerCase().trim() }
    });
    if (existing) {
      throw createHttpError('A user with this email address already exists.', 409, 'email');
    }

    await this.ensureRoleAssignmentAllowed(companyId, data.roleIds, actorRoles);
    const validatedParentId = await validateParentUserAssignment(companyId, null, data.parentUserId);

    const passwordHash = await bcrypt.hash(data.password, 12);

    const newUser = await prisma.user.create({
      data: {
        companyId,
        email: data.email.toLowerCase().trim(),
        passwordHash,
        firstName: data.firstName.trim(),
        lastName: data.lastName.trim(),
        phone: data.phone || null,
        branchId: data.branchId || null,
        parentUserId: validatedParentId,
        userRoles: {
          create: (data.roleIds || []).map(roleId => ({
            roleId
          }))
        }
      },
      include: {
        branch: true,
        parentUser: {
          select: { id: true, firstName: true, lastName: true, email: true }
        },
        userRoles: { include: { role: true } }
      }
    });

    const { passwordHash: _ph, refreshToken: _rt, ...safeUser } = newUser;
    return safeUser;
  }

  static async updateUser(companyId: string, userId: string, data: {
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
    branchId?: string | null;
    parentUserId?: string | null;
    roleIds?: string[];
  }, actorRoles: string[] = []) {
    const user = await prisma.user.findFirst({
      where: { id: userId, companyId },
      include: { userRoles: { include: { role: true } } }
    });
    if (!user) throw createHttpError('User not found in this company.', 404);

    const targetIsSuperAdmin = user.userRoles.some((ur) => ur.role.code === 'SUPER_ADMIN');
    if (targetIsSuperAdmin && !actorRoles.includes('SUPER_ADMIN')) {
      throw createHttpError('Security Violation: Only Super Admin can modify a Super Administrator account.', 403);
    }

    if (Array.isArray(data.roleIds)) {
      await this.ensureRoleAssignmentAllowed(companyId, data.roleIds, actorRoles);
    }

    const validatedParentId =
      data.parentUserId !== undefined
        ? await validateParentUserAssignment(companyId, userId, data.parentUserId)
        : user.parentUserId;

    if (data.email && data.email.toLowerCase() !== user.email.toLowerCase()) {
      const emailExists = await prisma.user.findUnique({
        where: { email: data.email.toLowerCase() }
      });
      if (emailExists) throw createHttpError('Email address is already in use by another user.', 409, 'email');
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: {
        firstName: data.firstName ?? user.firstName,
        lastName: data.lastName ?? user.lastName,
        email: data.email ? data.email.toLowerCase().trim() : user.email,
        phone: data.phone !== undefined ? data.phone : user.phone,
        branchId: data.branchId !== undefined ? (data.branchId || null) : user.branchId,
        parentUserId: validatedParentId
      },
      include: {
        parentUser: {
          select: { id: true, firstName: true, lastName: true, email: true }
        }
      }
    });

    if (Array.isArray(data.roleIds)) {
      await prisma.userRole.deleteMany({ where: { userId } });
      if (data.roleIds.length > 0) {
        await prisma.userRole.createMany({
          data: data.roleIds.map(roleId => ({
            userId,
            roleId
          }))
        });
      }
    }

    const { passwordHash: _ph, refreshToken: _rt, ...safeUpdated } = updated;
    return safeUpdated;
  }

  static async assignUserRoles(
    companyId: string,
    userId: string,
    roleIds: string[],
    actorRoles: string[] = []
  ) {
    if (!Array.isArray(roleIds)) {
      const err: any = new Error('roleIds array is required.');
      err.statusCode = 400;
      throw err;
    }

    const user = await prisma.user.findFirst({
      where: { id: userId, companyId },
      include: { userRoles: { include: { role: true } } }
    });
    if (!user) throw createHttpError('User not found in this company.', 404);

    const targetIsSuperAdmin = user.userRoles.some((ur) => ur.role.code === 'SUPER_ADMIN');
    if (targetIsSuperAdmin && !actorRoles.includes('SUPER_ADMIN')) {
      throw createHttpError('Security Violation: Only Super Admin can modify roles of a Super Administrator.', 403);
    }

    await this.ensureRoleAssignmentAllowed(companyId, roleIds, actorRoles);

    await prisma.userRole.deleteMany({ where: { userId } });
    if (roleIds.length > 0) {
      await prisma.userRole.createMany({
        data: roleIds.map((roleId) => ({ userId, roleId }))
      });
    }

    const refreshed = await prisma.user.findUnique({
      where: { id: userId },
      include: { userRoles: { include: { role: true } } }
    });

    return {
      userId,
      roles: refreshed?.userRoles.map((ur) => ({ id: ur.role.id, name: ur.role.name, code: ur.role.code })) || []
    };
  }

  static async assignParentUser(companyId: string, userId: string, parentUserId: string | null) {
    const user = await prisma.user.findFirst({ where: { id: userId, companyId } });
    if (!user) throw createHttpError('User not found in this company.', 404);

    const validatedParentId = await validateParentUserAssignment(companyId, userId, parentUserId);

    const updated = await prisma.user.update({
      where: { id: userId },
      data: { parentUserId: validatedParentId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        parentUserId: true,
        parentUser: {
          select: { id: true, firstName: true, lastName: true, email: true }
        }
      }
    });

    return updated;
  }

  static async getSubUsers(actor: AuthenticatedUser, requestedParentId?: string) {
    const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');
    const targetParentId = isSuperAdmin && requestedParentId ? requestedParentId : actor.id;

    const subUserIds = await getDescendantUserIds(actor.companyId, targetParentId);
    if (subUserIds.length === 0) return [];

    const users = await prisma.user.findMany({
      where: {
        companyId: actor.companyId,
        id: { in: subUserIds }
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        phone: true,
        isActive: true,
        lastLoginAt: true,
        parentUserId: true,
        parentUser: {
          select: { id: true, firstName: true, lastName: true, email: true }
        },
        userRoles: {
          include: { role: { select: { id: true, name: true, code: true } } }
        }
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
    });

    return users.map((u) => ({
      ...u,
      fullName: `${u.firstName} ${u.lastName}`.trim(),
      roles: u.userRoles.map((ur) => ur.role)
    }));
  }

  static async getUserHierarchy(actor: AuthenticatedUser) {
    const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');
    return buildUserHierarchyTree(actor.companyId, isSuperAdmin ? undefined : actor.id);
  }

  static async toggleUserStatus(companyId: string, targetUserId: string, currentUserId: string, actorRoles: string[] = []) {
    if (targetUserId === currentUserId) {
      throw createHttpError('Security Violation: You cannot deactivate your own account.', 400);
    }

    const user = await prisma.user.findFirst({
      where: { id: targetUserId, companyId },
      include: { userRoles: { include: { role: true } } }
    });
    if (!user) throw createHttpError('User not found.', 404);

    const targetIsSuperAdmin = user.userRoles.some((ur) => ur.role.code === 'SUPER_ADMIN');
    if (targetIsSuperAdmin && !actorRoles.includes('SUPER_ADMIN')) {
      throw createHttpError('Security Violation: Only Super Admin can change status of a Super Administrator.', 403);
    }

    const newStatus = !user.isActive;
    const updated = await prisma.user.update({
      where: { id: targetUserId },
      data: {
        isActive: newStatus,
        refreshToken: newStatus ? user.refreshToken : null // Invalidate session on deactivation
      }
    });

    if (!newStatus) {
      await SessionService.closeAllUserSessions(targetUserId, 'FORCED');
    }

    return { id: updated.id, isActive: updated.isActive };
  }

  static async resetUserPassword(companyId: string, targetUserId: string, newPass: string, actorRoles: string[] = []) {
    this.validatePasswordStrength(newPass?.trim());

    const user = await prisma.user.findFirst({
      where: { id: targetUserId, companyId },
      include: { userRoles: { include: { role: true } } }
    });
    if (!user) throw createHttpError('User not found.', 404);

    const targetIsSuperAdmin = user.userRoles.some((ur) => ur.role.code === 'SUPER_ADMIN');
    if (targetIsSuperAdmin && !actorRoles.includes('SUPER_ADMIN')) {
      throw createHttpError('Security Violation: Only Super Admin can reset a Super Administrator password.', 403);
    }

    const passwordHash = await bcrypt.hash(newPass.trim(), 12);
    await prisma.user.update({
      where: { id: targetUserId },
      data: {
        passwordHash,
        refreshToken: null // Force re-login with new password
      }
    });

    await SessionService.closeAllUserSessions(targetUserId, 'FORCED');

    return true;
  }

  static async deleteUser(companyId: string, targetUserId: string, currentUserId: string, actorRoles: string[] = []) {
    if (targetUserId === currentUserId) {
      throw createHttpError('Security Violation: You cannot delete your own account.', 400);
    }

    const user = await prisma.user.findFirst({
      where: { id: targetUserId, companyId },
      include: { userRoles: { include: { role: true } } }
    });
    if (!user) throw createHttpError('User not found.', 404);

    const targetIsSuperAdmin = user.userRoles.some((ur) => ur.role.code === 'SUPER_ADMIN');
    if (targetIsSuperAdmin && !actorRoles.includes('SUPER_ADMIN')) {
      throw createHttpError('Security Violation: Only Super Admin can delete a Super Administrator.', 403);
    }

    await SessionService.closeAllUserSessions(targetUserId, 'FORCED');

    try {
      await prisma.userRole.deleteMany({ where: { userId: targetUserId } });
      await prisma.user.delete({ where: { id: targetUserId } });
      return { deleted: true, message: 'User permanently deleted.' };
    } catch (err: any) {
      // If referenced by foreign keys (leads, orders, audits), deactivate instead
      await prisma.user.update({
        where: { id: targetUserId },
        data: { isActive: false, refreshToken: null }
      });
      return {
        deleted: false,
        deactivated: true,
        message: 'User has historical activity (orders/leads). Account has been safely deactivated instead.'
      };
    }
  }

  // ==========================================
  // ROLES & PERMISSIONS
  // ==========================================

  static async getRoles(companyId: string) {
    const roles = await prisma.role.findMany({
      where: { companyId },
      include: {
        rolePermissions: {
          include: { permission: true }
        },
        userRoles: {
          select: { id: true }
        }
      },
      orderBy: { createdAt: 'asc' }
    });

    return roles.map(r => ({
      ...r,
      userCount: r.userRoles.length
    }));
  }

  static async getAllPermissions() {
    const perms = await this.ensureDefaultPermissions();

    // Group by module
    const grouped: Record<string, typeof perms> = {};
    for (const p of perms) {
      if (!grouped[p.module]) grouped[p.module] = [];
      grouped[p.module].push(p);
    }
    return { all: perms, grouped };
  }

  static async createRole(companyId: string, data: {
    name: string;
    code: string;
    description?: string;
    permissionIds?: string[];
  }) {
    if (!data.name?.trim() || !data.code?.trim()) {
      throw createHttpError('Role name and code are required.', 400);
    }

    const cleanCode = data.code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    const existing = await prisma.role.findFirst({
      where: { companyId, code: cleanCode }
    });
    if (existing) {
      throw createHttpError(`A role with code "${cleanCode}" already exists.`, 409, 'code');
    }

    const permissionIds = Array.isArray(data.permissionIds) ? Array.from(new Set(data.permissionIds)) : [];
    await this.validatePermissionIds(permissionIds);

    const role = await prisma.role.create({
      data: {
        companyId,
        name: data.name.trim(),
        code: cleanCode,
        description: data.description?.trim() || null,
        isSystem: false,
        rolePermissions: {
          create: permissionIds.map(pId => ({
            permissionId: pId
          }))
        }
      },
      include: {
        rolePermissions: { include: { permission: true } }
      }
    });

    return role;
  }

  static async updateRole(companyId: string, roleId: string, data: {
    name?: string;
    description?: string;
    permissionIds?: string[];
  }) {
    const role = await prisma.role.findFirst({ where: { id: roleId, companyId } });
    if (!role) throw createHttpError('Role not found.', 404);

    if (role.code === 'SUPER_ADMIN') {
      throw createHttpError('Protected: Super Administrator role always retains full system access and cannot be restricted.', 403);
    }

    if (!role.isSystem) {
      if (data.name !== undefined && !data.name.trim()) {
        throw createHttpError('Role name cannot be empty.', 400, 'name');
      }
      await prisma.role.update({
        where: { id: roleId },
        data: {
          name: data.name ? data.name.trim() : role.name,
          description: data.description !== undefined ? data.description : role.description
        }
      });
    }

    if (Array.isArray(data.permissionIds)) {
      const uniquePermIds = Array.from(new Set(data.permissionIds));
      await this.validatePermissionIds(uniquePermIds);

      await prisma.rolePermission.deleteMany({ where: { roleId } });
      if (uniquePermIds.length > 0) {
        await prisma.rolePermission.createMany({
          data: uniquePermIds.map((pId) => ({
            roleId,
            permissionId: pId
          }))
        });
      }
    }

    return prisma.role.findUnique({
      where: { id: roleId },
      include: {
        rolePermissions: { include: { permission: true } }
      }
    });
  }

  static async updateRolePermissions(companyId: string, roleId: string, data: {
    name?: string;
    description?: string;
    permissionIds: string[];
  }) {
    return this.updateRole(companyId, roleId, data);
  }

  static async deleteRole(companyId: string, roleId: string) {
    const role = await prisma.role.findFirst({
      where: { id: roleId, companyId },
      include: { userRoles: true }
    });
    if (!role) throw createHttpError('Role not found.', 404);
    if (role.isSystem) throw createHttpError('Protected: System default roles cannot be deleted.', 403);
    if (role.userRoles.length > 0) {
      throw createHttpError(`Cannot delete role: It is currently assigned to ${role.userRoles.length} user(s). Reassign them first.`, 400);
    }

    await prisma.rolePermission.deleteMany({ where: { roleId } });
    await prisma.role.delete({ where: { id: roleId } });
    return { success: true };
  }

  // ==========================================
  // COMPANY PROFILE & CONFIGURATIONS
  // ==========================================

  static async getCompanyProfile(companyId: string) {
    const company = await prisma.company.findUnique({
      where: { id: companyId },
      include: {
        branches: true
      }
    });
    return company;
  }

  static async updateCompanyProfile(companyId: string, data: {
    name?: string;
    taxNumber?: string;
    panNumber?: string;
    email?: string;
    phone?: string;
    website?: string;
    logoUrl?: string;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
    country?: string;
    currency?: string;
  }) {
    const updated = await prisma.company.update({
      where: { id: companyId },
      data: {
        name: data.name,
        taxNumber: data.taxNumber,
        panNumber: data.panNumber,
        email: data.email,
        phone: data.phone,
        website: data.website !== undefined ? this.normalizeWebsite(data.website) : undefined,
        logoUrl: data.logoUrl !== undefined ? this.validateLogoUrl(data.logoUrl) : undefined,
        address: data.address,
        city: data.city,
        state: data.state,
        pincode: data.pincode,
        country: data.country || 'India',
        currency: data.currency || 'INR'
      }
    });
    return updated;
  }

  static async getBranches(companyId: string) {
    return prisma.branch.findMany({
      where: { companyId },
      orderBy: { createdAt: 'asc' }
    });
  }

  static async createBranch(companyId: string, data: {
    name: string;
    code: string;
    address: string;
    state: string;
    phone?: string;
    isMainBranch?: boolean;
  }) {
    return prisma.branch.create({
      data: {
        companyId,
        name: data.name.trim(),
        code: data.code.trim().toUpperCase(),
        address: data.address.trim(),
        state: data.state.trim(),
        phone: data.phone || null,
        isMainBranch: Boolean(data.isMainBranch)
      }
    });
  }
}

