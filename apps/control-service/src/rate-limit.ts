import type { NextFunction, Request, Response } from "express";
type Bucket={count:number;resetAt:number};
export function createFixedWindowRateLimit(input:{name:string;max:number;windowMs?:number;maxBuckets?:number}){
  const buckets=new Map<string,Bucket>(),windowMs=input.windowMs??60_000,maxBuckets=input.maxBuckets??20_000;
  return (req:Request,res:Response,next:NextFunction)=>{
    const now=Date.now(),key=`${input.name}:${req.ip||req.socket.remoteAddress||"unknown"}`;
    let current=buckets.get(key);
    if(!current||current.resetAt<=now){
      if(!current&&buckets.size>=maxBuckets){for(const [k,v] of buckets)if(v.resetAt<=now)buckets.delete(k);}
      if(!current&&buckets.size>=maxBuckets){res.setHeader("retry-after","60");return res.status(429).json({error:{code:"RATE_LIMIT_CAPACITY",retryAfterSeconds:60}});}
      current={count:1,resetAt:now+windowMs};buckets.set(key,current);return next();
    }
    if(current.count>=input.max){const retry=Math.max(1,Math.ceil((current.resetAt-now)/1000));res.setHeader("retry-after",String(retry));return res.status(429).json({error:{code:"RATE_LIMITED",retryAfterSeconds:retry}});}
    current.count++;next();
  };
}
