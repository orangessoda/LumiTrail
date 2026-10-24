from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "觅光"
    database_url: str = "sqlite:///./storage/lumitrail.db"
    storage_dir: Path = Path("storage")
    frontend_dist_dir: Path = Path("frontend/dist")
    amap_web_service_key: str = ""
    amap_place_search_url: str = "https://restapi.amap.com/v3/place/text"

    model_config = SettingsConfigDict(
        env_file=".env",
        env_prefix="LUMITRAIL_",
        case_sensitive=False,
    )

    @property
    def originals_dir(self) -> Path:
        return self.storage_dir / "originals"

    @property
    def medium_dir(self) -> Path:
        return self.storage_dir / "medium"

    @property
    def thumbs_dir(self) -> Path:
        return self.storage_dir / "thumbs"


@lru_cache
def get_settings() -> Settings:
    return Settings()
