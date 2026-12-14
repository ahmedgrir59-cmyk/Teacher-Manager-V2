import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { cardBatchCode, KeyedSerialExecutor } from "@teacher-manager/domain";
import { getPrisma } from "../db.js";
import { audit } from "../audit.js";
import { assertLicensedFeature, assertPermission, assertPlaceMutation, assertPlaceView, requireAuth } from "../auth/context.js";
import { conflict, notFound } from "../http-error.js";
import { assertOperationalStudent, confirmSuccessfulCardScan, identifyStudent } from "../student-identification.js";
import { keyedLookupHash, protectString, unprotectString } from "../data-protection.js";

export const cardRouter = Router();
cardRouter.use(requireAuth);
cardRouter.use("/cards",(_req,_res,next)=>{try{assertLicensedFeature("cards");next();}catch(e){next(e);}});
const exportSerial = new KeyedSerialExecutor();

async function ensureCredential(student: any) {
  const prisma = getPrisma(); const existing = await prisma.cardCredential.findUnique({ where: { studentId: student.id } }); if (existing) return existing;
  const token = `TM2-${randomUUID().replaceAll("-", "")}`; const publicCode = `CARD-${randomUUID().slice(0, 8).toUpperCase()}`;
  return prisma.cardCredential.create({ data: { id: randomUUID(), studentId: student.id, publicCode, tokenHash: keyedLookupHash(token), tokenValue: "__ENCRYPTED__", tokenCiphertext: protectString(token), updatedAt: new Date() } });
}

function snapshot(item: any) { if(!item.tokenCiphertext)throw new Error("CARD_TOKEN_NOT_ENCRYPTED"); return { studentId: item.student.id, studentCode: item.student.studentCode, studentName: item.student.fullName, placeId: item.student.placeId, publicCode: item.publicCode, qrToken: unprotectString(item.tokenCiphertext) };
}

cardRouter.post("/cards/export/new", async (req, res) => {
  const auth = req.auth!, body = z.object({ placeId: z.string().uuid(), limit: z.number().int().min(1).max(500).default(200) }).parse(req.body), prisma = getPrisma();
  assertPermission(auth, "CARDS_EXPORT"); assertPlaceMutation(auth, "CARDS_EXPORT", body.placeId);
  const exported = await exportSerial.run(`card-export:${body.placeId}`, async () => {
    const where: any = { status: "ACTIVE", serviceStatus: { in: ["ACTIVE", "GRACE"] }, placeId: body.placeId };
    const students = await prisma.student.findMany({ where, orderBy: { activationOrdinal: "asc" }, take: body.limit });
    for (const student of students) await ensureCredential(student);
    const credentials = await prisma.cardCredential.findMany({ where: { exportedAt: null, student: where }, include: { student: true }, orderBy: { createdAt: "asc" }, take: body.limit });
    if (!credentials.length) return { id: null, batchCode: null, itemCount: 0, rows: [] as any[], exportedAt: null as Date|null };
    const now = new Date(), id = randomUUID(), code = cardBatchCode(now, id.slice(0, 8)); const rows = credentials.map(snapshot);
    await prisma.$transaction(async (tx) => {
      await tx.cardExportBatch.create({ data: { id, batchCode: code, itemCount: rows.length, createdByUserId: auth.user.id } });
      for (let i = 0; i < credentials.length; i++) { const c = credentials[i]!, row = rows[i]!; await tx.cardExportItem.create({ data: { id: randomUUID(), batchId: id, studentId: c.studentId, credentialId: c.id, snapshotJson: "__ENCRYPTED__", snapshotCiphertext: protectString(JSON.stringify(row)) } }); await tx.cardCredential.update({ where: { id: c.id }, data: { exportedAt: now } }); }
    });
    return { id, batchCode: code, itemCount: rows.length, rows, exportedAt: now };
  });
  if (exported.id) await audit(auth.user.id, "CARD_BATCH_EXPORTED", "CARD_EXPORT_BATCH", exported.id, body.placeId, { batchCode: exported.batchCode, itemCount: exported.itemCount });
  res.status(exported.id?201:200).json({ data: exported });
});

function exportBatchWhere(auth:any,placeId:string,permission:"CARDS_VIEW"|"CARDS_EXPORT"="CARDS_VIEW"){
  if(placeId){assertPlaceView(auth,permission,placeId);return {items:{some:{student:{placeId}}}};}
  if(auth.user.role!=="OWNER")return {items:{some:{student:{placeId:{in:auth.accessiblePlaceIds}}}}};
  return {};
}

cardRouter.get("/cards/exports", async (req, res) => {
  const auth = req.auth!, placeId=String(req.query.placeId??"").trim(); assertPermission(auth, "CARDS_VIEW");
  const rows = await getPrisma().cardExportBatch.findMany({ where:exportBatchWhere(auth,placeId), orderBy: { createdAt: "desc" }, take: 100 }); res.json({ data: rows });
});

cardRouter.get("/cards/exports/latest", async (req, res) => {
  const auth = req.auth!, placeId=String(req.query.placeId??"").trim(); assertPermission(auth, "CARDS_EXPORT"); const prisma=getPrisma();
  const batch = await prisma.cardExportBatch.findFirst({ where:exportBatchWhere(auth,placeId,"CARDS_EXPORT"), orderBy: { createdAt: "desc" } });
  if (!batch) return res.json({ data: null });
  const items = await prisma.cardExportItem.findMany({ where: { batchId: batch.id }, orderBy: { createdAt: "asc" } }); res.json({ data: { ...batch, rows: items.map((x) => JSON.parse(unprotectString(x.snapshotCiphertext!))) } });
});

