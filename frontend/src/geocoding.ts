import { API_BASE } from "./api";

interface GeocodeLocationInput {
  city?: string;
  province?: string | null;
  query: string;
}

export interface GeocodeHit {
  lat: number;
  lng: number;
  label: string;
  name: string;
  detail: string;
  region: string;
  address: string;
  province: string;
  city: string;
}

export async function geocodeLocations({
  city,
  province,
  query
}: GeocodeLocationInput, firstOnly = false): Promise<GeocodeHit[]> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    throw new Error("请输入要定位的地点");
  }

  const cityName = city?.trim();
  const cacheKey = `lumitrail:geocode:amap:v4:${firstOnly ? "first" : "all"}:${province ?? ""}:${cityName ?? ""}:${normalizedQuery}`;
  const cached = readCachedHits(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({ query: normalizedQuery });
  if (cityName) params.set("city", cityName);
  if (province) params.set("province", province);
  if (firstOnly) params.set("first_only", "true");

  const response = await fetch(`${API_BASE}/api/geocoding/search?${params.toString()}`, {
    headers: {
      Accept: "application/json"
    }
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({ detail: "定位服务暂时不可用" }));
    throw new Error(detail.detail ?? "定位服务暂时不可用");
  }

  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) throw new Error("定位结果无效");
  const hits = payload.filter((value): value is GeocodeHit => {
    if (!value || typeof value !== "object") return false;
    const hit = value as Partial<GeocodeHit>;
    return typeof hit.lat === "number" && Number.isFinite(hit.lat)
      && typeof hit.lng === "number" && Number.isFinite(hit.lng)
      && typeof hit.label === "string";
  });
  if (!hits.length) throw new Error("没有找到这个地点");

  writeCachedHits(cacheKey, hits);
  return hits;
}

export async function geocodeLocation(input: GeocodeLocationInput): Promise<GeocodeHit> {
  const hits = await geocodeLocations(input, true);
  return hits[0];
}

function readCachedHits(key: string): GeocodeHit[] | undefined {
  try {
    const value = window.localStorage.getItem(key);
    if (!value) return undefined;
    const hits: unknown = JSON.parse(value);
    return Array.isArray(hits) && hits.length ? hits as GeocodeHit[] : undefined;
  } catch {
    return undefined;
  }
}

function writeCachedHits(key: string, hits: GeocodeHit[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(hits));
  } catch {
    return;
  }
}
