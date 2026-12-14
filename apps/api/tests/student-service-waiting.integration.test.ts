import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { closePrisma, getPrisma } from "../src/db.js";

const repoRoot=resolve(fileURLToPath(new URL("../../../",import.meta.url)));
const dir=mkdtempSync(join(tmpdir(),"tm-v2-service-waiting-"));
const dbPath=join(dir,"service-waiting.db");
process.env.DATABASE_URL=`file:${dbPath.replaceAll("\\","/")}`;
const py=process.platform==="win32"?"python":"python3";
execFileSync(py,[join(repoRoot,"tools","apply-migrations-to-db.py"),dbPath],{cwd:repoRoot,stdio:"inherit"});

const app=createApp({entitlement:{licenseId:"TM-WAITING",deviceId:"DEV-WAITING",deviceGeneration:1,expiresAt:"2099-01-01T00:00:00.000Z",paidStudentSlots:400,graceStudentSlots:0,entitlementVersion:1,features:{students:true,groups:true,scheduling:true}}});
let sessionCookie="",place1="",place2="",targetStudentId="",otherStudentId="";
const auth=()=>({Cookie:sessionCookie});
const binaryParser=(res:any,callback:(error:Error|null,body:Buffer)=>void)=>{const chunks:Buffer[]=[];res.on("data",(chunk:Buffer)=>chunks.push(Buffer.from(chunk)));res.on("end",()=>callback(null,Buffer.concat(chunks)));};

describe("Explicit student service waiting list and Excel export",()=>{
  beforeAll(async()=>{
    await request(app).post("/api/v1/bootstrap/owner").send({displayName:"Teacher",email:"owner-waiting@test.local",password:"VeryStrong123"}).expect(201);
    const login=await request(app).post("/api/v1/auth/login").send({email:"owner-waiting@test.local",password:"VeryStrong123"}).expect(200);
    const setCookie=login.headers["set-cookie"];
    sessionCookie=Array.isArray(setCookie)?((setCookie[0]??"").split(";")[0]??""):(typeof setCookie==="string"?(setCookie.split(";")[0]??""):"");
    if(!sessionCookie)throw new Error("TEST_SESSION_COOKIE_MISSING");
    const p1=await request(app).post("/api/v1/places").set(auth()).send({name:"Waiting Main"}).expect(201);place1=p1.body.data.id;
    const p2=await request(app).post("/api/v1/places").set(auth()).send({name:"Waiting Other"}).expect(201);place2=p2.body.data.id;
    await request(app).post("/api/v1/auth/operational-context/select").set(auth()).send({placeId:place1}).expect(200);

    const now=new Date();
    const mainStudents=Array.from({length:305},(_,index)=>{
      const n=index+1,suffix=String(n).padStart(4,"0");
      return {id:randomUUID(),studentCode:`WAIT-${suffix}`,fullName:`Waiting Student ${suffix}`,normalizedName:`waiting student ${suffix}`,placeId:place1,activationOrdinal:n,serviceStatus:"PENDING_PAYMENT" as const,updatedAt:now};
    });
    const otherStudents=Array.from({length:3},(_,index)=>{
      const n=306+index,suffix=String(index+1).padStart(4,"0");
      return {id:randomUUID(),studentCode:`OTHER-${suffix}`,fullName:`Other Student ${suffix}`,normalizedName:`other student ${suffix}`,placeId:place2,activationOrdinal:n,serviceStatus:"PENDING_PAYMENT" as const,updatedAt:now};
    });
    await getPrisma().student.createMany({data:[...mainStudents,...otherStudents]});
    targetStudentId=mainStudents[304]!.id;
    otherStudentId=otherStudents[0]!.id;
  });

  it("paginates beyond 300 rows and keeps places isolated",async()=>{
    const first=await request(app).get(`/api/v1/students/service-waiting?placeId=${place1}&limit=200&offset=0`).set(auth()).expect(200);
    expect(first.body.data.total).toBe(305);expect(first.body.data.rows).toHaveLength(200);expect(first.body.data.rows[0].studentCode).toBe("WAIT-0001");
    const second=await request(app).get(`/api/v1/students/service-waiting?placeId=${place1}&limit=200&offset=200`).set(auth()).expect(200);
    expect(second.body.data.total).toBe(305);expect(second.body.data.rows).toHaveLength(105);expect(second.body.data.rows.at(-1).studentCode).toBe("WAIT-0305");
    const other=await request(app).get(`/api/v1/students/service-waiting?placeId=${place2}&limit=50&offset=0`).set(auth()).expect(200);
    expect(other.body.data.total).toBe(3);expect(other.body.data.rows.every((row:any)=>row.placeId===place2)).toBe(true);
  });

  it("searches the waiting list without reading the generic 300-row student list",async()=>{
    const found=await request(app).get(`/api/v1/students/service-waiting?placeId=${place1}&search=WAIT-0305`).set(auth()).expect(200);
    expect(found.body.data.total).toBe(1);expect(found.body.data.rows[0].id).toBe(targetStudentId);
  });

  it("removes a student from waiting immediately after explicit activation",async()=>{
    const activated=await request(app).post("/api/v1/students/service-activation").set(auth()).send({studentIds:[targetStudentId]}).expect(200);
    expect(activated.body.data.activatedCount).toBe(1);expect(activated.body.data.students[0].serviceSlotOrdinal).toBe(1);expect(activated.body.data.students[0].serviceStatus).toBe("ACTIVE");
    const after=await request(app).get(`/api/v1/students/service-waiting?placeId=${place1}&search=WAIT-0305`).set(auth()).expect(200);
    expect(after.body.data.total).toBe(0);
  });

  it("requires the active place for service-slot mutation",async()=>{
    const denied=await request(app).post("/api/v1/students/service-activation").set(auth()).send({studentIds:[otherStudentId]}).expect(403);
    expect(denied.body.error.code).toBe("ACTIVE_PLACE_REQUIRED");
  });

  it("exports the complete current-place waiting list as a real RTL XLSX package",async()=>{
    const response=await request(app).get(`/api/v1/students/service-waiting.xlsx?placeId=${place1}`).set(auth()).buffer(true).parse(binaryParser).expect(200);
    expect(String(response.headers["content-type"]??"")).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(String(response.headers["content-disposition"]??"")).toMatch(/attachment; filename="students-waiting-\d{4}-\d{2}-\d{2}\.xlsx"/);
    const buffer=Buffer.isBuffer(response.body)?response.body:Buffer.from(response.body);
    expect(buffer.subarray(0,2).toString()).toBe("PK");
    const files=unzipSync(new Uint8Array(buffer));
    for(const name of ["[Content_Types].xml","xl/workbook.xml","xl/styles.xml","xl/worksheets/sheet1.xml"])expect(files[name]).toBeDefined();
    const sheet=strFromU8(files["xl/worksheets/sheet1.xml"]!);
    expect(sheet).toContain('rightToLeft="1"');
    expect(sheet).toContain("WAIT-0001");
    expect(sheet).toContain("WAIT-0304");
    expect(sheet).not.toContain("WAIT-0305");
    expect(sheet).not.toContain("OTHER-0001");
    expect(await getPrisma().auditLog.count({where:{eventType:"STUDENT_SERVICE_WAITING_EXPORTED",placeId:place1}})).toBe(1);
  });
});

afterAll(async()=>{await closePrisma();rmSync(dir,{recursive:true,force:true});});
