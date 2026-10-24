from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Query, status

from app.core.config import get_settings
from app.schemas import GeocodingHit


router = APIRouter(prefix="/geocoding", tags=["geocoding"])


@router.get("/search", response_model=list[GeocodingHit])
def search_place(
    query: str = Query(min_length=1, max_length=128),
    city: str | None = Query(default=None, max_length=128),
    province: str | None = Query(default=None, max_length=128),
    first_only: bool = False,
) -> list[GeocodingHit]:
    settings = get_settings()
    if not settings.amap_web_service_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="请先配置高德地图 Key",
        )

    params = {
        "key": settings.amap_web_service_key,
        "keywords": query.strip(),
        "citylimit": "false",
        "offset": "25",
        "extensions": "base",
    }
    scopes = ([(city or province or "", 1)] if first_only
              else [(city or province, 2), ("", 4)] if city or province else [("", 4)])

    hits: list[GeocodingHit] = []
    seen: set[tuple[str, float, float]] = set()
    try:
        with httpx.Client(timeout=8) as client:
            for search_city, max_pages in scopes:
                for page in range(1, max_pages + 1):
                    try:
                        response = client.get(settings.amap_place_search_url, params={**params, "city": search_city, "page": str(page)})
                        response.raise_for_status()
                    except httpx.HTTPError:
                        if hits:
                            break
                        raise
                    payload = response.json()
                    if payload.get("status") != "1":
                        if hits:
                            break
                        raise HTTPException(status_code=502, detail=payload.get("info") or "高德定位服务返回失败")
                    pois = payload.get("pois") or []
                    for poi in pois:
                        hit = read_amap_poi(poi)
                        if hit is None:
                            continue
                        identity = (hit.name, round(hit.lat, 6), round(hit.lng, 6))
                        if identity not in seen:
                            seen.add(identity)
                            hits.append(hit)
                    if len(pois) < 25:
                        break
    except httpx.HTTPError as exc:
        if not hits:
            raise HTTPException(status_code=502, detail="高德定位服务暂时不可用") from exc

    if hits:
        keyword = query.strip().casefold()
        ordered = sorted(hits, key=lambda hit: (hit.name.casefold() != keyword, hit.name.casefold().find(keyword) < 0))
        return ordered[:1] if first_only else ordered

    raise HTTPException(status_code=404, detail="没有找到这个地点")


def read_amap_poi(poi: dict[str, Any]) -> GeocodingHit | None:
    location = poi.get("location")
    if not isinstance(location, str) or "," not in location:
        return None

    lng_text, lat_text = location.split(",", 1)
    try:
        lng = float(lng_text)
        lat = float(lat_text)
    except ValueError:
        return None

    name = poi.get("name") if isinstance(poi.get("name"), str) else "高德定位结果"
    region_parts: list[str] = []
    for value in (poi.get("pname"), poi.get("cityname"), poi.get("adname")):
        if isinstance(value, str) and value.strip() and value.strip() not in region_parts:
            region_parts.append(value.strip())
    region = " · ".join(region_parts)
    address_value = poi.get("address")
    address = address_value.strip() if isinstance(address_value, str) else ""
    detail = " · ".join(part for part in (region, address) if part)
    province_value = poi.get("pname")
    city_value = poi.get("cityname")
    province_name = province_value.strip() if isinstance(province_value, str) else ""
    city_name = city_value.strip() if isinstance(city_value, str) else ""
    if not city_name and province_name.endswith("市"):
        city_name = province_name
    return GeocodingHit(
        lat=lat, lng=lng, name=name, region=region, address=address,
        province=province_name, city=city_name,
        detail=detail, label=f"{name} · {detail}" if detail else name,
    )
