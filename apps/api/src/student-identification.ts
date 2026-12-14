import { normalizeCredential } from "@teacher-manager/domain";
import { getPrisma } from "./db.js";
import { conflict, notFound } from "./http-error.js";
import { keyedLookupHash } from "./data-protection.js";

export type IdentifiedStudent = {
  student: any;
  viaCard: boolean;
  credentialId: string | null;
};

export async function identifyStudent(rawCredential: string): Promise<IdentifiedStudent> {
  const credential = normalizeCredential(rawCredential);
  if (!credential) throw notFound("STUDENT_NOT_FOUND", "الطالب غير موجود");
  const prisma = getPrisma();
  const byCode = await prisma.student.findFirst({ where: { studentCode: credential.toUpperCase() } });
  if (byCode) return { student: byCode, viaCard: false, credentialId: null };
  const tokenHash = keyedLookupHash(credential);
  const card = await prisma.cardCredential.findFirst({
    where: { status: "ACTIVE", OR: [{ publicCode: credential.toUpperCase() }, { tokenHash }] },
    include: { student: true }
  });
  if (!card) throw notFound("STUDENT_NOT_FOUND", "لم يتم التعرف على الطالب من الكود أو الكارت");
  return { student: card.student, viaCard: true, credentialId: card.id };
}

export function assertOperationalStudent(student: any): void {
  if (student.status !== "ACTIVE") throw conflict("STUDENT_NOT_ACTIVE", "الطالب مؤرشف أو غير نشط");
  if (student.serviceStatus !== "ACTIVE" && student.serviceStatus !== "GRACE") {
    throw conflict("STUDENT_SERVICE_PENDING_PAYMENT", "خدمات الطالب متوقفة لحين زيادة عدد الطلاب المفعّلين");
  }
}

export async function confirmSuccessfulCardScan(credentialId: string | null): Promise<void> {
  if (!credentialId) return;
  const now = new Date();
  await getPrisma().cardCredential.update({
    where: { id: credentialId },
    data: { firstScannedAt: now, lastScannedAt: now }
  });
}
