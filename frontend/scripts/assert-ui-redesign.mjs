import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const appSource = readFileSync(join(root, "src", "App.tsx"), "utf8");
const styleSource = readFileSync(join(root, "src", "styles.css"), "utf8");
const cityFormSource = appSource.slice(
  appSource.indexOf("function CreateCityForm"),
  appSource.indexOf("function CreatePlaceForm")
);
const uploadFormSource = appSource.slice(appSource.indexOf("function UploadForm"));

const requiredTokens = [
  "--color-primary",
  "--color-accent",
  "--surface-panel",
  "--shadow-panel",
  "--radius-card",
  "--space-4"
];

const checks = [
  {
    ok: requiredTokens.every((token) => styleSource.includes(token)),
    message: "UI should use a tokenized design system"
  },
  {
    ok:
      appSource.includes("brand-lockup") &&
      appSource.includes("brand-wordmark") &&
      !appSource.includes("brand-mark") &&
      !styleSource.includes(".brand-mark"),
    message: "top navigation should use a horizontal bilingual wordmark without the separate light mark"
  },
  {
    ok:
      styleSource.includes(".brand-wordmark span,") &&
      styleSource.includes(".brand-wordmark strong") &&
      styleSource.includes("font-size: clamp(22px, 2.4vw, 30px)"),
    message: "English and Chinese brand text should share the same font size"
  },
  {
    ok: appSource.includes("sidebar-panel") && appSource.includes("place-list-heading"),
    message: "browse sidebar should be organized into designed panels"
  },
  {
    ok:
      appSource.includes("editingPlace") &&
      appSource.includes("place-card-actions") &&
      appSource.includes("edit-place") &&
      appSource.includes("delete-place") &&
      styleSource.includes(".place-card-actions") &&
      styleSource.includes(".edit-place"),
    message: "place cards should split the action column into edit and delete actions"
  },
  {
    ok:
      appSource.includes("api.updatePlace") &&
      appSource.includes("place-edit-modal") &&
      appSource.includes("地点备注"),
    message: "place notes and names should be editable"
  },
  {
    ok: !cityFormSource.includes("description") && !cityFormSource.includes("备注"),
    message: "city creation should not expose a city note field"
  },
  {
    ok:
      !uploadFormSource.includes('form.append("description"') &&
      !uploadFormSource.includes('name="description"') &&
      !uploadFormSource.includes("照片备注"),
    message: "photo upload should not expose or submit a photo note field"
  },
  {
    ok:
      styleSource.includes("--place-card-height: 76px") &&
      styleSource.includes("--browse-layout-height: max(") &&
      styleSource.includes("calc(100dvh - 130px)") &&
      styleSource.includes("--place-list-offset:") &&
      styleSource.includes("max-height: calc(var(--browse-layout-height) - var(--place-list-offset))") &&
      styleSource.includes("overflow-y: auto"),
    message: "place list height should adapt to the viewport and scroll inside the list when there are more places"
  },
  {
    ok:
      styleSource.includes("height: var(--browse-layout-height)") &&
      !styleSource.includes("--browse-map-height: 1008px") &&
      !styleSource.includes("--visible-place-cards: 10") &&
      !styleSource.includes("max-height: 832px"),
    message: "desktop map should use the same responsive layout height as the sidebar"
  },
  {
    ok: styleSource.includes(":focus-visible"),
    message: "UI should provide visible keyboard focus states"
  },
  {
    ok: styleSource.includes("@media (prefers-reduced-motion: reduce)"),
    message: "UI should respect reduced-motion preferences"
  },
  {
    ok: styleSource.includes("min-height: 44px"),
    message: "interactive controls should meet minimum touch target size"
  },
  {
    ok: styleSource.includes(".nav-button") && styleSource.includes(".field"),
    message: "navigation and form controls should have explicit styled components"
  }
];

const failures = checks.filter((check) => !check.ok);

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`- ${failure.message}`);
  }
  process.exit(1);
}

console.log("ui redesign checks passed");
