import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
function safeEqual(a:string,b:string){const aa=Buffer.from(a),bb=Buffer.from(b);return aa.length===bb.length&&timingSafeEqual(aa,bb);}
export function adminAuth(expected: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const value = req.get("authorization")??"";
    if (!safeEqual(value,`Bearer ${expected}`)) return res.status(401).json({ error: { code: "ADMIN_UNAUTHORIZED", message: "Unauthorized" } });
    next();
  };
}
