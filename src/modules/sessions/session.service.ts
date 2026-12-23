import { prisma } from '../../config/db';
import { AuthenticatedUser } from '../../middleware/auth.middleware';
import { getVisibleUserIds } from '../../services/hierarchy.service';

export function formatWorkDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return 'Active';
  if (minutes < 60) return `${minutes}m`;
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hrs}h ${mins}m`;
}

function resolveDateRangeFilter(query: {
  date?: string;
  month?: string;
  fromDate?: string;
  toDate?: string;
}): { gte?: string; lte?: string } | undefined {
  if (query.date && /^\d{4}-\d{2}-\d{2}$/.test(query.date)) {
    return { gte: query.date, lte: query.date };
  }

  if (query.month && /^\d{4}-\d{2}$/.test(query.month)) {
    const [yrStr, moStr] = query.month.split('-');
    const year = Number(yrStr);
    const month = Number(moStr);
    const lastDay = new Date(year, month, 0).getDate();
    return {
      gte: `${query.month}-01`,
      lte: `${query.month}-${String(lastDay).padStart(2, '0')}`
    };
  }

  const range: { gte?: string; lte?: string } = {};
  if (query.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(query.fromDate)) {
    range.gte = query.fromDate;
  }
  if (query.toDate && /^\d{4}-\d{2}-\d{2}$/.test(query.toDate)) {
    range.lte = query.toDate;
  }
  return Object.keys(range).length > 0 ? range : undefined;
}

export class SessionService {
  /**
   * Closes all currently active sessions for a user.
   */
  static async closeAllUserSessions(
    userId: string,
    logoutType: 'MANUAL' | 'AUTO_NEXT_LOGIN' | 'FORCED' = 'FORCED'
  ) {
    const now = new Date();
    const openSessions = await prisma.userSessionLog.findMany({
      where: { userId, isActive: true }
    });

    for (const open of openSessions) {
      const durationMinutes = Math.max(0, Math.round((now.getTime() - open.loginAt.getTime()) / 60000));
      await prisma.userSessionLog.update({
        where: { id: open.id },
        data: {
          logoutAt: now,
          durationMinutes,
          logoutType,
          isActive: false
        }
      });
    }

    return openSessions.length;
  }

  /**
   * Records a login session and closes any stale open session for the user.
   */
  static async startSession(params: {
    companyId: string;
    userId: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }) {
    const now = new Date();
    const workDate = formatWorkDate(now);

    await this.closeAllUserSessions(params.userId, 'AUTO_NEXT_LOGIN');

    return prisma.userSessionLog.create({
      data: {
        companyId: params.companyId,
        userId: params.userId,
        loginAt: now,
        workDate,
        ipAddress: params.ipAddress || null,
        userAgent: params.userAgent || null,
        isActive: true
      }
    });
  }

  /**
   * Closes an active login session and stores logout time & duration.
   */
  static async endSession(
    userId: string,
    sessionId?: string | null,
    logoutType: 'MANUAL' | 'FORCED' = 'MANUAL'
  ) {
    const now = new Date();
    const targetSession = sessionId
      ? await prisma.userSessionLog.findFirst({ where: { id: sessionId, userId, isActive: true } })
      : await prisma.userSessionLog.findFirst({
          where: { userId, isActive: true },
          orderBy: { loginAt: 'desc' }
        });

    if (!targetSession) {
      return null;
    }

    const durationMinutes = Math.max(0, Math.round((now.getTime() - targetSession.loginAt.getTime()) / 60000));

    return prisma.userSessionLog.update({
      where: { id: targetSession.id },
      data: {
        logoutAt: now,
        durationMinutes,
        logoutType,
        isActive: false
      }
    });
  }

  /**
   * Resolves scoped userIds for session visibility and checks requested userId access.
   */
  private static async resolveScopedUserFilter(actor: AuthenticatedUser, requestedUserId?: string) {
    const visibleUserIds = await getVisibleUserIds(actor);

    if (requestedUserId) {
      if (visibleUserIds !== null && !visibleUserIds.includes(requestedUserId)) {
        const err: any = new Error('Forbidden: You do not have permission to view sessions for this user.');
        err.statusCode = 403;
        throw err;
      }
      return { in: [requestedUserId] };
    }

    if (visibleUserIds !== null) {
      return { in: visibleUserIds };
    }

    return undefined;
  }

  /**
   * Lists login/logout session records with calendar/date and user hierarchy filters.
   */
  static async getSessions(
    actor: AuthenticatedUser,
    query: {
      userId?: string;
      date?: string;
      month?: string;
      fromDate?: string;
      toDate?: string;
      isActive?: string;
      page?: string;
      limit?: string;
    }
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const skip = (page - 1) * limit;

    const userFilter = await this.resolveScopedUserFilter(actor, query.userId);
    const dateFilter = resolveDateRangeFilter(query);

    const where: any = {
      companyId: actor.companyId
    };
    if (userFilter) where.userId = userFilter;
    if (dateFilter) where.workDate = dateFilter;
    if (query.isActive === 'true') where.isActive = true;
    if (query.isActive === 'false') where.isActive = false;

    const [total, items] = await Promise.all([
      prisma.userSessionLog.count({ where }),
      prisma.userSessionLog.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              parentUserId: true,
              userRoles: { include: { role: { select: { id: true, name: true, code: true } } } }
            }
          }
        },
        orderBy: { loginAt: 'desc' },
        skip,
        take: limit
      })
    ]);

    const now = new Date();
    const formatted = items.map((s) => {
      const effectiveMinutes = s.isActive
        ? Math.max(0, Math.round((now.getTime() - s.loginAt.getTime()) / 60000))
        : s.durationMinutes ?? 0;

      return {
        id: s.id,
        workDate: s.workDate,
        loginAt: s.loginAt,
        logoutAt: s.logoutAt,
        durationMinutes: effectiveMinutes,
        formattedDuration: formatDuration(effectiveMinutes),
        logoutType: s.logoutType,
        isActive: s.isActive,
        ipAddress: s.ipAddress,
        userAgent: s.userAgent,
        user: {
          id: s.user.id,
          firstName: s.user.firstName,
          lastName: s.user.lastName,
          fullName: `${s.user.firstName} ${s.user.lastName}`.trim(),
          email: s.user.email,
          parentUserId: s.user.parentUserId,
          roles: s.user.userRoles.map((ur) => ur.role.name)
        }
      };
    });

    return {
      items: formatted,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  /**
   * Returns a calendar-ready date-wise summary of login/logout times for a month or date range.
   */
  static async getCalendarReport(
    actor: AuthenticatedUser,
    query: {
      month?: string;
      fromDate?: string;
      toDate?: string;
      userId?: string;
    }
  ) {
    const defaultMonth = formatWorkDate(new Date()).slice(0, 7);
    const effectiveQuery =
      query.month || query.fromDate || query.toDate ? query : { ...query, month: defaultMonth };

    const dateFilter = resolveDateRangeFilter(effectiveQuery);
    const userFilter = await this.resolveScopedUserFilter(actor, query.userId);

    const where: any = { companyId: actor.companyId };
    if (userFilter) where.userId = userFilter;
    if (dateFilter) where.workDate = dateFilter;

    const logs = await prisma.userSessionLog.findMany({
      where,
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            parentUserId: true
          }
        }
      },
      orderBy: [{ workDate: 'desc' }, { loginAt: 'asc' }]
    });

    const now = new Date();
    const daysMap = new Map<
      string,
      Map<
        string,
        {
          userId: string;
          fullName: string;
          email: string;
          firstLoginAt: Date;
          lastLogoutAt: Date | null;
          totalMinutes: number;
          hasActiveSession: boolean;
          sessionsCount: number;
          sessions: Array<{
            id: string;
            loginAt: Date;
            logoutAt: Date | null;
            durationMinutes: number;
            formattedDuration: string;
            isActive: boolean;
            logoutType: string | null;
          }>;
        }
      >
    >();

    for (const log of logs) {
      if (!daysMap.has(log.workDate)) {
        daysMap.set(log.workDate, new Map());
      }
      const usersForDay = daysMap.get(log.workDate)!;
      const mins = log.isActive
        ? Math.max(0, Math.round((now.getTime() - log.loginAt.getTime()) / 60000))
        : log.durationMinutes ?? 0;

      if (!usersForDay.has(log.userId)) {
        usersForDay.set(log.userId, {
          userId: log.userId,
          fullName: `${log.user.firstName} ${log.user.lastName}`.trim(),
          email: log.user.email,
          firstLoginAt: log.loginAt,
          lastLogoutAt: log.logoutAt,
          totalMinutes: 0,
          hasActiveSession: false,
          sessionsCount: 0,
          sessions: []
        });
      }

      const agg = usersForDay.get(log.userId)!;
      if (log.loginAt < agg.firstLoginAt) agg.firstLoginAt = log.loginAt;
      if (log.logoutAt && (!agg.lastLogoutAt || log.logoutAt > agg.lastLogoutAt)) {
        agg.lastLogoutAt = log.logoutAt;
      }
      if (log.isActive) agg.hasActiveSession = true;
      agg.totalMinutes += mins;
      agg.sessionsCount += 1;
      agg.sessions.push({
        id: log.id,
        loginAt: log.loginAt,
        logoutAt: log.logoutAt,
        durationMinutes: mins,
        formattedDuration: formatDuration(mins),
        isActive: log.isActive,
        logoutType: log.logoutType
      });
    }

    const calendar = Array.from(daysMap.entries()).map(([workDate, userMap]) => ({
      date: workDate,
      totalUsersLoggedIn: userMap.size,
      users: Array.from(userMap.values()).map((u) => ({
        ...u,
        formattedDuration: formatDuration(u.totalMinutes)
      }))
    }));

    return {
      filter: {
        month: effectiveQuery.month || null,
        fromDate: dateFilter?.gte || null,
        toDate: dateFilter?.lte || null,
        userId: query.userId || null
      },
      totalDaysWithActivity: calendar.length,
      calendar
    };
  }

  /**
   * Lists currently active (logged-in) sessions visible to the caller.
   */
  static async getLiveSessions(actor: AuthenticatedUser) {
    const visibleUserIds = await getVisibleUserIds(actor);
    const where: any = {
      companyId: actor.companyId,
      isActive: true
    };
    if (visibleUserIds !== null) {
      where.userId = { in: visibleUserIds };
    }

    const sessions = await prisma.userSessionLog.findMany({
      where,
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            parentUserId: true
          }
        }
      },
      orderBy: { loginAt: 'desc' }
    });

    const now = new Date();
    return sessions.map((s) => {
      const elapsedMinutes = Math.max(0, Math.round((now.getTime() - s.loginAt.getTime()) / 60000));
      return {
        id: s.id,
        workDate: s.workDate,
        loginAt: s.loginAt,
        elapsedMinutes,
        formattedElapsed: formatDuration(elapsedMinutes),
        ipAddress: s.ipAddress,
        user: {
          id: s.user.id,
          fullName: `${s.user.firstName} ${s.user.lastName}`.trim(),
          email: s.user.email
        }
      };
    });
  }

  /**
   * Force-closes an active session if the actor manages that user or is SUPER_ADMIN.
   */
  static async forceLogoutSession(actor: AuthenticatedUser, sessionId: string) {
    const session = await prisma.userSessionLog.findFirst({
      where: { id: sessionId, companyId: actor.companyId }
    });
    if (!session) {
      const err: any = new Error('Session not found.');
      err.statusCode = 404;
      throw err;
    }

    const visibleUserIds = await getVisibleUserIds(actor);
    if (visibleUserIds !== null && !visibleUserIds.includes(session.userId)) {
      const err: any = new Error('Forbidden: You cannot force-logout this user.');
      err.statusCode = 403;
      throw err;
    }

    if (!session.isActive) {
      return session;
    }

    return this.endSession(session.userId, session.id, 'FORCED');
  }
}
