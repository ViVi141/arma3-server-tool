import { describe, expect, it } from "vitest";
import { parseTrustProxy } from "./trust-proxy.js";

describe("parseTrustProxy", () => {
  it("默认与关闭值不信任代理", () => {
    for (const value of [undefined, "", "  ", "false", "0", "no", "off"]) {
      expect(parseTrustProxy(value)).toBe(false);
    }
  });

  it("true / yes / on 信任全部代理", () => {
    for (const value of ["true", "TRUE", "yes", "on"]) {
      expect(parseTrustProxy(value)).toBe(true);
    }
  });

  it("正整数表示信任跳数", () => {
    expect(parseTrustProxy("1")).toBe(1);
    expect(parseTrustProxy("2")).toBe(2);
  });

  it("其他值按逗号分隔的 IP/CIDR 列表解析", () => {
    expect(parseTrustProxy("127.0.0.1, 10.0.0.0/8")).toEqual(["127.0.0.1", "10.0.0.0/8"]);
    expect(parseTrustProxy(" , ")).toBe(false);
  });
});
