import { defineConfig } from "vitest/config";

// 覆盖率门槛是「棘轮」：取当前实测值向下取整，只允许上调，不允许回退。
// 提高覆盖率后请同步上调这里的数字（实测见 `npm run test:coverage` 的汇总）。
const securityModuleThreshold = {
  statements: 90,
  branches: 80,
  functions: 90,
  lines: 90,
};

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: ["node_modules", "dist"],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "lcov"],
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.test.ts",
        "src/**/*.d.ts",
        "src/**/index.ts",
        "src/api/types.d.ts",
        "src/types/**",
        "src/app.ts",
        "src/index.ts",
        "src/process/**",
        "src/steamcmd/**",
        "src/rcon/client.ts",
        "src/api/routes.ts",
        "src/api/health.ts",
      ],
      thresholds: {
        statements: 76,
        branches: 68,
        functions: 83,
        lines: 77,
        // 鉴权 / 来源校验 / 上传安全属于安全边界，单独要求更高覆盖。
        "src/util/session-store.ts": securityModuleThreshold,
        "src/util/origin.ts": securityModuleThreshold,
        "src/util/upload-safety.ts": securityModuleThreshold,
        // 设置路由与同步状态判定已有完整用例，防止回退。
        "src/api/routes/settings.ts": { statements: 90, branches: 75, functions: 90, lines: 90 },
        "src/config/sync-state.ts": { statements: 90, branches: 75, functions: 90, lines: 90 },
      },
    },
  },
});
