import { Router, type Request } from 'express';
import { prisma } from '../db/prisma';
import { enqueueCarrierWebhook } from '../queues/tracking.queue';
import { resolveCarrierAdapter } from '../services/rateComparison.service';
import { wrap } from '../utils/asyncWrap';

const router = Router();

export type RequestWithRawBody = Request & { rawBody?: Buffer };

function normalizeHeaders(headers: Request['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(headers)) {
    if (typeof val === 'string') {
      out[key] = val;
    } else if (Array.isArray(val) && val.length > 0) {
      out[key] = val.join(',');
    }
  }
  return out;
}

router.post(
  '/carrier/:carrierCode',
  wrap(async (req, res) => {
    const carrierCode = String(req.params.carrierCode ?? '').trim().toUpperCase();
    const carrier = await prisma.carrier.findUnique({
      where: { code: carrierCode },
      include: { config: true },
    });

    if (!carrier || !carrier.isActive || !carrier.config) {
      res.status(404).json({ error: `Active carrier not found: ${carrierCode}` });
      return;
    }

    const adapter = resolveCarrierAdapter(carrier);
    if (!adapter) {
      res.status(404).json({ error: `No carrier adapter configured for ${carrierCode}` });
      return;
    }

    const rawBodyBuf = (req as RequestWithRawBody).rawBody;
    const rawPayload: unknown =
      rawBodyBuf && rawBodyBuf.length > 0 ? rawBodyBuf.toString('utf8') : req.body;
    const headers = normalizeHeaders(req.headers);

    let parsedEvent;
    try {
      parsedEvent = await adapter.parseWebhook(headers, rawPayload);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid webhook request';
      if (message.toLowerCase().includes('signature')) {
        res.status(401).json({ error: message });
        return;
      }
      res.status(400).json({ error: message });
      return;
    }

    await enqueueCarrierWebhook({
      carrierCode: carrier.code,
      carrierId: carrier.id,
      event: {
        awbNumber: parsedEvent.awbNumber,
        canonicalStatus: parsedEvent.canonicalStatus,
        rawCarrierStatus: parsedEvent.rawCarrierStatus,
        location: parsedEvent.location,
        remarks: parsedEvent.remarks,
        eventTimestamp: parsedEvent.eventTimestamp.toISOString(),
        rawPayload: parsedEvent.rawPayload,
      },
    });

    res.status(200).json({
      status: 'queued',
      carrierCode: carrier.code,
      awbNumber: parsedEvent.awbNumber,
      canonicalStatus: parsedEvent.canonicalStatus,
    });
  }),
);

export { router as webhooksRouter };
