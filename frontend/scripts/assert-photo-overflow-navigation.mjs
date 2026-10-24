import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appSource = readFileSync(path.join(root, "src", "App.tsx"), "utf8");
const styleSource = readFileSync(path.join(root, "src", "styles.css"), "utf8");
const apiSource = readFileSync(path.join(root, "src", "api.ts"), "utf8");
const popoverPhotosIndex = appSource.indexOf("visiblePopoverPhotos.map");
const popoverPhotosEnd = appSource.indexOf("{selectedPlacePhotos.length > 0 &&", popoverPhotosIndex);
const popoverPhotoBlock =
  popoverPhotosIndex === -1 || popoverPhotosEnd === -1
    ? ""
    : appSource.slice(popoverPhotosIndex, popoverPhotosEnd);

const requiredAppSnippets = [
  "const POPOVER_COLLAPSED_PHOTO_COUNT = 5",
  "type PhotoPreviewState",
  "type FilmScreenState",
  "filmScreenState",
  "openPlaceFilmScreen",
  "initialPhotoId?: number",
  "activeFilmFrameRef",
  "scrollIntoView({ block: \"nearest\", inline: \"center\" })",
  "visiblePopoverPhotos",
  "remainingPopoverPhotoCount",
  "filmScreenTriggerLabel",
  "remainingPopoverPhotoCount > 0 ? `+${remainingPopoverPhotoCount}` : \"+\"",
  "{filmScreenTriggerLabel}",
  "onOpenFilmScreen(selectedPlace, selectedPlaceCity, selectedPlacePhotos)",
  "onOpenFilmScreen(selectedPlace, selectedPlaceCity, selectedPlacePhotos, photo.id)",
  "film-screen",
  "film-strip",
  "film-perforation",
  "openPlacePhotoPreview",
  "previewZoom",
  "previewPan",
  "filmZoom",
  "filmPan",
  "handlePreviewWheel",
  "handlePreviewDragStart",
  "handlePreviewDragMove",
  "handlePreviewDragEnd",
  "handleFilmStageWheel",
  "handleFilmDragStart",
  "handleFilmDragMove",
  "handleFilmDragEnd",
  "scale(${previewZoom})",
  "translate(${previewPan.x}px, ${previewPan.y}px)",
  "scale(${filmZoom})",
  "translate(${filmPan.x}px, ${filmPan.y}px)",
  "onPointerDown={handlePreviewDragStart}",
  "onWheel={handleFilmStageWheel}",
  "onPointerDown={handleFilmDragStart}",
  "film-stage-delete",
  "deleteFilmPhoto(selectedFilmPhoto)",
  "handleFilmFramesWheel",
  "draggingPhotoId",
  "handleFilmFrameDragStart",
  "handleFilmFrameDrop",
  "api.reorderPhotos",
  "draggable",
  "onDragStart={(event) => handleFilmFrameDragStart(event, photo.id)}",
  "onDrop={(event) => handleFilmFrameDrop(event, photo.id)}",
  "onWheel={handleFilmFramesWheel}",
  "handlePreviousPreviewPointer",
  "handleNextPreviewPointer",
  "handlePreviousFilmPointer",
  "handleNextFilmPointer",
  "showPreviousPreviewPhoto",
  "showNextPreviewPhoto",
  "onPointerDown={handlePreviousFilmPointer}",
  "onPointerDown={handleNextFilmPointer}",
  "预览上一张照片",
  "预览下一张照片"
];

for (const snippet of requiredAppSnippets) {
  if (!appSource.includes(snippet)) {
    throw new Error(`Photo overflow navigation is missing app snippet: ${snippet}`);
  }
}

if (!popoverPhotoBlock.includes("onOpenFilmScreen(selectedPlace, selectedPlaceCity, selectedPlacePhotos, photo.id)")) {
  throw new Error("Popover photo thumbnails should open the film screen at the clicked photo");
}

if (popoverPhotoBlock.includes("onPreviewPhoto(")) {
  throw new Error("Popover photo thumbnails should not open the single-photo preview directly");
}

if (appSource.includes("film-stage-zoom") || appSource.includes("点击放大查看")) {
  throw new Error("Film screen should zoom directly in place instead of showing an enlarge button");
}

if (appSource.includes("openPlacePhotoPreview(filmScreenState.photos")) {
  throw new Error("Film screen should not open the separate photo preview");
}

if (appSource.includes("Math.max(0.5")) {
  throw new Error("Photo zoom should not shrink below the normal display size");
}

const minimumNormalZoomOccurrences = appSource.match(/Math\.max\(1,\s*Number\(\(value \+ zoomStep\)\.toFixed\(2\)\)\)/g) ?? [];
if (minimumNormalZoomOccurrences.length < 2) {
  throw new Error("Film screen and single-photo preview should both clamp minimum zoom to 1");
}

const requiredCssSnippets = [
  ".place-photo-more",
  ".film-screen",
  ".film-screen-panel",
  ".film-strip",
  ".film-perforation",
  ".film-frame",
  ".film-stage",
  ".film-stage-delete",
  ".film-stage-photo img.zoomed",
  ".photo-preview-viewport",
  ".preview-image",
  ".preview-image.zoomed",
  ".preview-nav",
  ".preview-nav.previous",
  ".preview-nav.next",
  "touch-action: manipulation"
];

for (const snippet of requiredCssSnippets) {
  if (!styleSource.includes(snippet)) {
    throw new Error(`Photo overflow navigation is missing CSS snippet: ${snippet}`);
  }
}

function numericPropertyFor(selector, property) {
  const selectorIndex = styleSource.indexOf(selector);
  if (selectorIndex === -1) return null;
  const ruleStart = styleSource.indexOf("{", selectorIndex);
  const ruleEnd = styleSource.indexOf("}", ruleStart);
  const rule = styleSource.slice(ruleStart, ruleEnd);
  const match = rule.match(new RegExp(`${property}:\\s*(\\d+)px`));
  return match ? Number(match[1]) : null;
}

if ((numericPropertyFor(".film-stage-nav", "width") ?? 0) < 76) {
  throw new Error("Film screen navigation buttons should have a large hit area");
}

if ((numericPropertyFor(".preview-nav", "width") ?? 0) < 86) {
  throw new Error("Single-photo preview navigation buttons should have a large hit area");
}

if (!styleSource.includes("width: min(1360px, 96vw)") || !styleSource.includes("max-height: 96vh")) {
  throw new Error("Film screen panel should be larger than the previous compact overlay");
}

if (!apiSource.includes("reorderPhotos") || !apiSource.includes('method: "PATCH"')) {
  throw new Error("Frontend API should expose photo reordering");
}
