import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appSource = readFileSync(path.join(root, "src", "App.tsx"), "utf8");
const styleSource = readFileSync(path.join(root, "src", "styles.css"), "utf8");

const requiredAppSnippets = [
  'type View = "browse" | "wall" | "add"',
  "brand-wall-button",
  "setView(\"wall\")",
  "const [wallPhotos, setWallPhotos]",
  "const [wallShuffleKey, setWallShuffleKey]",
  "function openPhotoWall",
  "setWallShuffleKey",
  ".photos()",
  "function PhotoWallView",
  "function photoWallSeed",
  "function arrangePhotoWallPhotos",
  "shuffleKey",
  "previousPlaceId",
  "photo.place_id !== previousPlaceId",
  "photo-wall",
  "photo-wall-grid",
  "photo-wall-card",
  "photo-wall-viewer",
  "wallPreviewIndex",
  "wallPreviewZoom",
  "setWallPreviewZoom",
  "handleWallPreviewWheel",
  "onWheel={handleWallPreviewWheel}",
  "event.stopPropagation()",
  'document.body.style.overflow = "hidden"',
  "previousBodyOverflow",
  "Math.max(1, Number((value + zoomStep).toFixed(2)))",
  "scale(${wallPreviewZoom})",
  "wallPhotoLocation"
];

for (const snippet of requiredAppSnippets) {
  if (!appSource.includes(snippet)) {
    throw new Error(`Photo wall is missing app snippet: ${snippet}`);
  }
}

const requiredCssSnippets = [
  ".brand-wall-button",
  ".photo-wall",
  ".photo-wall-hero",
  ".photo-wall-grid",
  ".photo-wall-card",
  ".photo-wall-viewer",
  ".photo-wall-viewer-panel img.zoomed",
  "column-count",
  "--tilt"
];

for (const snippet of requiredCssSnippets) {
  if (!styleSource.includes(snippet)) {
    throw new Error(`Photo wall is missing CSS snippet: ${snippet}`);
  }
}

if (!styleSource.includes("column-count: 6")) {
  throw new Error("Photo wall desktop layout should use more columns for smaller cards.");
}

if (!styleSource.includes("padding: 6px 6px 9px") || !styleSource.includes("margin: 0 0 var(--space-4)")) {
  throw new Error("Photo wall cards should be more compact.");
}

console.log("photo wall checks passed");
