import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appSource = readFileSync(path.join(root, "src", "App.tsx"), "utf8");
const fileInput = appSource.match(/<input\s+name="files"[\s\S]*?\/>/)?.[0] ?? "";

if (!fileInput) {
  throw new Error("Upload file input was not found.");
}

const accept = fileInput.match(/accept="([^"]+)"/)?.[1] ?? "";
const requiredExtensions = [
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".heic",
  ".heif",
  ".nef",
  ".raw",
  ".dng",
  ".arw",
  ".cr2",
  ".cr3",
  ".raf",
  ".orf",
  ".rw2"
];

for (const extension of requiredExtensions) {
  if (!accept.toLowerCase().split(",").map((item) => item.trim()).includes(extension)) {
    throw new Error(`Upload file input is missing ${extension} in accept.`);
  }
}
