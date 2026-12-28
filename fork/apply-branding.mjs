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

// CI pipes the previous fork-latest title (empty for the first release) after aligning packages.
const previousTitle = process.stdin.isTTY ? "" : readFileSync(0, "utf8").trim();
const { version } = JSON.parse(readFileSync(join(root, "apps/desktop/package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`Expected a stable upstream version, got ${version}`);
}
const previous = /^Tsui Code (\d+\.\d+\.\d+)(?:-tsui\.(\d{3}))? \([a-f0-9]+\)$/.exec(previousTitle);
if (previousTitle && !previous) {
  throw new Error(`Unrecognized fork-latest title: ${previousTitle}`);
}
const next = previous?.[1] === version ? Number(previous[2] ?? 0) + 1 : 1;
if (next > 999) {
  throw new Error(`All three-digit Tsui build numbers for ${version} have been used`);
}
// Padded numeric prerelease identifiers are invalid SemVer. Keep the protocol version unchanged.
const displayVersion = `${version}-tsui.${String(next).padStart(3, "0")}`;

const replacements = [
  ["apps/desktop/package.json", '"productName": "T3 Code (Beta)"', '"productName": "Tsui Code"'],
  [
    "scripts/build-desktop-artifact.ts",
    'artifactName: "T3-Code-${version}-${arch}.${ext}"',
    `artifactName: "Tsui-Code-${displayVersion}-\${arch}.\${ext}"`,
  ],
  [
    "apps/desktop/src/app/DesktopAppIdentity.ts",
    "applicationVersion: environment.appVersion,",
    `applicationVersion: "${displayVersion}",`,
  ],
  [
    "apps/web/src/components/settings/AboutVersionTitle.tsx",
    'import { APP_VERSION } from "../../branding";',
    `const APP_VERSION = "${displayVersion}";`,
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
    <svg {...props} viewBox="80 28 442 541" xmlns="http://www.w3.org/2000/svg">
      <g fill="none" stroke="currentColor" strokeWidth="38" strokeLinejoin="round" strokeLinecap="round">
        <path d="M498 52H121L103 143H181C230 143 247 168 237 218L219 302" />
        <path d="M292 267L238 545C179 542 140 497 140 436C140 356 208 297 292 267Z" />
        <path fill="#ffb408" d="M292 267C308 174 383 124 492 150C475 221 389 264 292 267Z" />
      </g>
      <path fill="#09090a" d="M395 164Q354 193 395 222Q435 193 395 164Z" />
    </svg>
  );
}
`,
);

console.log(`display_version=${displayVersion}`);
