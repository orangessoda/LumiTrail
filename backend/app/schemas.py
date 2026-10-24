from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class CityBase(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    slug: str | None = Field(default=None, max_length=160)
    province: str | None = Field(default=None, max_length=128)
    description: str | None = None
    center_lat: float | None = None
    center_lng: float | None = None
    visited_at: datetime | None = None


class CityCreate(CityBase):
    pass


class CityRead(CityBase):
    id: int
    slug: str
    cover_photo_id: int | None = None
    created_at: datetime
    updated_at: datetime
    created_by_invite_id: int | None = None

    model_config = ConfigDict(from_attributes=True)


class PlaceBase(BaseModel):
    city_id: int
    name: str = Field(min_length=1, max_length=128)
    slug: str | None = Field(default=None, max_length=180)
    place_type: str | None = Field(default=None, max_length=64)
    lat: float | None = None
    lng: float | None = None
    description: str | None = None


class PlaceCreate(PlaceBase):
    pass


class PlaceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    lat: float | None = None
    lng: float | None = None
    description: str | None = None


class PlaceRead(PlaceBase):
    id: int
    slug: str
    cover_photo_id: int | None = None
    first_shot_at: datetime | None = None
    last_shot_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    created_by_invite_id: int | None = None

    model_config = ConfigDict(from_attributes=True)


class PhotoRead(BaseModel):
    id: int
    city_id: int
    place_id: int
    filename: str
    description: str | None = None
    shot_at: datetime
    thumb_url: str
    medium_url: str
    width: int | None = None
    height: int | None = None
    sort_order: int = 0
    is_favorite: bool
    created_by_invite_id: int | None = None

    model_config = ConfigDict(from_attributes=True)


class PhotoOrderUpdate(BaseModel):
    place_id: int
    photo_ids: list[int] = Field(min_length=1)


class GeocodingHit(BaseModel):
    lat: float
    lng: float
    label: str
    name: str = ""
    detail: str = ""
    region: str = ""
    address: str = ""
    province: str = ""
    city: str = ""
