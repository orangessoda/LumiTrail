from datetime import date, datetime, time
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models import City, Photo, Place
from app.schemas import PhotoOrderUpdate, PhotoRead
from app.share_identity import creator_invite_id
from app.services.images import (
    ImageProcessingError,
    extract_exif_taken_at,
    media_url,
    save_photo_variants,
)


router = APIRouter(prefix="/photos", tags=["photos"])


def read_photo(photo: Photo) -> PhotoRead:
    return PhotoRead(
        id=photo.id,
        city_id=photo.city_id,
        place_id=photo.place_id,
        filename=photo.filename,
        description=photo.description,
        shot_at=photo.shot_at,
        thumb_url=media_url(photo.thumb_path),
        medium_url=media_url(photo.medium_path),
        width=photo.width,
        height=photo.height,
        sort_order=photo.sort_order,
        is_favorite=photo.is_favorite,
        created_by_invite_id=photo.created_by_invite_id,
    )


def get_upload_city(db: Session, city_id: int | None) -> City:
    if city_id is None:
        raise HTTPException(status_code=400, detail="请选择已有城市")

    city = db.get(City, city_id)
    if not city:
        raise HTTPException(status_code=404, detail="城市不存在")
    return city


def get_upload_place(db: Session, city: City, place_id: int | None) -> Place:
    if place_id is None:
        raise HTTPException(status_code=400, detail="请选择已有地点")

    place = db.get(Place, place_id)
    if not place:
        raise HTTPException(status_code=404, detail="地点不存在")
    if place.city_id != city.id:
        raise HTTPException(status_code=400, detail="地点不属于所选城市")
    return place


@router.get("", response_model=list[PhotoRead])
def list_photos(
    city_id: int | None = None,
    place_id: int | None = None,
    db: Session = Depends(get_db),
) -> list[PhotoRead]:
    statement = select(Photo).order_by(Photo.sort_order.asc(), Photo.shot_at.desc(), Photo.created_at.desc())
    if city_id is not None:
        statement = statement.where(Photo.city_id == city_id)
    if place_id is not None:
        statement = statement.where(Photo.place_id == place_id)
    return [read_photo(photo) for photo in db.scalars(statement)]


@router.post("/upload", response_model=list[PhotoRead], status_code=status.HTTP_201_CREATED)
async def upload_photos(
    files: list[UploadFile] = File(...),
    city_id: int | None = Form(default=None),
    place_id: int | None = Form(default=None),
    shot_at: date | None = Form(default=None),
    description: str | None = Form(default=None),
    db: Session = Depends(get_db),
    invite_id: int | None = Depends(creator_invite_id),
) -> list[PhotoRead]:
    if not files:
        raise HTTPException(status_code=400, detail="At least one photo is required")

    city = get_upload_city(db, city_id)
    place = get_upload_place(db, city, place_id)

    file_payloads: list[tuple[UploadFile, bytes]] = []
    exif_shot_at = None
    for upload in files:
        image_bytes = await upload.read()
        if not image_bytes:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")
        file_payloads.append((upload, image_bytes))
        if exif_shot_at is None:
            exif_shot_at = extract_exif_taken_at(image_bytes)

    batch_shot_at = datetime.combine(shot_at, time.min) if shot_at else exif_shot_at
    if batch_shot_at is None:
        raise HTTPException(
            status_code=400,
            detail="请选择拍摄日期",
        )

    created: list[Photo] = []
    try:
        next_sort_order = (
            db.scalar(select(func.max(Photo.sort_order)).where(Photo.place_id == place.id)) or 0
        ) + 1
        for upload, image_bytes in file_payloads:
            variants = save_photo_variants(image_bytes, upload.filename or "photo.jpg")
            photo = Photo(
                city_id=city.id,
                place_id=place.id,
                original_path=str(variants["original_path"]),
                medium_path=str(variants["medium_path"]),
                thumb_path=str(variants["thumb_path"]),
                filename=upload.filename or "photo.jpg",
                description=description,
                shot_at=batch_shot_at,
                width=int(variants["width"]),
                height=int(variants["height"]),
                file_size=int(variants["file_size"]),
                sort_order=next_sort_order,
                created_by_invite_id=invite_id,
            )
            db.add(photo)
            created.append(photo)
            next_sort_order += 1

        if place.first_shot_at is None or batch_shot_at < place.first_shot_at:
            place.first_shot_at = batch_shot_at
        if place.last_shot_at is None or batch_shot_at > place.last_shot_at:
            place.last_shot_at = batch_shot_at

        db.commit()
    except ImageProcessingError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    for photo in created:
        db.refresh(photo)
    return [read_photo(photo) for photo in created]


@router.patch("/order", response_model=list[PhotoRead])
def reorder_photos(
    payload: PhotoOrderUpdate,
    db: Session = Depends(get_db),
) -> list[PhotoRead]:
    place = db.get(Place, payload.place_id)
    if not place:
        raise HTTPException(status_code=404, detail="地点不存在")

    unique_photo_ids = list(dict.fromkeys(payload.photo_ids))
    photos = list(db.scalars(select(Photo).where(Photo.id.in_(unique_photo_ids))))
    if len(photos) != len(unique_photo_ids) or any(photo.place_id != payload.place_id for photo in photos):
        raise HTTPException(status_code=400, detail="只能重排同一地点下的照片")

    photo_by_id = {photo.id: photo for photo in photos}
    for index, photo_id in enumerate(unique_photo_ids):
        photo_by_id[photo_id].sort_order = index

    db.commit()
    ordered_photos = [
        db.scalar(select(Photo).where(Photo.id == photo_id))
        for photo_id in unique_photo_ids
    ]
    return [read_photo(photo) for photo in ordered_photos if photo is not None]


@router.get("/{photo_id}", response_model=PhotoRead)
def get_photo(
    photo_id: int,
    db: Session = Depends(get_db),
) -> PhotoRead:
    photo = db.get(Photo, photo_id)
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")
    return read_photo(photo)


@router.delete("/{photo_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_photo(
    photo_id: int,
    db: Session = Depends(get_db),
) -> None:
    photo = db.get(Photo, photo_id)
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")

    file_paths = [photo.original_path, photo.medium_path, photo.thumb_path]
    db.delete(photo)
    db.commit()

    for file_path in file_paths:
        Path(file_path).unlink(missing_ok=True)
