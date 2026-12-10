// Lint for the repository: the recommended rules of ESLint and typescript-eslint
// on the packages, the scripts, the tests and the demo. Formatting is
// Prettier's job (npm run format); this is about mistakes.
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/.next/**",
      "website/.vitepress/dist/**",
      "website/.vitepress/cache/**",
      "examples/**",
      "**/*.d.ts",
      ".stryker-tmp/**",
      "reports/**",
      "**/test-results/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      // The library's generic constraints need `any` (Flow<any, any> holds any
      // flow); an implicit any is still an error under strict in tsconfig.
      "@typescript-eslint/no-explicit-any": "off",
      // A leading underscore marks a parameter kept for its position or type.
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
    },
  },
);
