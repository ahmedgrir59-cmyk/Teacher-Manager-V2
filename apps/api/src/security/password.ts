import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
export function hashPassword(password:string):string {
  if(password.length<8) throw new Error("PASSWORD_TOO_SHORT");
  const salt=randomBytes(16).toString("hex");
  const hash=scryptSync(password,salt,64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}
export function verifyPassword(password:string,encoded:string):boolean {
  const [kind,salt,expectedHex]=encoded.split("$");
  if(kind!=="scrypt"||!salt||!expectedHex) return false;
  const actual=scryptSync(password,salt,64); const expected=Buffer.from(expectedHex,"hex");
  return expected.length===actual.length && timingSafeEqual(actual,expected);
}
