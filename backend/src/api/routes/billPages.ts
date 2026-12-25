import { Router, Request, Response } from 'express';
import { readLink, renderBill, renderEstimate, renderStatement } from '../../services/billService';
import { renderCreditNote, renderGstInvoice } from '../../services/gstPages';
import { renderReport, reportFile } from '../../services/gstReport';

// Public bill pages the customer opens from WhatsApp or email. No login: the
// signed link is the permission.
const router = Router();

const pages = {
  // A sale by a GST-registered shop has a GST invoice in place of the plain bill.
  b: async (id: string) => (await renderGstInvoice(id)) ?? renderBill(id),
  c: renderCreditNote,
  g: renderReport,
  e: renderEstimate,
  s: renderStatement,
} as const;

for (const kind of Object.keys(pages) as (keyof typeof pages)[]) {
  router.get(`/${kind}/:token`, async (req: Request, res: Response, next) => {
    try {
      const id = readLink(req.params.token, kind);
      const html = id ? await pages[kind](id, req.params.token) : null;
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

// The files behind the buttons on the GST report page.
router.get('/g/:token/:file', async (req: Request, res: Response, next) => {
  try {
    const id = readLink(req.params.token, 'g');
    const file = id ? await reportFile(id, req.params.file) : null;
    res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
    if (!file) {
      res.status(404).type('text').send('This link is not valid. Ask the shop to send it again.');
      return;
    }
    res.set('Content-Type', file.type).set('Content-Disposition', `attachment; filename="${file.name}"`).send(file.body);
  } catch (err) {
    next(err);
  }
});

export default router;
