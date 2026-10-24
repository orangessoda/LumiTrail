from datetime import datetime
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from PIL import Image, ImageOps, UnidentifiedImageError

from app.core.config import get_settings


EXIF_DATETIME_TAG = 36867
WEB_IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp"}
HEIF_IMAGE_SUFFIXES = {".heic", ".heif"}
RAW_IMAGE_SUFFIXES = {".nef", ".raw", ".dng", ".arw", ".cr2", ".cr3", ".raf", ".orf", ".rw2"}
SUPPORTED_ORIGINAL_SUFFIXES = WEB_IMAGE_SUFFIXES | HEIF_IMAGE_SUFFIXES | RAW_IMAGE_SUFFIXES


class ImageProcessingError(ValueError):
    pass


def ensure_storage_dirs() -> None:
    settings = get_settings()
    for path in (settings.storage_dir, settings.originals_dir, settings.medium_dir, settings.thumbs_dir):
        path.mkdir(parents=True, exist_ok=True)


def extract_exif_taken_at(image_bytes: bytes, filename: str = "") -> datetime | None:
    if Path(filename).suffix.lower() in HEIF_IMAGE_SUFFIXES:
        try:
            from pillow_heif import register_heif_opener

            register_heif_opener()
        except ImportError:
            return None
    try:
        with Image.open(BytesIO(image_bytes)) as image:
            exif = image.getexif()
            if not exif:
                return None
            raw_value = exif.get(EXIF_DATETIME_TAG)
    except (UnidentifiedImageError, OSError):
        return None

    if not raw_value:
        return None

    try:
        return datetime.strptime(str(raw_value), "%Y:%m:%d %H:%M:%S")
    except ValueError:
        return None


def render_raw_preview(image_bytes: bytes) -> Image.Image:
    try:
        import rawpy
    except ImportError as exc:
        raise ImageProcessingError("RAW support is not installed. Install rawpy first.") from exc

    try:
        with rawpy.imread(BytesIO(image_bytes)) as raw:
            rgb = raw.postprocess(use_camera_wb=True, output_bps=8)
        return Image.fromarray(rgb)
    except Exception as exc:
        raise ImageProcessingError("RAW preview generation failed") from exc


def render_heif_preview(image_bytes: bytes) -> Image.Image:
    try:
        from pillow_heif import register_heif_opener
    except ImportError as exc:
        raise ImageProcessingError("HEIC support is not installed. Install pillow-heif first.") from exc

    try:
        register_heif_opener()
        with Image.open(BytesIO(image_bytes)) as image:
            return image.copy()
    except (UnidentifiedImageError, OSError) as exc:
        raise ImageProcessingError("HEIC preview generation failed") from exc


def save_webp_previews(image: Image.Image, medium_path: Path, thumb_path: Path) -> tuple[int, int]:
    oriented_image = ImageOps.exif_transpose(image)
    image = oriented_image.convert("RGB")
    try:
        width, height = image.size

        medium = image.copy()
        try:
            medium.thumbnail((1800, 1800))
            medium.save(medium_path, "WEBP", quality=88)
        finally:
            medium.close()

        thumb = image.copy()
        try:
            thumb.thumbnail((480, 480))
            thumb.save(thumb_path, "WEBP", quality=82)
        finally:
            thumb.close()
    finally:
        image.close()
        if oriented_image is not image:
            oriented_image.close()

    return width, height


def save_photo_variants(image_bytes: bytes, original_filename: str) -> dict[str, str | int]:
    settings = get_settings()
    ensure_storage_dirs()

    suffix = Path(original_filename).suffix.lower() or ".jpg"
    if suffix not in SUPPORTED_ORIGINAL_SUFFIXES:
        suffix = ".jpg"
    is_raw = suffix in RAW_IMAGE_SUFFIXES
    is_heif = suffix in HEIF_IMAGE_SUFFIXES

    safe_stem = uuid4().hex
    original_name = f"{safe_stem}{suffix}"
    medium_name = f"{safe_stem}.webp"
    thumb_name = f"{safe_stem}.webp"

    original_path = settings.originals_dir / original_name
    medium_path = settings.medium_dir / medium_name
    thumb_path = settings.thumbs_dir / thumb_name

    try:
        original_path.write_bytes(image_bytes)
        if is_raw:
            image = render_raw_preview(image_bytes)
            width, height = save_webp_previews(image, medium_path, thumb_path)
        elif is_heif:
            image = render_heif_preview(image_bytes)
            width, height = save_webp_previews(image, medium_path, thumb_path)
        else:
            with Image.open(BytesIO(image_bytes)) as image:
                width, height = save_webp_previews(image, medium_path, thumb_path)
    except ImageProcessingError:
        original_path.unlink(missing_ok=True)
        medium_path.unlink(missing_ok=True)
        thumb_path.unlink(missing_ok=True)
        raise
    except (UnidentifiedImageError, OSError) as exc:
        original_path.unlink(missing_ok=True)
        medium_path.unlink(missing_ok=True)
        thumb_path.unlink(missing_ok=True)
        raise ImageProcessingError("Uploaded file is not a supported image") from exc
    except Exception:
        original_path.unlink(missing_ok=True)
        medium_path.unlink(missing_ok=True)
        thumb_path.unlink(missing_ok=True)
        raise

    return {
        "original_path": str(original_path),
        "medium_path": str(medium_path),
        "thumb_path": str(thumb_path),
        "width": width,
        "height": height,
        "file_size": len(image_bytes),
    }


def media_url(path: str) -> str:
    source = Path(path)
    parent = source.parent.name
    return f"/media/{parent}/{source.name}"
