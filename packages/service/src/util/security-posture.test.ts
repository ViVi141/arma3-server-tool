import { describe, expect, it } from "vitest";
import { evaluateSecurityPosture, type PostureInput } from "./security-posture.js";

const STRONG_TOKEN = "k3J9xQ2vL8mR5tY1uW7zB4nC6dF0gH2s";

function posture(overrides: Partial<PostureInput> = {}): string[] {
  return evaluateSecurityPosture({
    host: "127.0.0.1",
    apiToken: STRONG_TOKEN,
    adminPasswordConfigured: false,
    trustProxy: false,
    allowQueryToken: false,
    ...overrides,
  }).map((item) => item.code);
}

describe("evaluateSecurityPosture", () => {
  it("本机回环 + 强 Token：无风险", () => {
    expect(posture()).toEqual(["OK"]);
  });

  it("反代部署（监听回环、信任指定跳数）：无风险", () => {
    expect(posture({ trustProxy: 1 })).toEqual(["OK"]);
  });

  it("公网监听但未配置任何鉴权：critical", () => {
    const findings = evaluateSecurityPosture({
      host: "0.0.0.0",
      apiToken: "",
      adminPasswordConfigured: false,
      trustProxy: false,
      allowQueryToken: false,
    });
    expect(findings.find((item) => item.code === "AUTH_MISSING_PUBLIC")?.level).toBe("critical");
  });

  it("本机无鉴权只是提示", () => {
    const findings = evaluateSecurityPosture({
      host: "127.0.0.1",
      apiToken: "",
      adminPasswordConfigured: false,
      trustProxy: false,
      allowQueryToken: false,
    });
    expect(findings.map((item) => [item.code, item.level])).toContainEqual(["AUTH_NONE_LOCAL", "info"]);
  });

  it("只配置管理员密码时视为已配置鉴权", () => {
    expect(posture({ apiToken: "", adminPasswordConfigured: true })).toEqual(["OK"]);
  });

  it.each([
    ["过短", "short-token"],
    ["字符种类过少", "a".repeat(40)],
  ])("弱 Token（%s）：公网为 critical，本机为 warn", (_name, token) => {
    const local = evaluateSecurityPosture({
      host: "127.0.0.1", apiToken: token, adminPasswordConfigured: false, trustProxy: false, allowQueryToken: false,
    });
    expect(local.find((item) => item.code === "TOKEN_WEAK")?.level).toBe("warn");
    const remote = evaluateSecurityPosture({
      host: "0.0.0.0", apiToken: token, adminPasswordConfigured: false, trustProxy: 1, allowQueryToken: false,
    });
    expect(remote.find((item) => item.code === "TOKEN_WEAK")?.level).toBe("critical");
  });

  it("公网监听且未声明反代：提示明文 HTTP", () => {
    expect(posture({ host: "0.0.0.0" })).toContain("PLAIN_HTTP_PUBLIC");
    expect(posture({ host: "0.0.0.0", trustProxy: ["10.0.0.2"] })).not.toContain("PLAIN_HTTP_PUBLIC");
  });

  it("公网监听 + 信任所有代理：提示可伪造来源 IP；监听回环时不提示", () => {
    expect(posture({ host: "0.0.0.0", trustProxy: true })).toContain("TRUST_PROXY_ALL");
    expect(posture({ host: "127.0.0.1", trustProxy: true })).toEqual(["OK"]);
  });

  it("启用 ?token= 兼容时告警", () => {
    expect(posture({ allowQueryToken: true })).toEqual(["QUERY_TOKEN_ENABLED"]);
  });

  it("关闭可执行文件策略时告警", () => {
    expect(posture({ allowCustomExecutable: true })).toEqual(["CUSTOM_EXECUTABLE_ALLOWED"]);
  });

  it("结论中不包含 Token 原文", () => {
    const text = JSON.stringify(
      evaluateSecurityPosture({
        host: "0.0.0.0", apiToken: "weak", adminPasswordConfigured: false, trustProxy: false, allowQueryToken: true,
      })
    );
    expect(text).not.toContain("weak");
  });
});
