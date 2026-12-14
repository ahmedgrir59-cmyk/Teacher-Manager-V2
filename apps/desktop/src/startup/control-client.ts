import type { SignedLeaseEnvelope } from "@teacher-manager/shared";

export type ControlVerifyRequest = {
  licenseId: string;
  deviceId: string;
  processNonce: string;
  appVersion: string;
  deviceProof: string;
};
export type ControlActivationRequest={
  activationCode:string;
  deviceId:string;
  processNonce:string;
  appVersion:string;
  devicePublicKeyPem:string;
  deviceProof:string;
};
export type ControlActivationResult=
  | {status:"PENDING";requestId:string}
  | {status:"APPROVED";envelope:SignedLeaseEnvelope};

async function parseJson(response:Response){try{return await response.json() as any;}catch{return {};}}
async function postLease(baseUrl:string,path:string,request:unknown,timeoutMs:number):Promise<SignedLeaseEnvelope>{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);try{const response=await fetch(new URL(path,baseUrl),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(request),signal:controller.signal}),payload=await parseJson(response);if(!response.ok)throw new Error(String(payload?.error?.code??`CONTROL_SERVICE_REJECTED_${response.status}`));return payload as SignedLeaseEnvelope;}finally{clearTimeout(timer);}}
export async function fetchSessionLease(baseUrl:string,request:ControlVerifyRequest,timeoutMs=5000){return postLease(baseUrl,"/v1/licenses/session",request,timeoutMs);}
export async function fetchActivationResult(baseUrl:string,request:ControlActivationRequest,timeoutMs=5000):Promise<ControlActivationResult>{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);try{const response=await fetch(new URL("/v1/licenses/activate",baseUrl),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(request),signal:controller.signal}),payload=await parseJson(response);if(response.status===202){const requestId=String(payload?.data?.requestId??"");if(!requestId)throw new Error("ACTIVATION_PENDING_RESPONSE_INVALID");return {status:"PENDING",requestId};}if(!response.ok)throw new Error(String(payload?.error?.code??`CONTROL_SERVICE_REJECTED_${response.status}`));return {status:"APPROVED",envelope:payload as SignedLeaseEnvelope};}finally{clearTimeout(timer);}}
