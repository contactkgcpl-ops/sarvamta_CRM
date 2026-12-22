import { prisma } from '../../config/db';
import { AuthenticatedUser } from '../../middleware/auth.middleware';
import { generateDocumentNumber } from '../../services/documentSequence.service';
import { getDescendantUserIds, getVisibleUserIds } from '../../services/hierarchy.service';

export const TASK_STATUSES = ['TODO', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'] as const;
export const TASK_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
const OVERDUE_EXCLUDED_STATUSES = ['COMPLETED', 'CANCELLED'];

const taskUserSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  parentUserId: true
};

const timelineUserSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true
};

function buildError(message: string, statusCode: number, field?: string) {
  const err: any = new Error(message);
  err.statusCode = statusCode;
  err.errors = [field ? { field, message } : { message }];
  return err;
}

function normalizeTaskDateToUtcMidnight(value?: string | Date | null): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const day = value.toISOString().slice(0, 10);
    return new Date(`${day}T00:00:00.000Z`);
  }
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      return new Date(`${trimmed.slice(0, 10)}T00:00:00.000Z`);
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw buildError('Invalid taskDate format. Use YYYY-MM-DD.', 400, 'taskDate');
    }
    return new Date(`${parsed.toISOString().slice(0, 10)}T00:00:00.000Z`);
  }
  const today = new Date().toISOString().slice(0, 10);
  return new Date(`${today}T00:00:00.000Z`);
}

function normalizeOptionalDueDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || (typeof value === 'string' && value.trim() === '')) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw buildError('Invalid dueDate format. Use ISO-8601 date.', 400, 'dueDate');
  }
  return parsed;
}

