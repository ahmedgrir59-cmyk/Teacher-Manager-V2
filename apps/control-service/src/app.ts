import { randomUUID } from "node:crypto";
import express from "express";
import { z } from "zod";
import type { RelayPushRequest, SignedLeaseEnvelope } from "@teacher-manager/shared";
import { relayMessageContentHash, verifyDeviceActivationProof, verifyDeviceSessionProof } from "@teacher-manager/domain";
import { adminAuth } from "./admin-auth.js";
import type { ControlConfig } from "./config.js";
import { getControlDb, pingControlDb } from "./db.js";
import { validateActiveLease } from "./lease-auth.js";
import { relayRetryDelaySeconds } from "./relay-service.js";
import { signLease, signUpdateManifest } from "./signing.js";
import { boundedLeaseExpiry } from "./time.js";
import { compareVersions } from "./version.js";
import { adminPageHtml } from "./admin-page.js";
import { activationCodeHash, generateActivationCode } from "./activation-code.js";
import { relayCallbackAuthorized } from "./relay-callback-auth.js";
import { createFixedWindowRateLimit } from "./rate-limit.js";
import { deliveredRelayPurgeData } from "./relay-privacy.js";

const featuresSchema = z.record(z.string(), z.boolean());
const defaultFeatures = { attendance: true, grades: true, cards: true, finance: true, reports: true, messaging: true };

function parseFeatures(value: string): Record<string, boolean> { try { return featuresSchema.parse(JSON.parse(value)); } catch { return {}; } }
function audit(licenseId: string | null, action: string, detail: unknown) { return getControlDb().adminAudit.create({ data: { id: randomUUID(), licenseId, action, detailJson: JSON.stringify(detail ?? {}) } }); }
function safeLicense(row:any){const {activationCodeHash,...safe}=row;return {...safe,activationCodeAvailable:Boolean(activationCodeHash)};}
function safeDevice(row:any){const {publicKeyPem:_publicKeyPem,...safe}=row;return safe;}
function maskedDestination(value:string){if(!value)return "";if(value.includes("@")){const [local,domain]=value.split("@");return `${(local??"").slice(0,2)}***@${domain??""}`;}const clean=value.replace(/\s+/g,"");return clean.length<=4?"***":`${"*".repeat(Math.min(8,clean.length-4))}${clean.slice(-4)}`;}
function safeRelay(row:any){return {id:row.id,licenseId:row.licenseId,localMessageId:row.localMessageId,channel:row.channel,messageType:row.messageType,destinationMasked:maskedDestination(row.destination),status:row.status,attempts:row.attempts,remoteMessageId:row.remoteMessageId,providerStatus:row.providerStatus,lastError:row.lastError,acceptedAt:row.acceptedAt,deliveredAt:row.deliveredAt,sensitivePurgedAt:row.sensitivePurgedAt,createdAt:row.createdAt,updatedAt:row.updatedAt};}
async function issueSessionLease(config:ControlConfig,license:any,body:{deviceId:string;processNonce:string;appVersion:string},now=new Date()){
  const expiresAt=boundedLeaseExpiry(now,license.expiresAt,config.licenseTimeZone);if(expiresAt.getTime()<=now.getTime())throw new Error("LICENSE_EXPIRED");
  const payload={licenseId:license.id,deviceId:body.deviceId,deviceGeneration:license.deviceGeneration,processNonce:body.processNonce,issuedAt:now.toISOString(),expiresAt:expiresAt.toISOString(),paidStudentSlots:license.paidStudentSlots,graceStudentSlots:license.graceStudentSlots,entitlementVersion:license.entitlementVersion,features:parseFeatures(license.featuresJson)};
  const envelope=signLease(payload,config.licensePrivateKeyPem,config.licenseKeyId);await getControlDb().controlSession.create({data:{licenseId:license.id,deviceId:body.deviceId,deviceGeneration:license.deviceGeneration,processNonce:body.processNonce,appVersion:body.appVersion,expiresAt}});return envelope;
}

