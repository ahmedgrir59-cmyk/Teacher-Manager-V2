import { describe, expect, it } from "vitest";
import { KeyedSerialExecutor } from "../src/concurrency/keyed-serial-executor.js";

describe("KeyedSerialExecutor", () => {
  it("serializes work for the same key", async () => {
    const executor = new KeyedSerialExecutor();
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const first = executor.run("student-1", async () => { order.push("first:start"); await firstGate; order.push("first:end"); });
    await Promise.resolve();
    const second = executor.run("student-1", async () => { order.push("second:start"); order.push("second:end"); });
    await Promise.resolve();
    expect(order).toEqual(["first:start"]);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["first:start", "first:end", "second:start", "second:end"]);
  });

  it("allows unrelated keys to proceed concurrently", async () => {
    const executor = new KeyedSerialExecutor();
    const order: string[] = [];
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    const a = executor.run("a", async () => { order.push("a:start"); await gateA; order.push("a:end"); });
    await Promise.resolve();
    const b = executor.run("b", async () => { order.push("b"); });
    await b;
    expect(order).toContain("b");
    releaseA();
    await a;
  });
});
