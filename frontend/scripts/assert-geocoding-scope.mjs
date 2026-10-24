import { createServer } from "vite";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const requestedUrls = [];
const cache = new Map();

globalThis.window = {
  localStorage: {
    getItem: (key) => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, value)
  }
};

globalThis.fetch = async (url) => {
  requestedUrls.push(String(url));
  return {
    ok: true,
    json: async () => ({
      lat: 31.9795,
      lng: 118.7702,
      label: "雨花万象天地, 雨花台区, 南京市, 江苏省"
    })
  };
};

const server = await createServer({
  root,
  logLevel: "error",
  server: { middlewareMode: true }
});

try {
  const { geocodeLocation } = await server.ssrLoadModule("/src/geocoding.ts");
  const hit = await geocodeLocation({
    city: "南京市",
    province: "江苏省",
    query: "南京的雨花万象"
  });

  const firstUrl = requestedUrls[0] ? new URL(requestedUrls[0], "http://127.0.0.1:42173") : null;

  const checks = [
    {
      ok: firstUrl?.pathname === "/api/geocoding/search",
      message: "frontend geocoding should call the backend proxy"
    },
    {
      ok: firstUrl?.searchParams.get("query") === "南京的雨花万象",
      message: "backend proxy request should include the search query"
    },
    {
      ok:
        firstUrl?.searchParams.get("city") === "南京市" &&
        firstUrl?.searchParams.get("province") === "江苏省",
      message: "backend proxy request should keep current city and province in scope"
    },
    {
      ok: hit.label.includes("南京市") && hit.label.includes("江苏省"),
      message: "geocoding should return the backend scoped hit"
    },
    {
      ok: hit.lat === 31.9795 && hit.lng === 118.7702,
      message: "geocoding should return the matching Nanjing coordinates"
    }
  ];

  const failures = checks.filter((check) => !check.ok);
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`- ${failure.message}`);
    }
    process.exit(1);
  }

  console.log("geocoding scope checks passed");
} finally {
  await server.close();
}
