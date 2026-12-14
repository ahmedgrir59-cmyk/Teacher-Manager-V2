import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("GET /api/v1/health", () => {
  it("returns the stable local API envelope", async () => {
    const response = await request(createApp()).get("/api/v1/health").expect(200);
    expect(response.body).toEqual({ data: { status: "ok", service: "teacher-manager-local-api", version: "0.6.0" } });
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });
});