cardRouter.get("/cards/exports/:id", async (req, res) => {
  const auth = req.auth!, prisma=getPrisma(); assertPermission(auth, "CARDS_EXPORT"); const batch = await prisma.cardExportBatch.findUnique({ where: { id: req.params.id } }); if (!batch) throw notFound("CARD_EXPORT_NOT_FOUND", "دفعة الكروت غير موجودة"); const items = await prisma.cardExportItem.findMany({ where: { batchId: batch.id }, include:{student:{select:{placeId:true}}}, orderBy: { createdAt: "asc" } });
  for(const placeId of new Set(items.map(x=>x.student.placeId)))assertPlaceView(auth,"CARDS_EXPORT",placeId);
  res.json({ data: { ...batch, rows: items.map((x) => JSON.parse(unprotectString(x.snapshotCiphertext!))) } });
});

cardRouter.get("/cards/pending-first-scan", async (req, res) => {
  const auth = req.auth!, placeId = String(req.query.placeId ?? "").trim(); assertPermission(auth, "CARDS_VIEW"); if (placeId) assertPlaceView(auth, "CARDS_VIEW", placeId);
  const where: any = { status: "ACTIVE", exportedAt: { not: null }, firstScannedAt: null, student: { status: "ACTIVE", serviceStatus: { in: ["ACTIVE", "GRACE"] } } }; if (placeId) where.student.placeId = placeId; else if (auth.user.role !== "OWNER") where.student.placeId = { in: auth.accessiblePlaceIds };
  const rows = await getPrisma().cardCredential.findMany({ where, include: { student: true }, orderBy: { exportedAt: "asc" } }); res.json({ data: rows.map((x) => ({ id: x.id, publicCode: x.publicCode, exportedAt: x.exportedAt, student: { id: x.student.id, studentCode: x.student.studentCode, fullName: x.student.fullName, placeId: x.student.placeId } })) });
});

cardRouter.get("/cards/students/:studentId", async (req, res) => {
  const auth=req.auth!,prisma=getPrisma();assertPermission(auth,"CARDS_VIEW");const student=await prisma.student.findUnique({where:{id:req.params.studentId}});if(!student)throw notFound("STUDENT_NOT_FOUND","الطالب غير موجود");assertPlaceView(auth,"CARDS_VIEW",student.placeId);const credential=await prisma.cardCredential.findUnique({where:{studentId:student.id},select:{id:true,publicCode:true,status:true,exportedAt:true,firstScannedAt:true,lastScannedAt:true,createdAt:true,updatedAt:true}});res.json({data:{student:{id:student.id,studentCode:student.studentCode,fullName:student.fullName,placeId:student.placeId},credential}});
});

cardRouter.post("/cards/scan/confirm", async (req, res) => {
  const auth = req.auth!, body = z.object({ payload: z.string().trim().min(1).max(300) }).parse(req.body), identified = await identifyStudent(body.payload);
  assertOperationalStudent(identified.student); assertPlaceMutation(auth, "CARDS_EXPORT", identified.student.placeId);
  if (!identified.viaCard || !identified.credentialId) throw conflict("CARD_PHYSICAL_SCAN_REQUIRED", "كود الطالب المكتوب يدويًا لا يؤكد استلام الكارت؛ امسح QR أو Barcode الفعلي");
  const current = await getPrisma().cardCredential.findUnique({ where: { id: identified.credentialId } });
  if (!current?.exportedAt) throw conflict("CARD_NOT_EXPORTED", "الكارت لم يدخل دفعة تصدير بعد");
  const removedFromWaitingList = !current.firstScannedAt;
  await confirmSuccessfulCardScan(identified.credentialId);
  await audit(auth.user.id, "EXPORTED_CARD_FIRST_SCAN_CONFIRMED", "STUDENT", identified.student.id, identified.student.placeId, { publicCode: current.publicCode, removedFromWaitingList });
  res.json({ data: { student: { id: identified.student.id, studentCode: identified.student.studentCode, fullName: identified.student.fullName }, removedFromWaitingList } });
});

cardRouter.post("/cards/:studentId/reissue", async (req, res) => {
  const auth = req.auth!, body = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body), prisma = getPrisma(); const student = await prisma.student.findUnique({ where: { id: req.params.studentId } }); if (!student) throw notFound("STUDENT_NOT_FOUND", "الطالب غير موجود"); assertPlaceMutation(auth, "CARDS_EXPORT", student.placeId); if (student.serviceStatus === "PENDING_PAYMENT") throw conflict("STUDENT_SERVICE_PENDING_PAYMENT", "لا يمكن إصدار كارت لطالب خدماته متوقفة");
  const old = await prisma.cardCredential.findUnique({ where: { studentId: student.id } }); const token = `TM2-${randomUUID().replaceAll("-", "")}`; const publicCode = `CARD-${randomUUID().slice(0, 8).toUpperCase()}`; const fresh = old ? await prisma.cardCredential.update({ where: { id: old.id }, data: { publicCode, tokenHash: keyedLookupHash(token), tokenValue: "__ENCRYPTED__", tokenCiphertext: protectString(token), status: "ACTIVE", exportedAt: null, firstScannedAt: null, lastScannedAt: null } }) : await prisma.cardCredential.create({ data: { id: randomUUID(), studentId: student.id, publicCode, tokenHash: keyedLookupHash(token), tokenValue: "__ENCRYPTED__", tokenCiphertext: protectString(token), updatedAt: new Date() } }); await audit(auth.user.id, "CARD_REISSUED", "STUDENT", student.id, student.placeId, { reason: body.reason, publicCode: fresh.publicCode }); res.status(201).json({ data: { id: fresh.id, publicCode: fresh.publicCode, pendingExport: true } });
});
