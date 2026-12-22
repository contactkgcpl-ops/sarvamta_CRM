import { Router } from 'express';
import { authenticateToken } from '../../middleware/auth.middleware';
import { TaskController } from './task.controller';

const router = Router();

// All authenticated users can add and manage tasks within their hierarchy scope
router.use(authenticateToken);

router.get('/assignees', TaskController.getAssignees);
router.get('/my-tasks', TaskController.getMyTasks);
router.get('/team-tasks', TaskController.getTeamTasks);
router.get('/summary', TaskController.getSummary);

router.get('/', TaskController.getTasks);
router.post('/', TaskController.createTask);
router.get('/:id', TaskController.getTaskById);
router.put('/:id', TaskController.updateTask);
router.patch('/:id/status', TaskController.updateTaskStatus);
router.post('/:id/comments', TaskController.addComment);
router.delete('/:id', TaskController.deleteTask);

export default router;