function normalizeOptionalText(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function parseDateFilter(query: { date?: string; fromDate?: string; toDate?: string }) {
  if (query.date) {
    const day = query.date.trim().slice(0, 10);
    const start = new Date(`${day}T00:00:00.000Z`);
    const end = new Date(`${day}T23:59:59.999Z`);
    if (!Number.isNaN(start.getTime())) {
      return { gte: start, lte: end };
    }
  }

  const range: { gte?: Date; lte?: Date } = {};
  if (query.fromDate) {
    const d = new Date(`${query.fromDate.trim().slice(0, 10)}T00:00:00.000Z`);
    if (!Number.isNaN(d.getTime())) range.gte = d;
  }
  if (query.toDate) {
    const d = new Date(`${query.toDate.trim().slice(0, 10)}T23:59:59.999Z`);
    if (!Number.isNaN(d.getTime())) range.lte = d;
  }

  return Object.keys(range).length > 0 ? range : undefined;
}

function formatTaskPermissions(
  task: { createdById: string; assignedToId: string | null },
  actor: AuthenticatedUser,
  subUserIds: string[]
) {
  const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');
  const isCreator = task.createdById === actor.id;
  const isAssignee = task.assignedToId === actor.id;
  const isManaged = Boolean(
    (task.assignedToId && subUserIds.includes(task.assignedToId)) ||
      subUserIds.includes(task.createdById)
  );

  const canEdit = isSuperAdmin || isCreator || isAssignee || isManaged;
  return {
    canEdit,
    canChangeStatus: canEdit,
    canDelete: isSuperAdmin || isCreator || isManaged
  };
}

function formatTaskRecord(task: any, actor: AuthenticatedUser, subUserIds: string[]) {
  const flags = formatTaskPermissions(task, actor, subUserIds);
  const formatted: any = {
    ...task,
    taskDate: task.taskDate instanceof Date ? task.taskDate.toISOString() : task.taskDate,
    dueDate: task.dueDate instanceof Date ? task.dueDate.toISOString() : task.dueDate,
    completedAt: task.completedAt instanceof Date ? task.completedAt.toISOString() : task.completedAt,
    ...flags
  };

  if (Array.isArray(task.comments)) {
    formatted.activities = task.comments;
  }

  return formatted;
}

export class TaskService {
  /**
   * Returns active users the logged-in actor is permitted to assign tasks to or filter by.
   */
  static async getAssignees(actor: AuthenticatedUser) {
    const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');
    let where: any = {
      companyId: actor.companyId,
      isActive: true
    };

    if (!isSuperAdmin) {
      const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);
      where.id = { in: [actor.id, ...subUserIds] };
    }

    return prisma.user.findMany({
      where,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        isActive: true
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
    });
  }

  private static async buildVisibilityWhere(
    actor: AuthenticatedUser,
    options: { scope?: string; userId?: string; subUserId?: string }
  ) {
    const visibleUserIds = await getVisibleUserIds(actor);
    const requestedUser = options.subUserId || options.userId;

    if (requestedUser) {
      if (visibleUserIds !== null && !visibleUserIds.includes(requestedUser)) {
        throw buildError('Forbidden: You can only view tasks for yourself or your sub-users.', 403, 'userId');
      }
      return {
        empty: false,
        scopeWhere: {
          OR: [{ assignedToId: requestedUser }, { createdById: requestedUser }]
        }
      };
    }

    if (options.scope === 'my') {
      return {
        empty: false,
        scopeWhere: {
          OR: [{ assignedToId: actor.id }, { createdById: actor.id }]
        }
      };
    }

    if (options.scope === 'team') {
      const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);
      if (subUserIds.length === 0 && !actor.roles.includes('SUPER_ADMIN')) {
        return { empty: true, scopeWhere: {} };
      }
      if (subUserIds.length > 0) {
        return {
          empty: false,
          scopeWhere: {
            OR: [{ assignedToId: { in: subUserIds } }, { createdById: { in: subUserIds } }]
          }
        };
      }
      return {
        empty: false,
        scopeWhere: {
          OR: [{ assignedToId: { not: actor.id } }, { assignedToId: null }]
        }
      };
    }

    if (visibleUserIds === null) {
      return { empty: false, scopeWhere: {} };
    }

    return {
      empty: false,
      scopeWhere: {
        OR: [{ assignedToId: { in: visibleUserIds } }, { createdById: { in: visibleUserIds } }]
      }
    };
  }

  private static async assertTaskAccess(actor: AuthenticatedUser, taskId: string) {
    const task = await prisma.task.findFirst({
      where: { id: taskId, companyId: actor.companyId },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect },
        comments: {
          include: { user: { select: timelineUserSelect } },
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    if (!task) {
      throw buildError('Task not found.', 404);
    }

    const visibleUserIds = await getVisibleUserIds(actor);
    const creatorAllowed = visibleUserIds === null || visibleUserIds.includes(task.createdById);
    const assigneeAllowed =
      visibleUserIds === null || Boolean(task.assignedToId && visibleUserIds.includes(task.assignedToId));

    if (!creatorAllowed && !assigneeAllowed) {
      throw buildError('Forbidden: You do not have permission to access this task.', 403);
    }

    return task;
  }

  /**
   * Lists tasks scoped to the logged-in user and all reporting sub-users.
   */
  static async getTasks(
    actor: AuthenticatedUser,
    query: {
      scope?: string;
      userId?: string;
      subUserId?: string;
      status?: string;
      priority?: string;
      overdue?: string | boolean;
      date?: string;
      fromDate?: string;
      toDate?: string;
      search?: string;
      page?: string;
      limit?: string;
    }
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));
    const skip = (page - 1) * limit;

    const { empty, scopeWhere } = await this.buildVisibilityWhere(actor, query);
    if (empty) {
      return {
        items: [],
        pagination: { page, limit, total: 0, totalPages: 0 }
      };
    }

    const andClauses: any[] = [{ companyId: actor.companyId }];
    if (Object.keys(scopeWhere).length > 0) andClauses.push(scopeWhere);
    if (query.status) andClauses.push({ status: query.status.toUpperCase() });
    if (query.priority) andClauses.push({ priority: query.priority.toUpperCase() });

    const isOverdueFilter = query.overdue === 'true' || query.overdue === true;
    if (isOverdueFilter) {
      andClauses.push({
        dueDate: { lt: new Date() },
        status: { notIn: OVERDUE_EXCLUDED_STATUSES }
      });
    }

    const dateRange = parseDateFilter(query);
    if (dateRange) {
      andClauses.push({ taskDate: dateRange });
    }

    if (query.search?.trim()) {
      const q = query.search.trim();
      andClauses.push({
        OR: [
          { taskNumber: { contains: q } },
          { title: { contains: q } },
          { description: { contains: q } }
        ]
      });
    }

    const where = { AND: andClauses };

    const [total, rawItems, subUserIds] = await Promise.all([
      prisma.task.count({ where }),
      prisma.task.findMany({
        where,
        include: {
          createdBy: { select: taskUserSelect },
          assignedTo: { select: taskUserSelect },
          _count: { select: { comments: true } }
        },
        orderBy: [{ taskDate: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit
      }),
      getDescendantUserIds(actor.companyId, actor.id)
    ]);

    return {
      items: rawItems.map((item) => formatTaskRecord(item, actor, subUserIds)),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  /**
   * Returns summary metrics aligned 1:1 with getTasks visibility and overdue rules.
   */
  static async getTaskSummary(actor: AuthenticatedUser) {
    const visibleUserIds = await getVisibleUserIds(actor);
    const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);
    const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');

    const where: any = { companyId: actor.companyId };
    if (visibleUserIds !== null) {
      where.OR = [
        { assignedToId: { in: visibleUserIds } },
        { createdById: { in: visibleUserIds } }
      ];
    }

    const tasks = await prisma.task.findMany({
      where,
      select: {
        id: true,
        status: true,
        priority: true,
        dueDate: true,
        assignedToId: true,
        createdById: true
      }
    });

    const now = new Date();
    const byStatus: Record<string, number> = {
      TODO: 0,
      IN_PROGRESS: 0,
      ON_HOLD: 0,
      COMPLETED: 0,
      CANCELLED: 0
    };
    let myTasks = 0;
    let subUserTasks = 0;
    let overdue = 0;

    for (const t of tasks) {
      byStatus[t.status] = (byStatus[t.status] || 0) + 1;
      if (t.assignedToId === actor.id || t.createdById === actor.id) myTasks += 1;

      const isTeamTask =
        subUserIds.length > 0
          ? Boolean(
              (t.assignedToId && subUserIds.includes(t.assignedToId)) ||
                subUserIds.includes(t.createdById)
            )
          : isSuperAdmin && (t.assignedToId !== actor.id || t.assignedToId === null);

      if (isTeamTask) {
        subUserTasks += 1;
      }

      if (t.dueDate && t.dueDate < now && !OVERDUE_EXCLUDED_STATUSES.includes(t.status)) {
        overdue += 1;
      }
    }

    return {
      totalVisible: tasks.length,
      myTasks,
      subUserTasks,
      subUsersCount: subUserIds.length,
      overdue,
      byStatus
    };
  }

  /**
   * Creates a new task for the logged-in user or an allowed assignee.
   */
  static async createTask(
    actor: AuthenticatedUser,
    data: {
      title: string;
      description?: string | null;
      priority?: string;
      status?: string;
      taskDate?: string;
      dueDate?: string | null;
      assignedToId?: string | null;
      remarks?: string | null;
    }
  ) {
    const title = data.title?.trim();
    if (!title) {
      throw buildError('Task title is required.', 400, 'title');
    }

    const status = (data.status || 'TODO').toUpperCase();
    if (!TASK_STATUSES.includes(status as any)) {
      throw buildError(`Invalid status. Allowed values: ${TASK_STATUSES.join(', ')}`, 400, 'status');
    }

    const priority = (data.priority || 'MEDIUM').toUpperCase();
    if (!TASK_PRIORITIES.includes(priority as any)) {
      throw buildError(`Invalid priority. Allowed values: ${TASK_PRIORITIES.join(', ')}`, 400, 'priority');
    }

    const visibleUserIds = await getVisibleUserIds(actor);
    const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);

    let targetUserId: string | null = actor.id;
    if (data.assignedToId === null || data.assignedToId === '') {
      if (!actor.roles.includes('SUPER_ADMIN') && subUserIds.length === 0) {
        targetUserId = actor.id;
      } else {
        targetUserId = null;
      }
    } else if (data.assignedToId?.trim()) {
      targetUserId = data.assignedToId.trim();
    }

    if (targetUserId !== null) {
      if (visibleUserIds !== null && !visibleUserIds.includes(targetUserId)) {
        throw buildError('Forbidden: You can only assign tasks to yourself or your sub-users.', 403, 'assignedToId');
      }
      const assignee = await prisma.user.findFirst({
        where: { id: targetUserId, companyId: actor.companyId, isActive: true },
        select: { id: true }
      });
      if (!assignee) {
        throw buildError('Assigned user not found or inactive in this company.', 404, 'assignedToId');
      }
    }

    const taskNumber = await generateDocumentNumber(actor.companyId, 'TASK', 'TSK');
    const taskDate = normalizeTaskDateToUtcMidnight(data.taskDate);
    const dueDate = normalizeOptionalDueDate(data.dueDate) ?? null;

    const created = await prisma.task.create({
      data: {
        companyId: actor.companyId,
        taskNumber,
        title,
        description: normalizeOptionalText(data.description) ?? null,
        status,
        priority,
        taskDate,
        dueDate,
        completedAt: status === 'COMPLETED' ? new Date() : null,
        createdById: actor.id,
        assignedToId: targetUserId,
        remarks: normalizeOptionalText(data.remarks) ?? null,
        comments: {
          create: {
            userId: actor.id,
            action: 'CREATED',
            newStatus: status,
            comment: `Task created${targetUserId && targetUserId !== actor.id ? ' and assigned' : ''}.`
          }
        }
      },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect },
        comments: {
          include: { user: { select: timelineUserSelect } },
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    return formatTaskRecord(created, actor, subUserIds);
  }

  static async getTaskById(actor: AuthenticatedUser, taskId: string) {
    const [task, subUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      getDescendantUserIds(actor.companyId, actor.id)
    ]);
    return formatTaskRecord(task, actor, subUserIds);
  }

  /**
   * Updates task details, clearable fields, assignment, and logs timeline activity.
   */
  static async updateTask(
    actor: AuthenticatedUser,
    taskId: string,
    data: {
      title?: string;
      description?: string | null;
      priority?: string;
      status?: string;
      taskDate?: string;
      dueDate?: string | null;
      assignedToId?: string | null;
      remarks?: string | null;
    }
  ) {
    const [existing, subUserIds, visibleUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      getDescendantUserIds(actor.companyId, actor.id),
      getVisibleUserIds(actor)
    ]);

    let nextAssigneeId: string | null = existing.assignedToId;
    if (data.assignedToId !== undefined) {
      if (data.assignedToId === null || (typeof data.assignedToId === 'string' && data.assignedToId.trim() === '')) {
        const canUnassign =
          actor.roles.includes('SUPER_ADMIN') ||
          existing.createdById === actor.id ||
          subUserIds.length > 0;
        if (!canUnassign) {
          throw buildError('Forbidden: You do not have permission to unassign this task.', 403, 'assignedToId');
        }
        nextAssigneeId = null;
      } else {
        const candidateId = data.assignedToId.trim();
        if (visibleUserIds !== null && !visibleUserIds.includes(candidateId)) {
          throw buildError('Forbidden: You can only reassign tasks to yourself or your sub-users.', 403, 'assignedToId');
        }
        const assignee = await prisma.user.findFirst({
          where: { id: candidateId, companyId: actor.companyId, isActive: true },
          select: { id: true }
        });
        if (!assignee) {
          throw buildError('Assigned user not found or inactive in this company.', 404, 'assignedToId');
        }
        nextAssigneeId = candidateId;
      }
    }

    const nextStatus = data.status ? data.status.toUpperCase() : existing.status;
    if (!TASK_STATUSES.includes(nextStatus as any)) {
      throw buildError(`Invalid status. Allowed values: ${TASK_STATUSES.join(', ')}`, 400, 'status');
    }

    const nextPriority = data.priority ? data.priority.toUpperCase() : existing.priority;
    if (!TASK_PRIORITIES.includes(nextPriority as any)) {
      throw buildError(`Invalid priority. Allowed values: ${TASK_PRIORITIES.join(', ')}`, 400, 'priority');
    }

    const nextTitle = data.title !== undefined ? data.title.trim() : existing.title;
    if (!nextTitle) {
      throw buildError('Task title cannot be empty.', 400, 'title');
    }

    const nextDescription = normalizeOptionalText(data.description);
    const nextRemarks = normalizeOptionalText(data.remarks);
    const nextDueDate = normalizeOptionalDueDate(data.dueDate);
    const nextTaskDate = data.taskDate !== undefined ? normalizeTaskDateToUtcMidnight(data.taskDate) : existing.taskDate;

    const statusChanged = nextStatus !== existing.status;
    const assigneeChanged = nextAssigneeId !== existing.assignedToId;

    const updated = await prisma.task.update({
      where: { id: taskId },
      data: {
        title: nextTitle,
        description: nextDescription !== undefined ? nextDescription : existing.description,
        priority: nextPriority,
        status: nextStatus,
        taskDate: nextTaskDate,
        dueDate: nextDueDate !== undefined ? nextDueDate : existing.dueDate,
        completedAt:
          nextStatus === 'COMPLETED' && existing.status !== 'COMPLETED'
            ? new Date()
            : nextStatus !== 'COMPLETED'
            ? null
            : existing.completedAt,
        assignedToId: nextAssigneeId,
        remarks: nextRemarks !== undefined ? nextRemarks : existing.remarks
      },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect }
      }
    });

    const action = statusChanged ? 'STATUS_CHANGED' : assigneeChanged ? 'REASSIGNED' : 'UPDATED';
    const activityMessage = statusChanged
      ? `Status changed from ${existing.status} to ${nextStatus}.`
      : assigneeChanged
      ? nextAssigneeId === null
        ? 'Task unassigned.'
        : 'Task reassigned.'
      : 'Task details updated.';

    await prisma.taskComment.create({
      data: {
        taskId,
        userId: actor.id,
        action,
        oldStatus: statusChanged ? existing.status : null,
        newStatus: statusChanged ? nextStatus : null,
        comment: activityMessage
      }
    });

    return formatTaskRecord(updated, actor, subUserIds);
  }

  static async updateTaskStatus(
    actor: AuthenticatedUser,
    taskId: string,
    statusInput: string,
    comment?: string
  ) {
    const [existing, subUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      getDescendantUserIds(actor.companyId, actor.id)
    ]);

    const nextStatus = statusInput?.toUpperCase();
    if (!nextStatus || !TASK_STATUSES.includes(nextStatus as any)) {
      throw buildError(`Invalid status. Allowed values: ${TASK_STATUSES.join(', ')}`, 400, 'status');
    }

    const updated = await prisma.task.update({
      where: { id: taskId },
      data: {
        status: nextStatus,
        completedAt: nextStatus === 'COMPLETED' ? (existing.completedAt ?? new Date()) : null
      },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect }
      }
    });

    await prisma.taskComment.create({
      data: {
        taskId,
        userId: actor.id,
        action: 'STATUS_CHANGED',
        oldStatus: existing.status,
        newStatus: nextStatus,
        comment: comment?.trim() || `Status changed from ${existing.status} to ${nextStatus}`
      }
    });

    return formatTaskRecord(updated, actor, subUserIds);
  }

  static async addComment(actor: AuthenticatedUser, taskId: string, commentText: string) {
    await this.assertTaskAccess(actor, taskId);
    const clean = commentText?.trim();
    if (!clean) {
      throw buildError('Comment text is required.', 400, 'comment');
    }

    return prisma.taskComment.create({
      data: {
        taskId,
        userId: actor.id,
        action: 'COMMENT',
        comment: clean
      },
      include: {
        user: { select: timelineUserSelect }
      }
    });
  }

  static async deleteTask(actor: AuthenticatedUser, taskId: string) {
    const [existing, subUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      getDescendantUserIds(actor.companyId, actor.id)
    ]);

    const permissions = formatTaskPermissions(existing, actor, subUserIds);
    if (!permissions.canDelete) {
      throw buildError('Forbidden: Only the task creator, a parent user, or Super Admin can delete this task.', 403);
    }

    await prisma.task.delete({ where: { id: taskId } });
    return { deleted: true, id: taskId };
  }
}
