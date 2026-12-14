import express, { type NextFunction, type Request, type Response } from "express";
import { join } from "node:path";
import type { ApiError, ApiSuccess, HealthPayload } from "@teacher-manager/shared";
import { ZodError } from "zod";
import { HttpError } from "./http-error.js";
import { authRouter } from "./routes/auth-routes.js";
import { adminRouter } from "./routes/admin-routes.js";
import { operationalContextRouter } from "./routes/operational-context-routes.js";
import { studentRouter } from "./routes/student-routes.js";
import { groupRouter } from "./routes/group-routes.js";
import { schedulingRouter } from "./routes/scheduling-routes.js";
import { attendanceRouter } from "./routes/attendance-routes.js";
import { gradeRouter } from "./routes/grade-routes.js";
import { cardRouter } from "./routes/card-routes.js";
import { billingRouter } from "./routes/billing-routes.js";
import { paymentRouter } from "./routes/payment-routes.js";
import { reportRouter } from "./routes/report-routes.js";
import { communicationRouter } from "./routes/communication-routes.js";
import { setRuntimeEntitlement, type RuntimeEntitlement } from "./runtime-entitlement.js";

export const APP_VERSION = "0.6.0";
export function createApp(options: { entitlement?: RuntimeEntitlement; rendererDistPath?: string } = {}) {
  if (options.entitlement) setRuntimeEntitlement(options.entitlement);
  const app = express(); app.disable("x-powered-by");
  app.use((req,res,next)=>{
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Frame-Options","DENY");
    const host=(req.headers.host??"").toLowerCase();
    if(host && !host.startsWith("127.0.0.1:") && !host.startsWith("localhost:")) return res.status(403).json({error:{code:"LOOPBACK_HOST_REQUIRED",message:"Local API is loopback-only"}});
    const origin=req.headers.origin;
    if(origin){try{const u=new URL(origin);const sameLoopback=(u.hostname==="127.0.0.1"||u.hostname==="localhost")&&u.port===host.split(":").pop();if(!sameLoopback)return res.status(403).json({error:{code:"ORIGIN_DENIED",message:"Cross-origin requests are not allowed"}});}catch{return res.status(403).json({error:{code:"ORIGIN_DENIED",message:"Invalid origin"}});}}
    next();
  });
  app.use(express.json({ limit: "1mb" }));
  app.get("/api/v1/health", (_req, res: Response<ApiSuccess<HealthPayload>>) => res.json({ data: { status: "ok", service: "teacher-manager-local-api", version: APP_VERSION } }));
  app.use("/api/v1", authRouter, adminRouter, operationalContextRouter, studentRouter, groupRouter, schedulingRouter, attendanceRouter, gradeRouter, cardRouter, billingRouter, paymentRouter, reportRouter, communicationRouter);
  if (options.rendererDistPath) {
    app.use(express.static(options.rendererDistPath, { index: "index.html", fallthrough: true }));
    app.use((req, res, next) => {
      if (req.method === "GET" && !req.path.startsWith("/api/")) return res.sendFile(join(options.rendererDistPath!, "index.html"));
      next();
    });
  }
  app.use((_req, res: Response<ApiError>) => res.status(404).json({ error: { code: "NOT_FOUND", message: "Resource not found" } }));
  app.use((error: unknown, _req: Request, res: Response<ApiError>, _next: NextFunction) => {
    if(error instanceof ZodError) return res.status(400).json({error:{code:"VALIDATION_ERROR",message:"البيانات المدخلة غير صحيحة",details:{issues:error.issues}}});
    if(error instanceof HttpError) return res.status(error.status).json({error:{code:error.code,message:error.message,...(error.details?{details:error.details}:{})}});
    if(error instanceof Error && error.message==="TIMETABLE_WEEK_INVALID") return res.status(400).json({error:{code:"TIMETABLE_WEEK_INVALID",message:"بداية الأسبوع غير صحيحة"}});
    console.error("Local API error", error instanceof Error ? error.message : "unknown"); return res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Unexpected local API error" } });
  });
  return app;
}
