export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: Record<string, unknown>) { super(message); }
}
export const badRequest=(code:string,message:string,details?:Record<string,unknown>)=>new HttpError(400,code,message,details);
export const unauthorized=(code:string,message:string)=>new HttpError(401,code,message);
export const forbidden=(code:string,message:string)=>new HttpError(403,code,message);
export const notFound=(code:string,message:string)=>new HttpError(404,code,message);
export const conflict=(code:string,message:string)=>new HttpError(409,code,message);
