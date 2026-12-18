// Fork-only: rebrands the desktop build as "Tsui Code" right before CI packages it, so the
// committed sources stay identical to upstream. TRADEMARK.md requires public builds of forks
// to drop the T3 Code name and icons. Every edit must match exactly once, so an upstream
// change fails the build instead of shipping a half-branded app.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const { copyFileSync, readFileSync, writeFileSync } = NodeFS;
const { dirname, join } = NodePath;

const root = join(dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const branding = join(root, "fork", "branding");

const replacements = [
  ["apps/desktop/package.json", '"productName": "T3 Code (Beta)"', '"productName": "Tsui Code"'],
  [
    "scripts/build-desktop-artifact.ts",
    'artifactName: "T3-Code-${version}-${arch}.${ext}"',
    'artifactName: "Tsui-Code-${version}-${arch}.${ext}"',
  ],
  [
    "apps/desktop/src/app/DesktopEnvironment.ts",
    'const APP_BASE_NAME = "T3 Code";',
    'const APP_BASE_NAME = "Tsui Code";',
  ],
];

for (const [file, from, to] of replacements) {
  const path = join(root, file);
  const source = readFileSync(path, "utf8");
  const count = source.split(from).length - 1;
  if (count !== 1) {
    throw new Error(`${file}: expected 1 match for ${from}, found ${count}`);
  }
  writeFileSync(path, source.replace(from, to));
}

// The official apple-touch icon stays: the app only shows it for the official T3 Code GitHub App.
const icons = [
  ["icon.ico", "assets/prod/t3-black-windows.ico"],
  ["icon.ico", "assets/prod/t3-black-web-favicon.ico"],
  ["icon-1024.png", "assets/prod/black-macos-1024.png"],
  ["icon-1024.png", "assets/prod/black-universal-1024.png"],
  ["icon-16.png", "assets/prod/t3-black-web-favicon-16x16.png"],
  ["icon-32.png", "assets/prod/t3-black-web-favicon-32x32.png"],
  ["icon-192.png", "assets/prod/t3-black-web-icon-192x192.png"],
  ["icon-512.png", "assets/prod/t3-black-web-icon-512x512.png"],
];
for (const [source, target] of icons) {
  copyFileSync(join(branding, source), join(root, target));
}

const wordmarkPath = join(root, "apps/web/src/components/T3Wordmark.tsx");
if (!readFileSync(wordmarkPath, "utf8").includes("export function T3Wordmark(")) {
  throw new Error("T3Wordmark.tsx no longer exports T3Wordmark");
}
writeFileSync(
  wordmarkPath,
  `import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="12 26 104 84" xmlns="http://www.w3.org/2000/svg">
      <path d="M12 26H116L94 48H77L36 110L52 48H34Z" fill="currentColor" />
      <path d="M84 52L106 74L55 108L79 75L73 69Z" fill="currentColor" opacity="0.6" />
    </svg>
  );
}
`,
);

console.log("Applied Tsui Code branding.");