export function createControlApp(config: ControlConfig) {
  const app = express(); app.disable("x-powered-by"); app.set("trust proxy",config.trustProxyHops > 0 ? config.trustProxyHops : false);
  app.use((req,res,next)=>{res.setHeader("x-content-type-options","nosniff");res.setHeader("x-frame-options","DENY");res.setHeader("referrer-policy","no-referrer");res.setHeader("permissions-policy","camera=(), microphone=(), geolocation=()");res.setHeader("cache-control","no-store");if(config.requireHttps&&req.secure)res.setHeader("strict-transport-security","max-age=31536000");next();});
  app.use((req,res,next)=>{if(config.requireHttps&&req.path!=="/v1/health"&&req.path!=="/v1/ready"&&!req.secure)return res.status(426).json({error:{code:"HTTPS_REQUIRED"}});next();});
  app.use(express.json({ limit: "512kb" }));
  app.get("/v1/health", (_req, res) => res.json({ data: { status: "ok", service: "teacher-manager-control", version: "0.6.0" } }));
  app.get("/v1/ready", async (_req,res)=>{try{await pingControlDb();return res.json({data:{status:"ready"}});}catch(error){console.error("control readiness failed",error instanceof Error?error.message:error);return res.status(503).json({error:{code:"CONTROL_DATABASE_NOT_READY"}});}});
  app.get("/admin", (_req,res)=>{res.setHeader("cache-control","no-store");res.setHeader("content-security-policy","default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");return res.type("html").send(adminPageHtml);});
  app.get("/v1/public-keys", (_req, res) => res.json({ data: { license: { keyId: config.licenseKeyId, publicKeyPem: config.licensePublicKeyPem }, update: { keyId: config.updateKeyId, publicKeyPem: config.updatePublicKeyPem } } }));

  app.post("/v1/licenses/activate", createFixedWindowRateLimit({name:"activation",max:config.activationRateLimitPerMinute}), async (req,res)=>{
    try{
      const body=z.object({activationCode:z.string().min(12),deviceId:z.string().min(3),devicePublicKeyPem:z.string().min(40),deviceProof:z.string().min(40),processNonce:z.string().min(16),appVersion:z.string().min(1)}).parse(req.body),db=getControlDb(),now=new Date(),codeHash=activationCodeHash(body.activationCode);
      let license=await db.license.findUnique({where:{activationCodeHash:codeHash}});
      if(!license||license.status!=="ACTIVE")return res.status(403).json({error:{code:"ACTIVATION_CODE_INVALID"}});
      if(license.expiresAt.getTime()<=now.getTime())return res.status(403).json({error:{code:"LICENSE_EXPIRED"}});
      const proofInput={activationCode:body.activationCode,deviceId:body.deviceId,processNonce:body.processNonce,appVersion:body.appVersion};
      const existing=await db.licenseDevice.findUnique({where:{licenseId_deviceId:{licenseId:license.id,deviceId:body.deviceId}}});
      if(license.activeDeviceId&&license.activeDeviceId!==body.deviceId)return res.status(409).json({error:{code:"LICENSE_ALREADY_BOUND"}});
      if(existing&&existing.generation===license.deviceGeneration){
        if(existing.status==="REJECTED")return res.status(403).json({error:{code:"ACTIVATION_REQUEST_REJECTED"}});
        if(existing.status==="PENDING"){
          if(!existing.publicKeyPem||!verifyDeviceActivationProof(proofInput,body.deviceProof,existing.publicKeyPem))return res.status(403).json({error:{code:"DEVICE_PROOF_INVALID"}});
          await db.licenseDevice.update({where:{id:existing.id},data:{lastSeenAt:now}});
          return res.status(202).json({data:{status:"PENDING",requestId:existing.id}});
        }
        if(existing.status==="ACTIVE"&&license.activeDeviceId===body.deviceId){
          if(!existing.publicKeyPem||!verifyDeviceActivationProof(proofInput,body.deviceProof,existing.publicKeyPem))return res.status(403).json({error:{code:"DEVICE_PROOF_INVALID"}});
          const consumed=await db.license.updateMany({where:{id:license.id,activationCodeHash:codeHash,activeDeviceId:body.deviceId},data:{activationCodeHash:null}});
          if(!consumed.count)return res.status(409).json({error:{code:"ACTIVATION_ALREADY_USED"}});
          license=await db.license.findUnique({where:{id:license.id}});if(!license)throw new Error("LICENSE_NOT_FOUND");
          await db.licenseDevice.update({where:{id:existing.id},data:{lastSeenAt:now}});
          await audit(license.id,"DEVICE_ACTIVATED",{deviceId:body.deviceId,generation:license.deviceGeneration,requestId:existing.id});
          return res.json(await issueSessionLease(config,license,body,now));
        }
      }
      if(license.activeDeviceId)return res.status(409).json({error:{code:"LICENSE_ALREADY_BOUND"}});
      if(!verifyDeviceActivationProof(proofInput,body.deviceProof,body.devicePublicKeyPem))return res.status(403).json({error:{code:"DEVICE_PROOF_INVALID"}});
      const pending=await db.licenseDevice.upsert({where:{licenseId_deviceId:{licenseId:license.id,deviceId:body.deviceId}},create:{licenseId:license.id,deviceId:body.deviceId,generation:license.deviceGeneration,status:"PENDING",publicKeyPem:body.devicePublicKeyPem,lastSeenAt:now},update:{generation:license.deviceGeneration,status:"PENDING",publicKeyPem:body.devicePublicKeyPem,boundAt:null,revokedAt:null,lastSeenAt:now}});
      await audit(license.id,"ACTIVATION_REQUESTED",{requestId:pending.id,deviceId:body.deviceId,generation:license.deviceGeneration,appVersion:body.appVersion});
      return res.status(202).json({data:{status:"PENDING",requestId:pending.id}});
    }catch(error){console.error("activation failed",error instanceof Error?error.message:error);return res.status(400).json({error:{code:"ACTIVATION_REQUEST_INVALID"}});}
  });

  app.post("/v1/licenses/session", createFixedWindowRateLimit({name:"session",max:config.sessionRateLimitPerMinute}), async (req, res) => {
    try {
      const body = z.object({ licenseId: z.string().min(3), deviceId: z.string().min(3), processNonce: z.string().min(16), appVersion: z.string().min(1), deviceProof:z.string().min(40) }).parse(req.body);
      const db = getControlDb(); const now = new Date();
      const license = await db.license.findUnique({ where: { id: body.licenseId } });
      if (!license || license.status !== "ACTIVE") return res.status(403).json({ error: { code: "LICENSE_NOT_ACTIVE" } });
      if (license.expiresAt.getTime() <= now.getTime()) return res.status(403).json({ error: { code: "LICENSE_EXPIRED" } });
      if (license.activeDeviceId !== body.deviceId) return res.status(403).json({ error: { code: "LICENSE_DEVICE_REVOKED" } });
      const device=await db.licenseDevice.findUnique({where:{licenseId_deviceId:{licenseId:license.id,deviceId:body.deviceId}}});
      if(!device||device.status!=="ACTIVE"||device.generation!==license.deviceGeneration||!device.publicKeyPem)return res.status(403).json({error:{code:"LICENSE_DEVICE_NOT_BOUND"}});
      if(!verifyDeviceSessionProof({licenseId:license.id,deviceId:body.deviceId,processNonce:body.processNonce,appVersion:body.appVersion},body.deviceProof,device.publicKeyPem))return res.status(403).json({error:{code:"DEVICE_PROOF_INVALID"}});
      await db.licenseDevice.update({where:{id:device.id},data:{lastSeenAt:now}});
      return res.json(await issueSessionLease(config,license,body,now));
    } catch (error) { console.error("session issue failed", error instanceof Error?error.message:error); return res.status(400).json({ error: { code: "SESSION_REQUEST_INVALID" } }); }
  });

  app.post("/v1/relay/messages", createFixedWindowRateLimit({name:"relay-api",max:config.relayApiRateLimitPerMinute}), async (req, res) => {
    try {
      const body = req.body as RelayPushRequest;
      const { payload } = await validateActiveLease(body.leaseEnvelope, config.licensePublicKeyPem);
      const messages = z.array(z.object({ localMessageId: z.string().min(1).max(128), eventKey: z.string().min(1).max(128), channel: z.enum(["WHATSAPP","SMS","EMAIL"]), messageType: z.string().min(1).max(64), destination: z.string().min(1).max(320), recipientName: z.string().max(200).nullable().optional(), title: z.string().max(300).nullable().optional(), body: z.string().min(1).max(10000), payload: z.unknown().optional(), contentHash: z.string().regex(/^[a-f0-9]{64}$/) })).max(50).parse(body.messages);
      const db = getControlDb(); const results=[];
      for (const message of messages) {
        const computedHash=relayMessageContentHash({...message,recipientName:message.recipientName??null,title:message.title??null});if(computedHash!==message.contentHash)return res.status(400).json({error:{code:"RELAY_CONTENT_HASH_INVALID",eventKey:message.eventKey}});
        let row = await db.relayMessage.findUnique({ where: { licenseId_eventKey: { licenseId: payload.licenseId, eventKey: message.eventKey } } });
        if (row && row.contentHash !== message.contentHash) return res.status(409).json({ error: { code: "RELAY_EVENT_CONFLICT", eventKey: message.eventKey } });
        if (!row) row = await db.relayMessage.create({ data: { licenseId: payload.licenseId, deviceId: payload.deviceId, eventKey: message.eventKey, localMessageId: message.localMessageId, channel: message.channel, messageType: message.messageType, destination: message.destination, recipientName: message.recipientName ?? null, title: message.title ?? null, body: message.body, payloadJson: JSON.stringify(message.payload ?? {}), contentHash: message.contentHash } });
        results.push({ localMessageId: message.localMessageId, relayMessageId: row!.id, status: row!.status, remoteMessageId: row!.remoteMessageId, providerStatus:row!.providerStatus, deliveredAt:row!.deliveredAt?.toISOString()??null, error: row!.lastError, retryable: row!.status !== "DEAD_LETTERED" });
      }
      return res.json({ results });
    } catch (error) { console.error("relay push failed", error); return res.status(403).json({ error: { code: "RELAY_AUTH_OR_PAYLOAD_INVALID" } }); }
  });

  app.post("/v1/relay/provider-callback", createFixedWindowRateLimit({name:"relay-callback",max:config.relayCallbackRateLimitPerMinute}), async (req,res)=>{
    if(!relayCallbackAuthorized(req.get("authorization"),config.relayCallbackToken))return res.status(401).json({error:{code:"RELAY_CALLBACK_UNAUTHORIZED"}});
    try{
      const body=z.object({messageId:z.string().min(1),remoteMessageId:z.string().min(1).optional(),status:z.enum(["ACCEPTED","SENT","DELIVERED","READ","FAILED"]),error:z.string().max(1000).optional(),retryable:z.boolean().optional(),retryAfterSeconds:z.number().int().positive().max(604800).optional()}).parse(req.body),db=getControlDb(),row=await db.relayMessage.findUnique({where:{id:body.messageId}});
      if(!row)return res.status(404).json({error:{code:"RELAY_MESSAGE_NOT_FOUND"}});
      if(body.remoteMessageId&&row.remoteMessageId&&body.remoteMessageId!==row.remoteMessageId)return res.status(409).json({error:{code:"RELAY_REMOTE_ID_CONFLICT"}});
      const now=new Date(),remoteMessageId=body.remoteMessageId??row.remoteMessageId,currentProviderStatus=String(row.providerStatus??"").toUpperCase();
      const deliveredAlready=currentProviderStatus==="DELIVERED"||currentProviderStatus==="READ"||Boolean(row.deliveredAt);
      const wouldDowngradeDelivered=deliveredAlready&&body.status!=="READ";
      const deadLetterAlready=row.status==="DEAD_LETTERED"&&body.status!=="DELIVERED"&&body.status!=="READ";
      if(wouldDowngradeDelivered||deadLetterAlready)return res.json({data:{relayMessageId:row.id,status:row.status,providerStatus:row.providerStatus,deliveredAt:row.deliveredAt?.toISOString()??null,retryable:row.status!=="DEAD_LETTERED",ignored:true}});
      let updated;
      if(body.status==="DELIVERED"||body.status==="READ")updated=await db.relayMessage.update({where:{id:row.id},data:{status:"SENT",remoteMessageId,acceptedAt:row.acceptedAt??now,deliveredAt:row.deliveredAt??now,providerStatus:body.status,providerUpdatedAt:now,lastError:null,lockedAt:null,...deliveredRelayPurgeData(row.sensitivePurgedAt??now)}});
      else if(body.status==="ACCEPTED"||body.status==="SENT")updated=await db.relayMessage.update({where:{id:row.id},data:{status:"SENT",remoteMessageId,acceptedAt:row.acceptedAt??now,providerStatus:body.status,providerUpdatedAt:now,lastError:null,lockedAt:null}});
      else if(body.retryable!==false&&row.attempts<config.relayMaxAttempts){const delay=relayRetryDelaySeconds(Math.max(1,row.attempts),body.retryAfterSeconds,config);updated=await db.relayMessage.update({where:{id:row.id},data:{status:"FAILED",remoteMessageId,providerStatus:"FAILED",providerUpdatedAt:now,lastError:body.error??"PROVIDER_CALLBACK_FAILED",availableAt:new Date(now.getTime()+delay*1000),lockedAt:null}});}
      else updated=await db.relayMessage.update({where:{id:row.id},data:{status:"DEAD_LETTERED",remoteMessageId,providerStatus:"FAILED",providerUpdatedAt:now,lastError:body.error??"PROVIDER_CALLBACK_FAILED",lockedAt:null}});
      return res.json({data:{relayMessageId:updated.id,status:updated.status,providerStatus:updated.providerStatus,deliveredAt:updated.deliveredAt?.toISOString()??null,retryable:updated.status!=="DEAD_LETTERED",ignored:false}});
    }catch(error){console.error("relay callback invalid",error instanceof Error?error.message:error);return res.status(400).json({error:{code:"RELAY_CALLBACK_INVALID"}});}
  });

  app.post("/v1/relay/status", createFixedWindowRateLimit({name:"relay-status",max:config.relayApiRateLimitPerMinute}), async (req, res) => {
    try {
      const body = z.object({ leaseEnvelope: z.any(), relayMessageIds: z.array(z.string()).max(100) }).parse(req.body) as { leaseEnvelope: SignedLeaseEnvelope; relayMessageIds: string[] };
      const { payload } = await validateActiveLease(body.leaseEnvelope, config.licensePublicKeyPem);
      const rows = await getControlDb().relayMessage.findMany({ where: { id: { in: body.relayMessageIds }, licenseId: payload.licenseId, deviceId: payload.deviceId } });
      return res.json({ results: rows.map((r:any) => ({ relayMessageId: r.id, localMessageId: r.localMessageId, status: r.status, remoteMessageId: r.remoteMessageId, providerStatus:r.providerStatus, deliveredAt:r.deliveredAt?.toISOString()??null, error: r.lastError, retryable: r.status !== "DEAD_LETTERED" })) });
    } catch { return res.status(403).json({ error: { code: "RELAY_STATUS_UNAUTHORIZED" } }); }
  });

  app.get("/v1/updates/latest", createFixedWindowRateLimit({name:"update-query",max:config.updateQueryRateLimitPerMinute}), async (req, res) => {
    try {
      const query=z.object({platform:z.string().min(1),arch:z.string().min(1),currentVersion:z.string().min(1)}).parse(req.query);
      const rows = await getControlDb().updateRelease.findMany({ where: { platform:query.platform, arch:query.arch, active: true } });
      const newer=rows.filter(row=>compareVersions(row.version,query.currentVersion)>0).sort((a,b)=>compareVersions(b.version,a.version));
      if (!newer.length) return res.status(404).json({ error: { code: "NO_UPDATE" } });
      const row=newer.find(candidate=>!candidate.minimumVersion||compareVersions(query.currentVersion,candidate.minimumVersion)>=0);
      if (!row) return res.status(409).json({ error: { code: "UPDATE_DIRECT_PATH_UNAVAILABLE" } });
      return res.json({ manifest: JSON.parse(row.manifestJson), signatureBase64: row.signatureBase64, keyId: row.keyId });
    } catch { return res.status(400).json({ error: { code: "UPDATE_QUERY_INVALID" } }); }
  });

  const admin = express.Router(); admin.use(createFixedWindowRateLimit({name:"admin",max:config.adminRateLimitPerMinute})); admin.use(adminAuth(config.adminToken));
  admin.post("/licenses", async (req,res)=>{try{const b=z.object({id:z.string().min(3),customerLabel:z.string().max(160).optional(),expiresAt:z.coerce.date(),paidStudentSlots:z.number().int().nonnegative().default(0),graceStudentSlots:z.number().int().nonnegative().default(10),features:featuresSchema.default(defaultFeatures)}).parse(req.body),activationCode=generateActivationCode();const row=await getControlDb().license.create({data:{id:b.id,customerLabel:b.customerLabel??null,expiresAt:b.expiresAt,paidStudentSlots:b.paidStudentSlots,graceStudentSlots:b.graceStudentSlots,featuresJson:JSON.stringify(b.features),activationCodeHash:activationCodeHash(activationCode),updatedAt:new Date()}});await audit(row.id,"LICENSE_CREATED",{...b,activationCodeIssued:true});res.status(201).json({data:{...safeLicense(row),activationCode}});}catch(e){res.status(400).json({error:{code:"LICENSE_CREATE_INVALID"}});}});
  admin.get("/licenses",async(_req,res)=>{const rows=await getControlDb().license.findMany({orderBy:{createdAt:"desc"},take:500});res.json({data:rows.map(row=>safeLicense(row))});});
  admin.get("/licenses/:id",async(req,res)=>{const row=await getControlDb().license.findUnique({where:{id:req.params.id},include:{devices:true}});if(!row)return res.status(404).json({error:{code:"LICENSE_NOT_FOUND"}});res.json({data:{...safeLicense(row),devices:row.devices.map(safeDevice),features:parseFeatures(row.featuresJson)}});});
  admin.get("/activation-requests",async(req,res)=>{try{const q=z.object({status:z.enum(["PENDING","ACTIVE","REJECTED","REVOKED"]).default("PENDING"),take:z.coerce.number().int().positive().max(500).default(100)}).parse(req.query);const rows=await getControlDb().licenseDevice.findMany({where:{status:q.status},include:{license:true},orderBy:{firstSeenAt:"desc"},take:q.take});return res.json({data:rows.map(row=>({id:row.id,licenseId:row.licenseId,teacherLabel:row.license.customerLabel,deviceId:row.deviceId,generation:row.generation,status:row.status,firstSeenAt:row.firstSeenAt,lastSeenAt:row.lastSeenAt,boundAt:row.boundAt,revokedAt:row.revokedAt,licenseStatus:row.license.status,expiresAt:row.license.expiresAt}))});}catch{return res.status(400).json({error:{code:"ACTIVATION_REQUEST_QUERY_INVALID"}});}});
  admin.post("/activation-requests/:requestId/approve",async(req,res)=>{try{const db=getControlDb(),now=new Date(),requestRow=await db.licenseDevice.findUnique({where:{id:req.params.requestId},include:{license:true}});if(!requestRow)return res.status(404).json({error:{code:"ACTIVATION_REQUEST_NOT_FOUND"}});if(requestRow.status!=="PENDING")return res.status(409).json({error:{code:"ACTIVATION_REQUEST_NOT_PENDING"}});if(requestRow.license.status!=="ACTIVE")return res.status(409).json({error:{code:"LICENSE_NOT_ACTIVE"}});if(requestRow.license.expiresAt.getTime()<=now.getTime())return res.status(409).json({error:{code:"LICENSE_EXPIRED"}});if(requestRow.generation!==requestRow.license.deviceGeneration)return res.status(409).json({error:{code:"ACTIVATION_REQUEST_STALE"}});await db.$transaction(async tx=>{const bound=await tx.license.updateMany({where:{id:requestRow.licenseId,activeDeviceId:null,deviceGeneration:requestRow.generation,status:"ACTIVE"},data:{activeDeviceId:requestRow.deviceId}});if(!bound.count)throw new Error("LICENSE_ALREADY_BOUND");await tx.licenseDevice.update({where:{id:requestRow.id},data:{status:"ACTIVE",boundAt:now,revokedAt:null,lastSeenAt:now}});await tx.licenseDevice.updateMany({where:{licenseId:requestRow.licenseId,generation:requestRow.generation,status:"PENDING",id:{not:requestRow.id}},data:{status:"REJECTED",revokedAt:now}});});await audit(requestRow.licenseId,"ACTIVATION_APPROVED",{requestId:requestRow.id,deviceId:requestRow.deviceId,generation:requestRow.generation});return res.json({data:{id:requestRow.id,licenseId:requestRow.licenseId,deviceId:requestRow.deviceId,generation:requestRow.generation,status:"ACTIVE",boundAt:now}});}catch(error){if(error instanceof Error&&error.message==="LICENSE_ALREADY_BOUND")return res.status(409).json({error:{code:"LICENSE_ALREADY_BOUND"}});console.error("activation approval failed",error instanceof Error?error.message:error);return res.status(400).json({error:{code:"ACTIVATION_APPROVAL_INVALID"}});}});
  admin.post("/activation-requests/:requestId/reject",async(req,res)=>{try{const db=getControlDb(),current=await db.licenseDevice.findUnique({where:{id:req.params.requestId}});if(!current)return res.status(404).json({error:{code:"ACTIVATION_REQUEST_NOT_FOUND"}});if(current.status!=="PENDING")return res.status(409).json({error:{code:"ACTIVATION_REQUEST_NOT_PENDING"}});const now=new Date(),row=await db.licenseDevice.update({where:{id:current.id},data:{status:"REJECTED",revokedAt:now,lastSeenAt:now}});await audit(row.licenseId,"ACTIVATION_REJECTED",{requestId:row.id,deviceId:row.deviceId,generation:row.generation});return res.json({data:safeDevice(row)});}catch{return res.status(400).json({error:{code:"ACTIVATION_REJECT_INVALID"}});}});
  admin.post("/licenses/:id/reissue-activation-code",async(req,res)=>{try{const db=getControlDb(),current=await db.license.findUnique({where:{id:req.params.id}});if(!current)return res.status(404).json({error:{code:"LICENSE_NOT_FOUND"}});if(current.activeDeviceId)return res.status(409).json({error:{code:"LICENSE_ALREADY_BOUND"}});const activationCode=generateActivationCode(),now=new Date();await db.$transaction([db.licenseDevice.updateMany({where:{licenseId:current.id,status:{in:["PENDING","REJECTED"]}},data:{status:"REVOKED",revokedAt:now}}),db.license.update({where:{id:current.id},data:{activationCodeHash:activationCodeHash(activationCode)}})]);await audit(current.id,"ACTIVATION_CODE_REISSUED",{generation:current.deviceGeneration});return res.json({data:{activationCode}});}catch{return res.status(400).json({error:{code:"ACTIVATION_CODE_REISSUE_INVALID"}});}});
  admin.get("/licenses/:id/audit",async(req,res)=>{try{const rows=await getControlDb().adminAudit.findMany({where:{licenseId:req.params.id},orderBy:{createdAt:"desc"},take:200});return res.json({data:rows.map(row=>({id:row.id,action:row.action,detail:JSON.parse(row.detailJson||"{}"),createdAt:row.createdAt}))});}catch{return res.status(400).json({error:{code:"LICENSE_AUDIT_QUERY_INVALID"}});}});
  admin.post("/licenses/:id/replace-device",async(req,res)=>{try{z.object({}).passthrough().parse(req.body??{});const db=getControlDb(),current=await db.license.findUnique({where:{id:req.params.id}});if(!current)return res.status(404).json({error:{code:"LICENSE_NOT_FOUND"}});const generation=current.deviceGeneration+1,activationCode=generateActivationCode();await db.$transaction([db.licenseDevice.updateMany({where:{licenseId:current.id,status:{in:["ACTIVE","PENDING"]}},data:{status:"REVOKED",revokedAt:new Date()}}),db.license.update({where:{id:current.id},data:{deviceGeneration:generation,activeDeviceId:null,activationCodeHash:activationCodeHash(activationCode),entitlementVersion:{increment:1}}})]);await audit(current.id,"DEVICE_REPLACEMENT_ISSUED",{generation});res.json({data:{generation,activeDeviceId:null,activationCode}});}catch{res.status(400).json({error:{code:"DEVICE_REPLACE_INVALID"}});}});
  admin.post("/licenses/:id/renew",async(req,res)=>{try{const b=z.object({expiresAt:z.coerce.date()}).parse(req.body);const row=await getControlDb().license.update({where:{id:req.params.id},data:{expiresAt:b.expiresAt,entitlementVersion:{increment:1}}});await audit(row.id,"LICENSE_RENEWED",{expiresAt:b.expiresAt});res.json({data:safeLicense(row)});}catch{res.status(400).json({error:{code:"LICENSE_RENEW_INVALID"}});}});
  admin.patch("/licenses/:id/entitlements",async(req,res)=>{try{const b=z.object({paidStudentSlots:z.number().int().nonnegative().optional(),graceStudentSlots:z.number().int().nonnegative().optional(),features:featuresSchema.optional(),status:z.enum(["ACTIVE","SUSPENDED","REVOKED"]).optional()}).parse(req.body);const data:any={entitlementVersion:{increment:1}};if(b.paidStudentSlots!==undefined)data.paidStudentSlots=b.paidStudentSlots;if(b.graceStudentSlots!==undefined)data.graceStudentSlots=b.graceStudentSlots;if(b.features)data.featuresJson=JSON.stringify(b.features);if(b.status)data.status=b.status;const row=await getControlDb().license.update({where:{id:req.params.id},data});await audit(row.id,"ENTITLEMENTS_UPDATED",b);res.json({data:safeLicense(row)});}catch{res.status(400).json({error:{code:"ENTITLEMENTS_INVALID"}});}});
  admin.get("/metrics",async(_req,res)=>{try{const db=getControlDb(),now=new Date(),dayAgo=new Date(now.getTime()-86_400_000);const [licenses,devices,sessions,relay,updates,audits24h]=await Promise.all([db.license.groupBy({by:["status"],_count:{_all:true}}),db.licenseDevice.groupBy({by:["status"],_count:{_all:true}}),db.controlSession.count({where:{expiresAt:{gt:now}}}),db.relayMessage.groupBy({by:["status"],_count:{_all:true}}),db.updateRelease.count({where:{active:true}}),db.adminAudit.count({where:{createdAt:{gte:dayAgo}}})]);const toCounts=(rows:any[])=>Object.fromEntries(rows.map(row=>[String(row.status),Number(row._count?._all??0)]));return res.json({data:{generatedAt:now.toISOString(),licenses:toCounts(licenses),devices:toCounts(devices),activeSessions:sessions,relay:toCounts(relay),activeUpdateReleases:updates,adminAuditEvents24h:audits24h}});}catch(error){console.error("control admin metrics failed",error instanceof Error?error.message:error);return res.status(503).json({error:{code:"CONTROL_METRICS_UNAVAILABLE"}});}});
  admin.get("/relay/messages",async(req,res)=>{try{const q=z.object({status:z.enum(["PENDING","PROCESSING","SENT","FAILED","DEAD_LETTERED"]).optional(),licenseId:z.string().min(3).optional(),take:z.coerce.number().int().positive().max(500).default(100)}).parse(req.query);const rows=await getControlDb().relayMessage.findMany({where:{...(q.status?{status:q.status}:{}),...(q.licenseId?{licenseId:q.licenseId}:{})},orderBy:{updatedAt:"desc"},take:q.take});res.json({data:rows.map(safeRelay)});}catch{return res.status(400).json({error:{code:"RELAY_ADMIN_QUERY_INVALID"}});}});
  admin.post("/relay/messages/:id/retry",async(req,res)=>{try{const db=getControlDb(),current=await db.relayMessage.findUnique({where:{id:req.params.id}});if(!current)return res.status(404).json({error:{code:"RELAY_MESSAGE_NOT_FOUND"}});if(!["FAILED","DEAD_LETTERED"].includes(current.status))return res.status(409).json({error:{code:"RELAY_MESSAGE_NOT_RETRYABLE"}});const row=await db.relayMessage.update({where:{id:current.id},data:{status:"PENDING",attempts:0,availableAt:new Date(),lockedAt:null,remoteMessageId:null,acceptedAt:null,deliveredAt:null,providerStatus:null,providerUpdatedAt:null,lastError:null}});await audit(row.licenseId,"RELAY_MANUAL_RETRY",{relayMessageId:row.id,previousStatus:current.status});return res.json({data:safeRelay(row)});}catch(error){console.error("relay admin retry failed",error instanceof Error?error.message:error);return res.status(400).json({error:{code:"RELAY_ADMIN_RETRY_INVALID"}});}});
  admin.post("/updates",async(req,res)=>{try{const b=z.object({version:z.string().min(1),platform:z.string().min(1),arch:z.string().min(1),packageUrl:z.string().url(),packageSha256:z.string().regex(/^[a-fA-F0-9]{64}$/),mandatory:z.boolean().default(false),minimumVersion:z.string().nullable().optional()}).parse(req.body);if(new URL(b.packageUrl).protocol!=="https:")throw new Error("UPDATE_PACKAGE_HTTPS_REQUIRED");if(b.minimumVersion&&compareVersions(b.minimumVersion,b.version)>=0)throw new Error("UPDATE_MINIMUM_VERSION_INVALID");const db=getControlDb(),packageSha256=b.packageSha256.toLowerCase(),existing=await db.updateRelease.findUnique({where:{version_platform_arch:{version:b.version,platform:b.platform,arch:b.arch}}});if(existing){const same=existing.packageUrl===b.packageUrl&&existing.packageSha256.toLowerCase()===packageSha256&&existing.mandatory===b.mandatory&&(existing.minimumVersion??null)===(b.minimumVersion??null);if(!same)return res.status(409).json({error:{code:"UPDATE_RELEASE_IMMUTABLE"}});return res.json({data:existing,signed:{manifest:JSON.parse(existing.manifestJson),signatureBase64:existing.signatureBase64,keyId:existing.keyId},replayed:true});}const manifest={version:b.version,platform:b.platform,arch:b.arch,packageUrl:b.packageUrl,packageSha256,mandatory:b.mandatory,minimumVersion:b.minimumVersion??null,publishedAt:new Date().toISOString()};const signed=signUpdateManifest(manifest,config.updatePrivateKeyPem,config.updateKeyId);const row=await db.updateRelease.create({data:{version:b.version,platform:b.platform,arch:b.arch,packageUrl:b.packageUrl,packageSha256:manifest.packageSha256,manifestJson:JSON.stringify(manifest),signatureBase64:signed.signatureBase64,keyId:signed.keyId,mandatory:b.mandatory,minimumVersion:b.minimumVersion??null}});await audit(null,"UPDATE_RELEASE_PUBLISHED",{version:b.version,platform:b.platform,arch:b.arch,packageSha256:manifest.packageSha256,mandatory:b.mandatory,minimumVersion:b.minimumVersion??null});res.status(201).json({data:row,signed,replayed:false});}catch(e){console.error(e);res.status(400).json({error:{code:"UPDATE_PUBLISH_INVALID"}});}});
  admin.patch("/updates/:version/:platform/:arch/status",async(req,res)=>{try{const body=z.object({active:z.boolean()}).parse(req.body),db=getControlDb(),key={version:req.params.version,platform:req.params.platform,arch:req.params.arch},current=await db.updateRelease.findUnique({where:{version_platform_arch:key}});if(!current)return res.status(404).json({error:{code:"UPDATE_RELEASE_NOT_FOUND"}});if(current.active===body.active)return res.json({data:current,replayed:true});const row=await db.updateRelease.update({where:{version_platform_arch:key},data:{active:body.active}});await audit(null,"UPDATE_RELEASE_STATUS_CHANGED",{...key,active:body.active});return res.json({data:row,replayed:false});}catch(error){console.error("update release status failed",error instanceof Error?error.message:error);return res.status(400).json({error:{code:"UPDATE_RELEASE_STATUS_INVALID"}});}});
  app.use("/v1/admin",admin);
  return app;
}
