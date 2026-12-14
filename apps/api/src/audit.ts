import { randomUUID } from "node:crypto";
import { getPrisma } from "./db.js";
export async function audit(actorId:string|null,eventType:string,entityType:string,entityId:string,placeId:string|null,payload:unknown={}) {
  await getPrisma().auditLog.create({data:{id:randomUUID(),actorId,eventType,entityType,entityId,placeId,payload:JSON.stringify(payload)}});
}
