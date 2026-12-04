import * as fs from "node:fs";
import * as path from "node:path";

/** 合法文件名：arma3server 开头，仅字母数字 / 下划线 / 连字符，扩展名只能是 .exe 或没有。 */
const EXECUTABLE_NAME = /^arma3server[A-Za-z0-9_-]*(\.exe)?$/i;

export const ALLOW_CUSTOM_EXECUTABLE_ENV = "A3ST_ALLOW_CUSTOM_EXECUTABLE";

export function customExecutableAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[ALLOW_CUSTOM_EXECUTABLE_ENV] === "1";
}

/** 路径存在时取真实路径（防符号链接 / 目录联接逃逸），不存在时取其父目录的真实路径加文件名。 */
function physicalPath(target: string): string {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

/**
 * 服务器可执行文件策略：被 Service 直接启动的程序必须
 * 1. 位于该实例的服务器目录之内（含符号链接解析后）；
 * 2. 文件名形如 `arma3server*`、扩展名只能是 `.exe`（或无扩展名）。
 * 这样即使管理凭据泄露，也不能把它改成 `cmd.exe`、`powershell.exe` 或任意脚本。
 * 返回 null 表示通过，否则返回中文原因。设置 A3ST_ALLOW_CUSTOM_EXECUTABLE=1 可整体关闭。
 */
export function checkExecutablePolicy(
  executablePath: string,
  serverDir: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (customExecutableAllowed(env)) {
    return null;
  }
  const dir = serverDir.trim();
  if (!dir || !executablePath.trim()) {
    return null;
  }
  const base = path.basename(executablePath);
  if (!EXECUTABLE_NAME.test(base)) {
    return `可执行文件名不合法：${base}。文件名须以 arma3server 开头，仅含字母、数字、_、-，扩展名只能是 .exe（如确需自定义，在服务端设置 ${ALLOW_CUSTOM_EXECUTABLE_ENV}=1）`;
  }
  const relative = path.relative(physicalPath(dir), physicalPath(executablePath));
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    return `可执行文件必须位于服务器目录内：${executablePath}（如确需自定义，在服务端设置 ${ALLOW_CUSTOM_EXECUTABLE_ENV}=1）`;
  }
  return null;
}
