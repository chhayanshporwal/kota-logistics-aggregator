import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { authenticate } from '../middleware/auth';
import { wrap } from '../utils/asyncWrap';

const router = Router();
const uuidSchema = z.string().uuid('Invalid notification ID');

router.use(authenticate);

router.get(
  '/',
  wrap(async (req, res) => {
    const userId = req.user!.userId;
    const role = req.user!.role;

    const notifications = await prisma.notification.findMany({
      where: {
        OR: [{ userId }, { targetRole: role }],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });

    const unreadCount = notifications.filter((n) => !n.isRead).length;
    res.json({
      notifications: notifications.map((n) => ({
        id: n.id,
        userId: n.userId,
        targetRole: n.targetRole,
        type: n.type,
        title: n.title,
        message: n.message,
        referenceId: n.referenceId,
        isRead: n.isRead,
        createdAt: n.createdAt.toISOString(),
      })),
      unreadCount,
    });
  }),
);

router.post(
  '/:id/read',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid notification ID' });
      return;
    }

    const existing = await prisma.notification.findUnique({
      where: { id: idCheck.data },
    });
    if (!existing) {
      res.status(404).json({ error: 'Notification not found' });
      return;
    }

    const isRecipient =
      existing.userId === req.user!.userId || existing.targetRole === req.user!.role;
    if (!isRecipient) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const updated = await prisma.notification.update({
      where: { id: existing.id },
      data: { isRead: true },
    });

    res.json({
      notification: {
        id: updated.id,
        userId: updated.userId,
        targetRole: updated.targetRole,
        type: updated.type,
        title: updated.title,
        message: updated.message,
        referenceId: updated.referenceId,
        isRead: updated.isRead,
        createdAt: updated.createdAt.toISOString(),
      },
    });
  }),
);

export { router as notificationsRouter };
