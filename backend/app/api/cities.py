from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models import City
from app.schemas import CityCreate, CityRead
from app.share_identity import creator_invite_id
from app.utils import slugify


router = APIRouter(prefix="/cities", tags=["cities"])


@router.get("", response_model=list[CityRead])
def list_cities(
    db: Session = Depends(get_db),
) -> list[City]:
    return list(db.scalars(select(City).order_by(City.name)))


@router.post("", response_model=CityRead, status_code=status.HTTP_201_CREATED)
def create_city(
    payload: CityCreate,
    db: Session = Depends(get_db),
    invite_id: int | None = Depends(creator_invite_id),
) -> City:
    city_name = payload.name.strip()
    if not city_name:
        raise HTTPException(status_code=400, detail="City name is required")

    existing = db.scalar(select(City).where(City.name == city_name))
    if existing:
        raise HTTPException(status_code=409, detail="城市已存在")

    city_slug = payload.slug or slugify(city_name)
    existing_slug = db.scalar(select(City).where(City.slug == city_slug))
    if existing_slug:
        raise HTTPException(status_code=409, detail="城市已存在")

    city = City(
        name=city_name,
        slug=city_slug,
        province=payload.province.strip() if payload.province else None,
        description=payload.description,
        center_lat=payload.center_lat,
        center_lng=payload.center_lng,
        visited_at=payload.visited_at,
        created_by_invite_id=invite_id,
    )
    db.add(city)
    db.commit()
    db.refresh(city)
    return city


@router.get("/{city_id}", response_model=CityRead)
def get_city(
    city_id: int,
    db: Session = Depends(get_db),
) -> City:
    city = db.get(City, city_id)
    if not city:
        raise HTTPException(status_code=404, detail="City not found")
    return city
