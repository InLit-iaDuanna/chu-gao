import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
// postcss is not a direct dependency; borrow Tailwind's copy.
const postcss = createRequire(require.resolve("@tailwindcss/postcss"))(
  "postcss",
) as (plugins: unknown[]) => {
  process: (css: string, opts: { from: undefined }) => Promise<{ css: string }>;
};
const plugin = require("../postcss/old-webview.cjs");

const run = async (css: string) => (await postcss([plugin()]).process(css, { from: undefined })).css;

describe("old WebView fallbacks", () => {
  it("adds a vh fallback before dvh", async () => {
    const out = await run(".a{max-height:calc(100dvh - 32px)}");
    expect(out).toContain("max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px)");
  });
  it("adds a transform fallback for translate", async () => {
    const out = await run(
      ".b{--tw-translate-x:-50%;translate:var(--tw-translate-x) var(--tw-translate-y)}",
    );
    expect(out).toContain("@supports not (translate: 0)");
    expect(out.replace(/\s/g, "")).toContain(
      "transform:translate(var(--tw-translate-x),var(--tw-translate-y))scale(var(--tw-scale-x,1),var(--tw-scale-y,1))",
    );
  });
  it("lowers media range syntax", async () => {
    const out = await run("@media (width >= 40rem){.c{color:red}}@media (width < 40rem){.d{color:red}}");
    expect(out).toContain("@media (min-width: 40rem)");
    expect(out).toContain("@media (max-width: calc(40rem - 0.02px))");
  });
  it("leaves keyframes alone", async () => {
    const out = await run("@keyframes k{from{translate:0 4px}to{translate:0}}");
    expect(out).not.toContain("@supports");
  });
});
