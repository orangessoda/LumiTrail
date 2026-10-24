from datetime import datetime

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import declarative_base, relationship


Base = declarative_base()


class TimestampMixin:
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at = Column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False
    )


class City(TimestampMixin, Base):
    __tablename__ = "cities"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(128), unique=True, nullable=False)
    slug = Column(String(160), unique=True, index=True, nullable=False)
    province = Column(String(128), nullable=True)
    admin_code = Column(String(32), nullable=True)
    center_lat = Column(Float, nullable=True)
    center_lng = Column(Float, nullable=True)
    cover_photo_id = Column(Integer, nullable=True)
    description = Column(Text, nullable=True)
    visited_at = Column(DateTime, nullable=True)
    created_by_invite_id = Column(Integer, ForeignKey("share_invites.id"), nullable=True, index=True)

    places = relationship("Place", back_populates="city", cascade="all, delete-orphan")
    photos = relationship("Photo", back_populates="city")


class Place(TimestampMixin, Base):
    __tablename__ = "places"
    __table_args__ = (UniqueConstraint("city_id", "name", name="uq_places_city_name"),)

    id = Column(Integer, primary_key=True, index=True)
    city_id = Column(Integer, ForeignKey("cities.id"), nullable=False, index=True)
    name = Column(String(128), nullable=False)
    slug = Column(String(180), index=True, nullable=False)
    place_type = Column(String(64), nullable=True)
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)
    cover_photo_id = Column(Integer, nullable=True)
    description = Column(Text, nullable=True)
    first_shot_at = Column(DateTime, nullable=True)
    last_shot_at = Column(DateTime, nullable=True)
    created_by_invite_id = Column(Integer, ForeignKey("share_invites.id"), nullable=True, index=True)

    city = relationship("City", back_populates="places")
    photos = relationship("Photo", back_populates="place")


class Photo(TimestampMixin, Base):
    __tablename__ = "photos"

    id = Column(Integer, primary_key=True, index=True)
    city_id = Column(Integer, ForeignKey("cities.id"), nullable=False, index=True)
    place_id = Column(Integer, ForeignKey("places.id"), nullable=False, index=True)
    original_path = Column(String(512), nullable=False)
    medium_path = Column(String(512), nullable=False)
    thumb_path = Column(String(512), nullable=False)
    filename = Column(String(255), nullable=False)
    title = Column(String(255), nullable=True)
    description = Column(Text, nullable=True)
    shot_at = Column(DateTime, nullable=False, index=True)
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)
    camera_make = Column(String(128), nullable=True)
    camera_model = Column(String(128), nullable=True)
    lens_model = Column(String(128), nullable=True)
    focal_length = Column(String(64), nullable=True)
    aperture = Column(String(64), nullable=True)
    shutter_speed = Column(String(64), nullable=True)
    iso = Column(String(64), nullable=True)
    width = Column(Integer, nullable=True)
    height = Column(Integer, nullable=True)
    file_size = Column(Integer, nullable=True)
    sort_order = Column(Integer, nullable=False, default=0)
    is_favorite = Column(Boolean, nullable=False, default=False)
    is_hidden = Column(Boolean, nullable=False, default=False)
    created_by_invite_id = Column(Integer, ForeignKey("share_invites.id"), nullable=True, index=True)

    city = relationship("City", back_populates="photos")
    place = relationship("Place", back_populates="photos")


class ShareInvite(Base):
    __tablename__ = "share_invites"

    id = Column(Integer, primary_key=True)
    label = Column(String(128), nullable=False)
    label_key = Column(String(160), nullable=True)
    role = Column(String(16), nullable=False)
    code_hash = Column(String(64), unique=True, nullable=False, index=True)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)
    expires_at = Column(DateTime, nullable=False)
    redeemed_at = Column(DateTime, nullable=True)
    revoked_at = Column(DateTime, nullable=True)
    deleted_at = Column(DateTime, nullable=True)


class ShareSession(Base):
    __tablename__ = "share_sessions"

    id = Column(Integer, primary_key=True)
    invite_id = Column(Integer, ForeignKey("share_invites.id"), nullable=False, index=True)
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)
    expires_at = Column(DateTime, nullable=False)

    invite = relationship("ShareInvite")


class ShareState(Base):
    __tablename__ = "share_state"

    id = Column(Integer, primary_key=True)
    active = Column(Boolean, nullable=False, default=False)
