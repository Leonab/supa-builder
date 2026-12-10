import { describe, expect, test } from "bun:test";
import { createCounter } from "./counter";

describe("createCounter", () => {
  test("starts at zero by default", () => {
    expect(createCounter().get()).toBe(0);
  });

  test("increments", () => {
    const counter = createCounter();
    counter.increment();
    counter.increment();
    expect(counter.get()).toBe(2);
  });

  test("decrements below zero", () => {
    const counter = createCounter();
    counter.decrement();
    expect(counter.get()).toBe(-1);
  });
});
