import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './auth';
import { HttpError } from './errorHandler';
import { subscriptionService } from '../../services/subscriptionService';

/** Stops a shop on Basic. `what` starts the sentence: "Month view", "GST invoices". */
export async function checkStandard(storeId: string, what: string): Promise<void> {
  if (!(await subscriptionService.hasStandard(storeId))) throw new HttpError(402, 'STANDARD_ONLY', `${what} is part of the Standard plan.`);
}

export function requireStandard(what: string) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    checkStandard(req.storeId!, what).then(() => next(), next);
  };
}
