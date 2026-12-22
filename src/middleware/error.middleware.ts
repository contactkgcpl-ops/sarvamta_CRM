import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) {
  console.error('[Error Caught]:', err);

  // Zod Validation Error
  if (err instanceof ZodError) {
    return res.status(400).json({
      success: false,
      message: 'Validation failed',
      errors: err.errors.map(e => ({
        field: e.path.join('.'),
        message: e.message
      }))
    });
  }

  // Prisma Unique Constraint Violation
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      const target = (err.meta?.target as string[]) || ['Field'];
      return res.status(409).json({
        success: false,
        message: `Duplicate record: ${target.join(', ')} must be unique.`,
        errors: [{ field: target.join(', '), message: 'Already exists' }]
      });
    }

    if (err.code === 'P2025') {
      return res.status(404).json({
        success: false,
        message: 'Record not found in database.',
        errors: [{ message: 'Record not found in database.' }]
      });
    }
  }

  const statusCode = err.statusCode || (res.statusCode !== 200 ? res.statusCode : 500);
  const message = err.message || 'Internal Server Error';
  const errors = Array.isArray(err.errors) && err.errors.length > 0 ? err.errors : [{ message }];

  return res.status(statusCode).json({
    success: false,
    message,
    errors
  });
}

