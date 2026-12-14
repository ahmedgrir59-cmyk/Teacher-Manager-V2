import { createPublicKey, verify } from "node:crypto";

export type DeviceSessionProofInput={licenseId:string;deviceId:string;processNonce:string;appVersion:string};
export type DeviceActivationProofInput={activationCode:string;deviceId:string;processNonce:string;appVersion:string};

export function normalizeActivationCode(value:string){return value.trim().toUpperCase().replace(/[^A-Z0-9]/g,"");}
export function canonicalizeDeviceSessionProof(value:DeviceSessionProofInput){return Buffer.from(JSON.stringify({licenseId:value.licenseId.trim(),deviceId:value.deviceId.trim(),processNonce:value.processNonce.trim(),appVersion:value.appVersion.trim()}),"utf8");}
export function canonicalizeDeviceActivationProof(value:DeviceActivationProofInput){return Buffer.from(JSON.stringify({activationCode:normalizeActivationCode(value.activationCode),deviceId:value.deviceId.trim(),processNonce:value.processNonce.trim(),appVersion:value.appVersion.trim()}),"utf8");}
export function verifyDeviceSessionProof(value:DeviceSessionProofInput,signatureBase64:string,publicKeyPem:string){try{return verify(null,canonicalizeDeviceSessionProof(value),createPublicKey(publicKeyPem),Buffer.from(signatureBase64,"base64"));}catch{return false;}}
export function verifyDeviceActivationProof(value:DeviceActivationProofInput,signatureBase64:string,publicKeyPem:string){try{return verify(null,canonicalizeDeviceActivationProof(value),createPublicKey(publicKeyPem),Buffer.from(signatureBase64,"base64"));}catch{return false;}}
