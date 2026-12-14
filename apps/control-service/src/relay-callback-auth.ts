import { timingSafeEqual } from "node:crypto";
function safeEqual(a:string,b:string){const aa=Buffer.from(a),bb=Buffer.from(b);return aa.length===bb.length&&timingSafeEqual(aa,bb);}
export function relayCallbackAuthorized(headerValue:string|undefined,expected:string|undefined){if(!expected)return false;return safeEqual(headerValue??"",`Bearer ${expected}`);}
