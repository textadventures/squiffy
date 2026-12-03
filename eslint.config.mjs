// @ts-check

import eslint from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
import { includeIgnoreFile } from "@eslint/compat";
import { fileURLToPath } from "node:url";

const gitignorePath = fileURLToPath(new URL(".gitignore", import.meta.url));

export default defineConfig([
    {
        rules: {
            quotes: ["error", "double", { avoidEscape: true }],
            "object-curly-spacing": ["error", "always"],
            "no-extra-semi": "error",
            "semi": ["error", "always"]
        },
    },
    {
        files: ["eslint.config.*"],
        languageOptions: {
            globals: {
                URL: "readonly",
            },
        },
    },
    {
        // The desktop app's and VS Code extension's build scripts, and the site's style check, run in Node
        files: ["desktop/scripts/**", "vscode/esbuild.mjs", "site/scripts/*.mjs"],
        languageOptions: {
            globals: {
                URL: "readonly",
                console: "readonly",
                process: "readonly",
                require: "readonly",
                module: "writable",
            },
        },
    },
    includeIgnoreFile(gitignorePath, "Imported .gitignore patterns"),
    globalIgnores(["**/.astro/**", "**/.svelte-kit/**", "app/build/**", "player/build/**", "examples/**", "compiler/test/fixtures/**", "site/src/samples/**"]),
    eslint.configs.recommended,
    tseslint.configs.recommended,
    {
        rules: {
            "@typescript-eslint/no-explicit-any": "off",
        },
    },
    {
        // electron-builder loads its hooks as CommonJS
        files: ["**/*.cjs"],
        rules: {
            "@typescript-eslint/no-require-imports": "off",
        },
    },
]);