import { createControlApp } from "./app.js";
import { readControlConfig } from "./config.js";
import { closeControlDb } from "./db.js";
import { startControlHousekeeping } from "./housekeeping.js";
import { startRelayWorker } from "./relay-service.js";
const config=readControlConfig();
const app=createControlApp(config);
const server=app.listen(config.port,config.host,()=>console.log(`Teacher Manager control service on http://${config.host}:${config.port}`));
const stopWorker=startRelayWorker(config,config.relayWorkerIntervalMs);
const stopHousekeeping=startControlHousekeeping(config,config.housekeepingIntervalMs);
let stopping=false;
async function shutdown(signal:string){
  if(stopping)return;stopping=true;console.log(`Control service shutting down (${signal})`);
  const drains=Promise.allSettled([stopWorker(),stopHousekeeping()]);
  const force=setTimeout(()=>{console.error("Control service forced shutdown");process.exit(1);},10_000);force.unref();
  server.close(async(error)=>{try{await drains;await closeControlDb();}finally{clearTimeout(force);process.exit(error?1:0);}});
}
process.on("SIGTERM",()=>void shutdown("SIGTERM"));
process.on("SIGINT",()=>void shutdown("SIGINT"));
