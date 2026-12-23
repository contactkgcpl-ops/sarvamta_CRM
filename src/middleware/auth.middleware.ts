import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { prisma } from '../config/db';

export interface AuthenticatedUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  companyId: string;
  branchId?: string | null;
  sessionId?: string | null;
  roles: string[];
  permissions: string[]; // e.g. ["CRM:CREATE", "SALES:VIEW", "*"]
}

export interface AuthRequest extends Request {
  user?: AuthenticatedUser;
}

export async function authenticateToken(
  req: AuthRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.substring(7)
      : (req.cookies?.accessToken as string | undefined);

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Authentication token required'
      });
    }

    const decoded = jwt.verify(token, env.JWT_SECRET) as { userId: string; sessionId?: string };

    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      include: {
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: {
                    permission: true
                  }
                }
              }
            }
          }
        }
      }
    });

    if (!user || !user.isActive) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or deactivated user account'
      });
    }

    if (decoded.sessionId) {
      const activeSession = await prisma.userSessionLog.findUnique({
        where: { id: decoded.sessionId },
        select: { isActive: true }
      });
      if (!activeSession || !activeSession.isActive) {
        return res.status(401).json({
          success: false,
          message: 'Session has ended or been revoked. Please sign in again.'
        });
      }
    }

    const roles: string[] = [];
    const permissionsSet = new Set<string>();

    for (const ur of user.userRoles) {
      roles.push(ur.role.code);
      if (ur.role.code === 'SUPER_ADMIN') {
        permissionsSet.add('*');
      }
      for (const rp of ur.role.rolePermissions) {
        permissionsSet.add(`${rp.permission.module}:${rp.permission.action}`);
      }
    }

    req.user = {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      companyId: user.companyId,
      branchId: user.branchId,
      sessionId: decoded.sessionId || null,
      roles,
      permissions: Array.from(permissionsSet)
    };

    next();
  } catch (err: any) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        message: 'Authentication token has expired'
      });
    }
    return res.status(403).json({
      success: false,
      message: 'Invalid authentication token'
    });
  }
}

