import { prisma } from '../src/db/prisma';
import { seedDatabase } from '../src/db/seedData';

async function main() {
  const encryptionKey = process.env.ENCRYPTION_KEY;
  if (!encryptionKey) {
    throw new Error('ENCRYPTION_KEY environment variable is required to seed database');
  }

  await seedDatabase(prisma, encryptionKey);
  console.log('Seed completed: 14 carriers, presets, 4 dev accounts, wallets & vendor profile.');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
