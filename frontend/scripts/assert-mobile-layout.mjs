import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(path.join(root, "src", "styles.css"), "utf8");
const appSource = readFileSync(path.join(root, "src", "App.tsx"), "utf8");

const requiredSnippets = [
  "@media (max-width: 980px)",
  "--browse-layout-height: max(300px, calc(100dvh - 104px))",
  "grid-template-columns: clamp(132px, 28vw, 220px) minmax(0, 1fr)",
  "max-height: var(--browse-layout-height)",
  "overflow-y: auto",
  "height: var(--browse-layout-height)",
  "@media (max-width: 720px)",
  "grid-template-columns: minmax(0, 1fr) auto",
  "min-height: 46px",
  "font-size: 11px",
  ".film-screen-panel",
  "height: calc(100dvh - 16px)",
  "column-count: 2"
];

for (const snippet of requiredSnippets) {
  if (!css.includes(snippet)) {
    throw new Error(`Mobile layout is missing CSS snippet: ${snippet}`);
  }
}

const phoneBlock = css.slice(css.indexOf("@media (max-width: 720px)"));
if (phoneBlock.includes("grid-auto-flow: column") || phoneBlock.includes("overflow-x: auto")) {
  throw new Error("Phone homepage should keep a vertical place list instead of horizontal place cards.");
}

for (const snippet of [
  "@media (max-width: 980px) and (orientation: portrait)",
  "#root",
  "width: 100vh",
  "height: 100vw",
  "transform: rotate(90deg) translateY(-100%)",
  "transform-origin: top left"
]) {
  if (!css.includes(snippet)) {
    throw new Error(`Forced landscape layout is missing CSS snippet: ${snippet}`);
  }
}

if (appSource.includes("rotate-phone-prompt") || css.includes(".rotate-phone-prompt")) {
  throw new Error("Forced landscape layout should not show a rotate-phone prompt.");
}

for (const snippet of [
  'className="field sidebar-panel city-filter-panel"',
  'className="desktop-city-select"',
  'className="phone-city-select"',
  'className="phone-city-select-menu"',
  "rotatedPlaceListDragRef",
  "handleRotatedPlaceListPointerMove",
  "PHONE_PORTRAIT_QUERY",
  "PHONE_MAP_QUERY",
  "isPhoneMapViewport"
]) {
  if (!appSource.includes(snippet)) {
    throw new Error(`Mobile interaction is missing app snippet: ${snippet}`);
  }
}

const coarsePhoneBlockIndex = css.indexOf("@media (max-width: 980px) and (pointer: coarse)");
if (coarsePhoneBlockIndex === -1) {
  throw new Error("Mobile-only compact styles must be scoped to coarse-pointer phones.");
}

const coarsePhoneBlock = css.slice(coarsePhoneBlockIndex);
for (const snippet of [
  "touch-action: pan-y",
  "-webkit-overflow-scrolling: touch",
  ".city-filter-panel",
  ".desktop-city-select",
  ".phone-city-select",
  ".phone-city-select-menu",
  "white-space: normal",
  "overflow-wrap: anywhere",
  "padding: 4px 6px",
  ".place-photo-popover",
  "width: min(248px, calc(100% - 16px))",
  ".photo-wall-grid",
  "column-count: 5"
]) {
  if (!coarsePhoneBlock.includes(snippet)) {
    throw new Error(`Mobile-only compact layout is missing CSS snippet: ${snippet}`);
  }
}

const portraitPhoneBlockIndex = css.indexOf("@media (max-width: 980px) and (orientation: portrait) and (pointer: coarse)");
if (portraitPhoneBlockIndex === -1) {
  throw new Error("Rotated phone interactions need a portrait coarse-pointer override.");
}

const portraitPhoneBlock = css.slice(portraitPhoneBlockIndex);
for (const snippet of [".place-list", "touch-action: none", ".phone-city-select-menu"]) {
  if (!portraitPhoneBlock.includes(snippet)) {
    throw new Error(`Rotated phone override is missing CSS snippet: ${snippet}`);
  }
}

console.log("mobile layout checks passed");
