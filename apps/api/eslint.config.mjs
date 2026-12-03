import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const apiDirectory = dirname(fileURLToPath(import.meta.url));
const compat = new FlatCompat({ baseDirectory: resolve(apiDirectory, "../web") });

export default [...compat.extends("next/core-web-vitals", "next/typescript")];
