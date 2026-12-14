import { randomBytes, sign } from "node:crypto";
import { canonicalizeDeviceActivationProof, canonicalizeDeviceSessionProof, validateLeaseEnvelope } from "@teacher-manager/domain";
import { fetchActivationResult, fetchSessionLease } from "./control-client.js";
export { millisecondsUntilLeaseExpiry } from "./lease-expiry.js";

export type StartupGateInput = {
  controlServiceUrl: string;
  licenseId: string;
  deviceId: string;
  devicePrivateKeyPem:string;
  publicKeyPem: string;
  appVersion: string;
};
export type ActivationGateInput={
  controlServiceUrl:string;
  activationCode:string;
  deviceId:string;
  devicePrivateKeyPem:string;
  devicePublicKeyPem:string;
  publicKeyPem:string;
  appVersion:string;
};
export type ActivationGateResult=
  | {status:"PENDING";requestId:string}
  | {status:"APPROVED";lease:ReturnType<typeof validateLeaseEnvelope>;envelope:any};

export async function authorizeStartupWithEnvelope(input: StartupGateInput) {
  const processNonce = randomBytes(16).toString("hex");
  const proofInput={licenseId:input.licenseId,deviceId:input.deviceId,processNonce,appVersion:input.appVersion};
  const deviceProof=sign(null,canonicalizeDeviceSessionProof(proofInput),input.devicePrivateKeyPem).toString("base64");
  const envelope = await fetchSessionLease(input.controlServiceUrl, {...proofInput,deviceProof});
  const lease = validateLeaseEnvelope(envelope, input.publicKeyPem, { deviceId: input.deviceId, processNonce });
  return { lease, envelope };
}
export async function activateStartupWithEnvelope(input:ActivationGateInput):Promise<ActivationGateResult>{
  const processNonce=randomBytes(16).toString("hex"),proofInput={activationCode:input.activationCode,deviceId:input.deviceId,processNonce,appVersion:input.appVersion};
  const deviceProof=sign(null,canonicalizeDeviceActivationProof(proofInput),input.devicePrivateKeyPem).toString("base64");
  const result=await fetchActivationResult(input.controlServiceUrl,{...proofInput,devicePublicKeyPem:input.devicePublicKeyPem,deviceProof});
  if(result.status==="PENDING")return result;
  const lease=validateLeaseEnvelope(result.envelope,input.publicKeyPem,{deviceId:input.deviceId,processNonce});
  return {status:"APPROVED",lease,envelope:result.envelope};
}
export async function authorizeStartup(input: StartupGateInput) { return (await authorizeStartupWithEnvelope(input)).lease; }
