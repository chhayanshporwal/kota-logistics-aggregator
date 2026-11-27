import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth';
import {
  exportAdminInvoicesCsv,
  exportInvoicesQuerySchema,
  listInvoicesForActor,
  listInvoicesQuerySchema,
} from '../services/invoice.service';
import { wrap } from '../utils/asyncWrap';

const invoicesRouter = Router();

invoicesRouter.use(authenticate, requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN'));

invoicesRouter.get(
  '/',
  wrap(async (req, res) => {
    const parsed = listInvoicesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const result = await listInvoicesForActor(
      { userId: req.user!.userId, role: req.user!.role },
      parsed.data,
    );
    res.json(result);
  }),
);

const adminInvoicesRouter = Router();

adminInvoicesRouter.use(authenticate, requireRole('SUPER_ADMIN'));

adminInvoicesRouter.get(
  '/export',
  wrap(async (req, res) => {
    const parsed = exportInvoicesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const csv = await exportAdminInvoicesCsv(parsed.data);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="gst-invoices.csv"');
    res.send(csv);
  }),
);

export { invoicesRouter, adminInvoicesRouter };
