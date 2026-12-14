import { PrismaClient } from "../generated/client/index.js";
let prisma: PrismaClient | undefined;
export function getControlDb(): PrismaClient { prisma ??= new PrismaClient(); return prisma; }
export async function pingControlDb() {
  const db=getControlDb();
  await db.$queryRawUnsafe("SELECT 1");
  await db.$queryRawUnsafe('SELECT "activationCodeHash" FROM "License" LIMIT 1');
  await db.$queryRawUnsafe('SELECT "publicKeyPem" FROM "LicenseDevice" LIMIT 1');
  await db.$queryRawUnsafe('SELECT "sensitivePurgedAt" FROM "RelayMessage" LIMIT 1');
}
export async function closeControlDb() { if (prisma) await prisma.$disconnect(); prisma = undefined; }
