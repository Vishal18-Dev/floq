import { Router, Request, Response } from 'express';
import { readLink, renderBill, renderEstimate, renderStatement } from '../../services/billService';

// Public bill pages the customer opens from WhatsApp or email. No login: the
// signed link is the permission.
const router = Router();

const pages = {
  b: renderBill,
  e: renderEstimate,
  s: renderStatement,
} as const;

for (const kind of Object.keys(pages) as (keyof typeof pages)[]) {
  router.get(`/${kind}/:token`, async (req: Request, res: Response, next) => {
    try {
      const id = readLink(req.params.token, kind);
      const html = id ? await pages[kind](id) : null;
      res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
      if (!html) {
        res.status(404).type('html').send('<!DOCTYPE html><meta charset="utf-8"><p style="font-family:sans-serif;padding:24px">This bill link is not valid. Ask the shop to send it again.</p>');
        return;
      }
      res.type('html').send(html);
    } catch (err) {
      next(err);
    }
  });
}

export default router;
