import { createHash, randomBytes } from "node:crypto";
import { normalizeActivationCode } from "@teacher-manager/domain";
const ALPHABET="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function generateActivationCode(){const bytes=randomBytes(20);let body="";for(let i=0;i<20;i++)body+=ALPHABET[bytes[i]!%ALPHABET.length];return `TM-ACT-${body.slice(0,5)}-${body.slice(5,10)}-${body.slice(10,15)}-${body.slice(15,20)}`;}
export function activationCodeHash(value:string){return createHash("sha256").update(normalizeActivationCode(value)).digest("hex");}
