import { createHash } from "node:crypto";
export type RelayHashInput={eventKey:string;channel:string;messageType:string;destination:string;recipientName?:string|null;title?:string|null;body:string;payload?:unknown;};
export function relayMessageContentHash(input:RelayHashInput){const stable={eventKey:input.eventKey,channel:input.channel,messageType:input.messageType,destination:input.destination,recipientName:input.recipientName??null,title:input.title??null,body:input.body,payload:input.payload??{}};return createHash("sha256").update(JSON.stringify(stable)).digest("hex");}
