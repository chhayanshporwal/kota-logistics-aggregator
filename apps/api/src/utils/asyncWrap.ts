import type { NextFunction, Request, Response } from 'express';

/** Wraps async Express 4 route handlers so rejected promises reach global error middleware. */
export const wrap =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
