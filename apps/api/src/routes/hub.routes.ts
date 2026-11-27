import { Router, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import { HubError, inwardScanSchema, scanParcelInward } from '../services/hub.service';
import {
  createHubManifest,
  createManifestSchema,
  getHubManifestPdf,
  listHubManifests,
  listManifestsQuerySchema,
  listPendingHandoverParcels,
} from '../services/manifest.service';
import { StorageObjectNotFoundError } from '../storage/storage.adapter';
import { wrap } from '../utils/asyncWrap';

const router = Router();
const uuidSchema = z.string().uuid('Invalid manifest ID');

function handleHubError(res: Response, err: unknown): boolean {
  if (err instanceof HubError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return true;
  }
  if (err instanceof StorageObjectNotFoundError) {
    res.status(404).json({ error: 'Manifest PDF not found in storage', code: 'MANIFEST_PDF_NOT_FOUND' });
    return true;
  }
  return false;
}

router.use(authenticate, requireRole('HUB_OPERATOR', 'SUPER_ADMIN'));

router.post(
  '/scan/inward',
  wrap(async (req, res) => {
    const parsed = inwardScanSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await scanParcelInward(
        {
          userId: req.user!.userId,
          role: req.user!.role,
          ipAddress: req.ip,
        },
        parsed.data,
      );
      res.json(result);
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/pending-handover',
  wrap(async (_req, res) => {
    const groups = await listPendingHandoverParcels();
    res.json({ groups });
  }),
);

router.get(
  '/manifests',
  wrap(async (req, res) => {
    const parsed = listManifestsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }
    const list = await listHubManifests(parsed.data);
    res.json(list);
  }),
);

router.post(
  '/manifests',
  wrap(async (req, res) => {
    const parsed = createManifestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const manifest = await createHubManifest(
        {
          userId: req.user!.userId,
          role: req.user!.role,
          ipAddress: req.ip,
        },
        parsed.data,
      );
      res.status(201).json({ manifest });
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/manifests/:id/pdf',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid manifest ID' });
      return;
    }

    try {
      const { filename, pdfBuffer } = await getHubManifestPdf(idCheck.data);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

export { router as hubRouter };
