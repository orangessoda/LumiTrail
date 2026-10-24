from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models import City, Photo, Place
from app.schemas import PlaceCreate, PlaceRead, PlaceUpdate
from app.share_identity import creator_invite_id
from app.utils import slugify


router = APIRouter(prefix="/places", tags=["places"])


@router.get("", response_model=list[PlaceRead])
def list_places(
    city_id: int | None = None,
    db: Session = Depends(get_db),
) -> list[Place]:
    statement = select(Place).order_by(Place.name)
    if city_id is not None:
        statement = statement.where(Place.city_id == city_id)
    return list(db.scalars(statement))


@router.post("", response_model=PlaceRead, status_code=status.HTTP_201_CREATED)
def create_place(
    payload: PlaceCreate,
    db: Session = Depends(get_db),
    invite_id: int | None = Depends(creator_invite_id),
) -> Place:
    city = db.get(City, payload.city_id)
    if not city:
        raise HTTPException(status_code=404, detail="City not found")

    place = Place(
        city_id=payload.city_id,
        name=payload.name,
        slug=payload.slug or slugify(f"{city.name}-{payload.name}"),
        place_type=payload.place_type,
        lat=payload.lat,
        lng=payload.lng,
        description=payload.description,
        created_by_invite_id=invite_id,
    )
    db.add(place)
    db.commit()
    db.refresh(place)
    return place


@router.get("/{place_id}", response_model=PlaceRead)
def get_place(
    place_id: int,
    db: Session = Depends(get_db),
) -> Place:
    place = db.get(Place, place_id)
    if not place:
        raise HTTPException(status_code=404, detail="Place not found")
    return place


@router.patch("/{place_id}", response_model=PlaceRead)
def update_place(
    place_id: int,
    payload: PlaceUpdate,
    db: Session = Depends(get_db),
) -> Place:
    place = db.get(Place, place_id)
    if not place:
        raise HTTPException(status_code=404, detail="Place not found")

    updates = payload.model_dump(exclude_unset=True)
    if "name" in updates:
        place_name = (updates["name"] or "").strip()
        if not place_name:
            raise HTTPException(status_code=400, detail="地点名不能为空")
        existing = db.scalar(
            select(Place).where(
                Place.city_id == place.city_id,
                Place.name == place_name,
                Place.id != place.id,
            )
        )
        if existing is not None:
            raise HTTPException(status_code=409, detail="地点已存在")
        updates["name"] = place_name
        updates["slug"] = slugify(f"{place.city.name}-{place_name}")

    for key, value in updates.items():
        setattr(place, key, value)

    db.commit()
    db.refresh(place)
    return place


@router.delete("/{place_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_place(
    place_id: int,
    db: Session = Depends(get_db),
) -> None:
    place = db.get(Place, place_id)
    if not place:
        raise HTTPException(status_code=404, detail="Place not found")

    photo_id = db.scalar(select(Photo.id).where(Photo.place_id == place_id).limit(1))
    if photo_id is not None:
        raise HTTPException(status_code=400, detail="请先删除该地点下的照片")

    db.delete(place)
    db.commit()
