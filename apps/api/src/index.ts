import { env } from './config/env';
import { app } from './app';
import { prisma } from './db/prisma';
import { closeRedisConnections } from './queues/redis';
import { closeBulkQueues, startBulkWorkers } from './queues/bulk.queue';
import { closeTrackingQueues, startTrackingWorkers } from './queues/tracking.queue';

const PORT = process.env.PORT || 4000;

const server = app.listen(PORT, () => {
  console.log(`MCA API running on port ${PORT}`);
  if (env.enableWorkers) {
    Promise.all([startTrackingWorkers(), startBulkWorkers()])
      .then(() => {
        console.log('BullMQ tracking & bulk booking workers started');
      })
      .catch((err) => {
        console.error('Failed to start BullMQ workers:', err);
      });
  }
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down gracefully...`);

  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  await Promise.all([closeTrackingQueues(), closeBulkQueues()]);
  await closeRedisConnections();
  await prisma.$disconnect();
  process.exit(0);
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
