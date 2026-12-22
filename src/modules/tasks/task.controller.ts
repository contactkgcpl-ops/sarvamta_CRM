import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware';
import { TaskService } from './task.service';
import { logActivity } from '../../services/audit.service';

export class TaskController {
  static async getAssignees(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const assignees = await TaskService.getAssignees(req.user!);
      return res.json({ success: true, data: assignees });
    } catch (err) {
      next(err);
    }
  }

  static async getTasks(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await TaskService.getTasks(req.user!, req.query as any);
      return res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getMyTasks(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await TaskService.getTasks(req.user!, { ...(req.query as any), scope: 'my' });
      return res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getTeamTasks(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await TaskService.getTasks(req.user!, { ...(req.query as any), scope: 'team' });
      return res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getSummary(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const summary = await TaskService.getTaskSummary(req.user!);
      return res.json({ success: true, data: summary });
    } catch (err) {
      next(err);
    }
  }

  static async createTask(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const task = await TaskService.createTask(req.user!, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'TASKS',
        action: 'CREATE_TASK',
        entityId: task.id,
        entityType: 'Task',
        details: { taskNumber: task.taskNumber, title: task.title, assignedToId: task.assignedToId }
      });
      return res.status(201).json({
        success: true,
        message: 'Task created successfully',
        data: task
      });
    } catch (err) {
      next(err);
    }
  }

  static async getTaskById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const task = await TaskService.getTaskById(req.user!, req.params.id);
      return res.json({ success: true, data: task });
    } catch (err) {
      next(err);
    }
  }

  static async updateTask(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const task = await TaskService.updateTask(req.user!, req.params.id, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'TASKS',
        action: 'UPDATE_TASK',
        entityId: req.params.id,
        entityType: 'Task'
      });
      return res.json({
        success: true,
        message: 'Task updated successfully',
        data: task
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateTaskStatus(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const task = await TaskService.updateTaskStatus(
        req.user!,
        req.params.id,
        req.body.status,
        req.body.comment
      );
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'TASKS',
        action: 'UPDATE_TASK_STATUS',
        entityId: req.params.id,
        entityType: 'Task',
        details: { status: task.status }
      });
      return res.json({
        success: true,
        message: 'Task status updated successfully',
        data: task
      });
    } catch (err) {
      next(err);
    }
  }

  static async addComment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const comment = await TaskService.addComment(req.user!, req.params.id, req.body.comment);
      return res.status(201).json({
        success: true,
        message: 'Comment added successfully',
        data: comment
      });
    } catch (err) {
      next(err);
    }
  }

  static async deleteTask(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await TaskService.deleteTask(req.user!, req.params.id);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'TASKS',
        action: 'DELETE_TASK',
        entityId: req.params.id,
        entityType: 'Task'
      });
      return res.json({
        success: true,
        message: 'Task deleted successfully',
        data: result
      });
    } catch (err) {
      next(err);
    }
  }
}
