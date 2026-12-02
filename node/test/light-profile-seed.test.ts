import { describe, it, expect } from "vitest";
import { lightProfileValues, lightStealthValues } from "../src/fingerprint.js";

describe("default light-profile seed string", () => {
  it("seedless calls use the default seed string", () => {
    expect(lightProfileValues()).toEqual(lightProfileValues("ant0-light-stealth"));
    expect(lightProfileValues("")).toEqual(lightProfileValues("ant0-light-stealth"));
  });
  it("pins the default persona (matches the Python SDK)", () => {
    expect(lightProfileValues()).toEqual({
      devicePixelRatio: 1, colorDepth: 24, deviceMemory: 8, hardwareConcurrency: 4, maxTouchPoints: 0, brand: "chrome",
    });
  });
  it("the deprecated lightStealthValues export is the same function", () => {
    expect(lightStealthValues).toBe(lightProfileValues);
  });
});
