import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const dir=resolve(process.argv[2]||"dev-keys");mkdirSync(dir,{recursive:true});
for(const name of ["license","update"]){const {privateKey,publicKey}=generateKeyPairSync("ed25519");writeFileSync(resolve(dir,`${name}-private.pem`),privateKey.export({type:"pkcs8",format:"pem"}),{mode:0o600});writeFileSync(resolve(dir,`${name}-public.pem`),publicKey.export({type:"spki",format:"pem"}));}
console.log(`DEV_SIGNING_KEYS_CREATED ${dir}`);console.log("Do not ship or reuse these development private keys in production.");
