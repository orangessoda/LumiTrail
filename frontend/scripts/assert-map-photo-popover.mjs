import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const appSource = readFileSync(join(root, "src", "App.tsx"), "utf8");
const styleSource = readFileSync(join(root, "src", "styles.css"), "utf8");
const apiSource = readFileSync(join(root, "src", "api.ts"), "utf8");

function zIndexFor(selector) {
  const selectorIndex = styleSource.indexOf(selector);
  if (selectorIndex === -1) return null;
  const ruleStart = styleSource.indexOf("{", selectorIndex);
  const ruleEnd = styleSource.indexOf("}", ruleStart);
  const rule = styleSource.slice(ruleStart, ruleEnd);
  const match = rule.match(/z-index:\s*(\d+)/);
  return match ? Number(match[1]) : null;
}

function iconSizeFor(functionName) {
  const functionIndex = appSource.indexOf(`function ${functionName}`);
  if (functionIndex === -1) return null;
  const functionEnd = appSource.indexOf("\n}", functionIndex);
  const block = appSource.slice(functionIndex, functionEnd);
  const match = block.match(/iconSize:\s*\[(\d+),\s*(\d+)\]/);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

function mapOptionValue(optionName) {
  const mapIndex = appSource.indexOf("L.map(mapNodeRef.current");
  if (mapIndex === -1) return null;
  const mapEnd = appSource.indexOf("}).setView", mapIndex);
  const block = appSource.slice(mapIndex, mapEnd);
  const match = block.match(new RegExp(`${optionName}:\\s*(\\d+)`));
  return match ? Number(match[1]) : null;
}

function tileLayerOptionValue(optionName) {
  const layerIndex = appSource.indexOf("L.tileLayer");
  if (layerIndex === -1) return null;
  const layerEnd = appSource.indexOf("}).addTo(map)", layerIndex);
  const block = appSource.slice(layerIndex, layerEnd);
  const match = block.match(new RegExp(`${optionName}:\\s*(\\d+)`));
  return match ? Number(match[1]) : null;
}

const photoPreviewZIndex = zIndexFor(".photo-preview");
const placePopoverZIndex = zIndexFor(".place-photo-popover");
const photoPinIconSize = iconSizeFor("createPhotoPinIcon");
const mapMinZoom = mapOptionValue("minZoom");
const mapMaxZoom = mapOptionValue("maxZoom");
const tileMinZoom = tileLayerOptionValue("minZoom");
const tileMaxZoom = tileLayerOptionValue("maxZoom");

const checks = [
  {
    ok: !appSource.includes('className="photo-grid"'),
    message: "homepage photos should not render as a grid below the map"
  },
  {
    ok: !appSource.includes("const mapPlaces = places.filter"),
    message: "map should receive all visible places instead of only places with stored coordinates"
  },
  {
    ok: appSource.includes("resolvedPlaces"),
    message: "map should resolve visible places into synchronized pin positions"
  },
  {
    ok: !appSource.includes("setSelectedCityId(place.city_id)"),
    message: "selecting a place marker should preserve the current city filter"
  },
  {
    ok:
      appSource.includes("function selectPlace(placeId?: number)") &&
      appSource.includes("!photos.some((photo) => photo.place_id === placeId)") &&
      appSource.includes("refreshRequestIdRef") &&
      appSource.includes("if (requestId !== refreshRequestIdRef.current) return;"),
    message: "reselecting a place should preserve or reload photos and stale requests must not overwrite them"
  },
  {
    ok: appSource.includes("place-photo-popover"),
    message: "map should render a place photo popover"
  },
  {
    ok: appSource.includes("map-photo-pin-icon"),
    message: "map places should use the large pin marker class"
  },
  {
    ok: photoPinIconSize !== null && photoPinIconSize[0] >= 54 && photoPinIconSize[1] >= 66,
    message: "photo pin icon should be large enough to stand out on the map"
  },
  {
    ok: appSource.includes("onClearSelection") && appSource.includes('map.on("click"'),
    message: "clicking blank map space should clear the selected place popover"
  },
  {
    ok: appSource.includes("preserveViewAfterBlankClickRef"),
    message: "clearing a popover from blank map space should preserve the current map view through async refreshes"
  },
  {
    ok: appSource.includes("zoomControl: false"),
    message: "homepage map should hide default zoom controls"
  },
  {
    ok: appSource.includes("webrd0{s}.is.autonavi.com") && !appSource.includes("tile.openstreetmap.org"),
    message: "homepage map tiles should use Amap instead of OpenStreetMap"
  },
  {
    ok:
      mapMinZoom !== null &&
      mapMinZoom === 6 &&
      tileMinZoom === mapMinZoom &&
      mapMaxZoom === 17 &&
      tileMaxZoom === mapMaxZoom &&
      appSource.includes("CHINA_MAP_BOUNDS") &&
      appSource.includes("maxBoundsViscosity: 1"),
    message: "Amap should keep low zoom usable and clamp max zoom below the blank high-zoom tier"
  },
  {
    ok:
      appSource.includes("PHONE_MAP_QUERY") &&
      appSource.includes("isPhoneMapViewport") &&
      appSource.includes("PHONE_PORTRAIT_QUERY") &&
      appSource.includes("installRotatedPhoneMapPan") &&
      appSource.includes("map.panBy") &&
      appSource.includes("map.setMaxBounds(undefined)") &&
      appSource.includes("map.setMaxBounds(CHINA_MAP_BOUNDS)"),
    message: "phone maps should pan freely while desktop maps keep the existing China bounds"
  },
  {
    ok: styleSource.includes(".place-photo-popover"),
    message: "popover styles should exist"
  },
  {
    ok: styleSource.includes(".map-photo-pin-icon"),
    message: "large pin marker styles should exist"
  },
  {
    ok: apiSource.includes("deletePhoto") && apiSource.includes('method: "DELETE"'),
    message: "frontend API should expose photo deletion"
  },
  {
    ok: appSource.includes("canDeletePhotos") && appSource.includes("delete-photo"),
    message: "photo lightbox should render a delete action"
  },
  {
    ok: appSource.includes("confirm("),
    message: "photo deletion should require confirmation"
  },
  {
    ok: apiSource.includes("deletePlace") && apiSource.includes("`/api/places/${placeId}`"),
    message: "frontend API should expose place deletion"
  },
  {
    ok: appSource.includes("api.deletePlace") && appSource.includes("delete-place"),
    message: "homepage place cards should render a place delete action"
  },
  {
    ok: appSource.includes("确定删除地点"),
    message: "place deletion should require confirmation"
  },
  {
    ok: appSource.includes("canDeletePlaces") && appSource.includes("delete-place"),
    message: "place deletion should be available from homepage place cards"
  },
  {
    ok: !appSource.includes('className="add-list"'),
    message: "place creation panel should not carry the place deletion list"
  },
  {
    ok:
      photoPreviewZIndex !== null &&
      placePopoverZIndex !== null &&
      photoPreviewZIndex > placePopoverZIndex,
    message: "photo preview lightbox should appear above the map photo popover"
  }
];

const failures = checks.filter((check) => !check.ok);

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`- ${failure.message}`);
  }
  process.exit(1);
}

console.log("map photo popover checks passed");
