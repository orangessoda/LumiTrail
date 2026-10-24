import sys
from io import BytesIO
from pathlib import Path

import pytest

sys.path.insert(0, "backend")

from PIL import Image  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.services import images  # noqa: E402
from app.services.images import ImageProcessingError, save_photo_variants  # noqa: E402


EXIF_ORIENTATION_TAG = 274


@pytest.fixture(autouse=True)
def clear_settings_cache():
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def use_test_storage(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("LUMITRAIL_STORAGE_DIR", str(tmp_path))
    get_settings.cache_clear()


def test_save_photo_variants_preserves_raw_original_and_generates_webp(
    monkeypatch, tmp_path: Path
) -> None:
    use_test_storage(monkeypatch, tmp_path)
    raw_bytes = b"fake-nef-payload"
    calls: list[bytes] = []

    def fake_render_raw_preview(image_bytes: bytes) -> Image.Image:
        calls.append(image_bytes)
        return Image.new("RGB", (32, 24), color=(205, 90, 109))

    monkeypatch.setattr(
        images, "render_raw_preview", fake_render_raw_preview, raising=False
    )

    variants = save_photo_variants(raw_bytes, "DSC_1001.NEF")

    original_path = Path(str(variants["original_path"]))
    medium_path = Path(str(variants["medium_path"]))
    thumb_path = Path(str(variants["thumb_path"]))

    assert calls == [raw_bytes]
    assert original_path.suffix == ".nef"
    assert original_path.read_bytes() == raw_bytes
    assert medium_path.suffix == ".webp"
    assert thumb_path.suffix == ".webp"
    assert medium_path.exists()
    assert thumb_path.exists()
    assert variants["width"] == 32
    assert variants["height"] == 24
    assert variants["file_size"] == len(raw_bytes)


def test_save_photo_variants_removes_raw_original_when_preview_fails(
    monkeypatch, tmp_path: Path
) -> None:
    use_test_storage(monkeypatch, tmp_path)

    def fake_render_raw_preview(_: bytes) -> Image.Image:
        raise ImageProcessingError("RAW preview generation failed")

    monkeypatch.setattr(
        images, "render_raw_preview", fake_render_raw_preview, raising=False
    )

    with pytest.raises(ImageProcessingError, match="RAW preview generation failed"):
        save_photo_variants(b"fake-nef-payload", "DSC_1001.NEF")

    assert list((tmp_path / "originals").glob("*")) == []


def test_save_photo_variants_preserves_heic_original_and_generates_webp(
    monkeypatch, tmp_path: Path
) -> None:
    use_test_storage(monkeypatch, tmp_path)
    heic_bytes = b"fake-heic-payload"
    calls: list[bytes] = []

    def fake_render_heif_preview(image_bytes: bytes) -> Image.Image:
        calls.append(image_bytes)
        return Image.new("RGB", (40, 30), color=(63, 145, 136))

    monkeypatch.setattr(
        images, "render_heif_preview", fake_render_heif_preview, raising=False
    )

    variants = save_photo_variants(heic_bytes, "IMG_1001.HEIC")

    original_path = Path(str(variants["original_path"]))
    medium_path = Path(str(variants["medium_path"]))
    thumb_path = Path(str(variants["thumb_path"]))

    assert calls == [heic_bytes]
    assert original_path.suffix == ".heic"
    assert original_path.read_bytes() == heic_bytes
    assert medium_path.suffix == ".webp"
    assert thumb_path.suffix == ".webp"
    assert variants["width"] == 40
    assert variants["height"] == 30


def test_save_photo_variants_applies_exif_orientation_to_previews(
    monkeypatch, tmp_path: Path
) -> None:
    use_test_storage(monkeypatch, tmp_path)
    image = Image.new("RGB", (80, 40), color=(200, 90, 109))
    exif = Image.Exif()
    exif[EXIF_ORIENTATION_TAG] = 6
    payload = BytesIO()
    image.save(payload, format="JPEG", exif=exif)

    variants = save_photo_variants(payload.getvalue(), "portrait-from-phone.jpg")
    medium_path = Path(str(variants["medium_path"]))
    thumb_path = Path(str(variants["thumb_path"]))

    assert variants["width"] == 40
    assert variants["height"] == 80
    with Image.open(medium_path) as medium:
      assert medium.size == (40, 80)
    with Image.open(thumb_path) as thumb:
      assert thumb.size == (40, 80)
