// ESLint flat config。目标是拦截真实缺陷并保持 Google 风格的关键约定
// （全等、const/let、控制语句花括号），不引入大规模格式化改动。
import globals from "globals";
import tseslint from "typescript-eslint";
import pluginVue from "eslint-plugin-vue";

const sharedRules = {
  eqeqeq: ["error", "always", { null: "ignore" }],
  "no-var": "error",
  "prefer-const": "error",
  // Google 风格：控制语句须有花括号；单行 `if (x) return;` 允许。
  curly: ["error", "multi-line"],
  "no-throw-literal": "error",
  "no-eval": "error",
  "no-implied-eval": "error",
  "@typescript-eslint/no-unused-vars": [
    "error",
    {
      args: "none",
      varsIgnorePattern: "^_",
      caughtErrors: "none",
      ignoreRestSiblings: true,
    },
  ],
  // 渐进收紧：现存代码在边界处大量使用 any/断言，先告警不阻断。
  "@typescript-eslint/no-explicit-any": "warn",
  "@typescript-eslint/no-non-null-assertion": "off",
  "@typescript-eslint/no-empty-object-type": "off",
  "@typescript-eslint/no-unused-expressions": "error",
};

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/dist-electron/**",
      "**/dist-stub/**",
      "**/node_modules/**",
      "**/coverage/**",
      "**/test-results/**",
      "**/playwright-report/**",
      ".tmpbuild/**",
      ".tmp-build/**",
      ".a3st-*/**",
      "artifacts/**",
      "apps/desktop/electron-resources/**",
      "apps/mobile/www/**",
      "apps/mobile/android/**",
      "packages/web/components.d.ts",
      "packages/web/auto-imports.d.ts",
      "DestinyServerMonitoring/**",
      "design-preview/**",
      "mod/**",
      "docs/**",
      "skills/**",
    ],
  },
  {
    files: ["**/*.{ts,mts,cts}"],
    extends: [...tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
    rules: sharedRules,
  },
  {
    // 历史遗留：受保护维护模块大量使用 `for (...) if (...) {` 的单行嵌套写法，
    // 自动加花括号会产生难以审阅的 `{if (...) {` 排版。待该目录整体重排后删除此豁免。
    files: ["packages/service/src/maintenance/**/*.ts"],
    rules: { curly: "off" },
  },
  {
    files: ["packages/web/**/*.ts", "apps/mobile/**/*.ts"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ["**/*.vue"],
    extends: [...tseslint.configs.recommended, ...pluginVue.configs["flat/essential"]],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { parser: tseslint.parser },
    },
    rules: {
      ...sharedRules,
      // 与 Element Plus 单词组件名（如 el-card 之外的自有组件）及现有命名保持兼容。
      "vue/multi-word-component-names": "off",
    },
  },
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error",
      curly: ["error", "multi-line"],
    },
  },
);
