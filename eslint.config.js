import js from "@eslint/js";
import pluginVue from "eslint-plugin-vue";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules/", ".hutch/", "dist/", "build/", "artifacts/", "test-results/", "playwright-report/", "tests/stubs/", "website/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs["flat/recommended"],
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node, Bun: "readonly" } },
    // `const { a, ...rest } = x` to drop keys is fine.
    rules: { "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }] },
  },
  {
    files: ["**/*.vue"],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
    rules: {
      // Formatting is not lint's job here.
      "vue/max-attributes-per-line": "off",
      "vue/singleline-html-element-content-newline": "off",
      "vue/multiline-html-element-content-newline": "off",
      "vue/html-self-closing": "off",
      "vue/html-indent": "off",
      "vue/html-closing-bracket-newline": "off",
      "vue/first-attribute-linebreak": "off",
      "vue/attributes-order": "off",
      "vue/multi-word-component-names": "off",
      "vue/require-default-prop": "off",
    },
  },
  {
    // Core stays shell-agnostic and never prints anything (profile contents / credentials must not hit stdout).
    files: ["src/core/**/*.ts"],
    ignores: ["src/core/**/*.test.ts"],
    rules: {
      "no-console": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["electrobun", "electrobun/*"], message: "src/core must not depend on Electrobun." },
            { group: ["vue", "@vue/*", "reka-ui", "@vueuse/*"], message: "src/core must not depend on Vue." },
            { group: ["**/ui/**", "**/bun/**"], message: "src/core must not import from the shell or UI." },
          ],
        },
      ],
    },
  },
  {
    files: ["src/bun/**/*.ts"],
    rules: { "no-console": ["error", { allow: ["error"] }] },
  },
);
