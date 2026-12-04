import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { checkExecutablePolicy, customExecutableAllowed } from "./executable-policy.js";

describe("checkExecutablePolicy", () => {
  let root = "";
  let serverDir = "";
  let outside = "";

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-exe-policy-"));
    serverDir = path.join(root, "server");
    outside = path.join(root, "outside");
    fs.mkdirSync(serverDir, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([
    "arma3server_x64.exe",
    "arma3server_x64",
    "arma3server.exe",
    "Arma3Server_X64.EXE",
    "arma3server_custom-2.exe",
  ])("服务器目录内的合法文件名通过：%s", (name) => {
    expect(checkExecutablePolicy(path.join(serverDir, name), serverDir)).toBeNull();
  });

  it("子目录内的合法文件通过", () => {
    expect(checkExecutablePolicy(path.join(serverDir, "bin", "arma3server_x64.exe"), serverDir)).toBeNull();
  });

  it.each([
    "cmd.exe",
    "powershell.exe",
    "evil.exe",
    "arma3server.bat",
    "arma3server_x64.cmd",
    "arma3server.ps1",
    "arma3server.sh",
    "arma3server.exe.bat",
    "arma3server x.exe",
    "arma3server;calc.exe",
    "my_arma3server.exe",
  ])("文件名不合法被拒绝：%s", (name) => {
    expect(checkExecutablePolicy(path.join(serverDir, name), serverDir)).toContain("文件名不合法");
  });

  it("目录之外被拒绝：绝对路径、.. 回溯、同前缀兄弟目录", () => {
    expect(checkExecutablePolicy(path.join(outside, "arma3server_x64.exe"), serverDir)).toContain("必须位于服务器目录内");
    expect(checkExecutablePolicy(path.join(serverDir, "..", "outside", "arma3server.exe"), serverDir)).toContain("必须位于服务器目录内");
    const sibling = `${serverDir}-evil`;
    fs.mkdirSync(sibling);
    expect(checkExecutablePolicy(path.join(sibling, "arma3server.exe"), serverDir)).toContain("必须位于服务器目录内");
  });

  it("服务器目录自身不是可执行文件", () => {
    expect(checkExecutablePolicy(serverDir, serverDir)).not.toBeNull();
  });

  it("符号链接 / 目录联接逃逸被拒绝", () => {
    fs.writeFileSync(path.join(outside, "arma3server_x64.exe"), "x");
    const link = path.join(serverDir, "link");
    try {
      fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    } catch {
      return; // 无权限创建链接的环境跳过。
    }
    expect(checkExecutablePolicy(path.join(link, "arma3server_x64.exe"), serverDir)).toContain("必须位于服务器目录内");
  });

  it("未设置服务器目录或路径时不判定（由其他检查负责）", () => {
    expect(checkExecutablePolicy("cmd.exe", "")).toBeNull();
    expect(checkExecutablePolicy("", serverDir)).toBeNull();
  });

  it("A3ST_ALLOW_CUSTOM_EXECUTABLE=1 时整体放行", () => {
    const env = { A3ST_ALLOW_CUSTOM_EXECUTABLE: "1" };
    expect(customExecutableAllowed(env)).toBe(true);
    expect(customExecutableAllowed({ A3ST_ALLOW_CUSTOM_EXECUTABLE: "true" })).toBe(false);
    expect(checkExecutablePolicy(path.join(outside, "cmd.exe"), serverDir, env)).toBeNull();
  });
});
