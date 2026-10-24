import {
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type PointerEvent,
  type WheelEvent,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { flushSync } from "react-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { API_BASE, api } from "./api";
import { CHINA_LOCATIONS, citiesForProvince, cityMapCenter } from "./chinaLocations";
import { geocodeLocation, geocodeLocations, type GeocodeHit } from "./geocoding";
import type { City, Photo, Place, Viewer, ShareStatus, ShareInvitation, NewShareInvitation } from "./types";

type View = "browse" | "wall" | "add" | "share";
type MapMarkerPosition = { lat: number; lng: number; label: string };
type ResolvedPlace = { place: Place; lat: number; lng: number; label: string };
type PopoverPoint = { x: number; y: number; placement: "top" | "bottom" };
type UploadFeedback = { type: "working" | "success" | "error"; title: string; detail: string };
type NoticeType = "info" | "success" | "error";
type NoticeState = { message: string; type: NoticeType };
type PhotoPreviewState = { photos: Photo[]; index: number };
type FilmScreenState = { place: Place; city: City | undefined; photos: Photo[]; selectedIndex: number };
type UploadTarget = { cityId: number; placeId: number; key: number };
type PlacePrefill = { cityId: number; name: string; lat: number; lng: number; key: number };

const POPOVER_COLLAPSED_PHOTO_COUNT = 5;
const SUCCESS_FEEDBACK_DURATION_MS = 3000;
const PHONE_MAP_QUERY = "(max-width: 980px) and (pointer: coarse)";
const PHONE_PORTRAIT_QUERY = "(max-width: 980px) and (orientation: portrait) and (pointer: coarse)";
const CHINA_MAP_BOUNDS: L.LatLngBoundsExpression = [
  [3, 72],
  [55, 137]
];

function isPhoneMapViewport() {
  return window.matchMedia(PHONE_MAP_QUERY).matches;
}

function isRotatedPhoneViewport() {
  return window.matchMedia(PHONE_PORTRAIT_QUERY).matches;
}

function applyMapBounds(map: L.Map) {
  if (isPhoneMapViewport()) {
    map.options.maxBoundsViscosity = 0;
    map.setMaxBounds(undefined);
    return;
  }

  map.options.maxBoundsViscosity = 1;
  map.setMaxBounds(CHINA_MAP_BOUNDS);
}

function installRotatedPhoneMapPan(map: L.Map, container: HTMLElement) {
  const mediaQuery = window.matchMedia(PHONE_PORTRAIT_QUERY);
  let activePointer: { id: number; x: number; y: number; moved: boolean } | null = null;
  let suppressNextClick = false;

  const syncDraggingMode = () => {
    activePointer = null;
    if (mediaQuery.matches) {
      map.dragging.disable();
    } else {
      map.dragging.enable();
    }
  };

  const handlePointerDown = (event: globalThis.PointerEvent) => {
    if (!mediaQuery.matches || !event.isPrimary) return;
    activePointer = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  };

  const handlePointerMove = (event: globalThis.PointerEvent) => {
    if (!activePointer || event.pointerId !== activePointer.id) return;
    const deltaX = event.clientX - activePointer.x;
    const deltaY = event.clientY - activePointer.y;
    if (!activePointer.moved && Math.abs(deltaX) + Math.abs(deltaY) <= 4) return;

    event.preventDefault();
    if (!activePointer.moved) {
      activePointer.moved = true;
      suppressNextClick = true;
      container.setPointerCapture(event.pointerId);
    }
    activePointer.x = event.clientX;
    activePointer.y = event.clientY;
    map.panBy([-deltaY, deltaX], { animate: false });
  };

  const handlePointerEnd = (event: globalThis.PointerEvent) => {
    if (!activePointer || event.pointerId !== activePointer.id) return;
    const moved = activePointer.moved;
    if (container.hasPointerCapture(event.pointerId)) {
      container.releasePointerCapture(event.pointerId);
    }
    activePointer = null;
    if (moved) {
      window.setTimeout(() => {
        suppressNextClick = false;
      }, 250);
    }
  };

  const handleClickCapture = (event: MouseEvent) => {
    if (!suppressNextClick) return;
    event.preventDefault();
    event.stopPropagation();
    suppressNextClick = false;
  };

  syncDraggingMode();
  mediaQuery.addEventListener("change", syncDraggingMode);
  container.addEventListener("pointerdown", handlePointerDown);
  container.addEventListener("pointermove", handlePointerMove, { passive: false });
  container.addEventListener("pointerup", handlePointerEnd);
  container.addEventListener("pointercancel", handlePointerEnd);
  container.addEventListener("click", handleClickCapture, true);

  return () => {
    mediaQuery.removeEventListener("change", syncDraggingMode);
    container.removeEventListener("pointerdown", handlePointerDown);
    container.removeEventListener("pointermove", handlePointerMove);
    container.removeEventListener("pointerup", handlePointerEnd);
    container.removeEventListener("pointercancel", handlePointerEnd);
    container.removeEventListener("click", handleClickCapture, true);
    map.dragging.enable();
  };
}

function createPhotoPinIcon(isSelected = false) {
  return L.divIcon({
    className: `map-photo-pin-icon${isSelected ? " selected" : ""}`,
    html: '<span class="map-pin-core"></span>',
    iconSize: [56, 70],
    iconAnchor: [28, 64]
  });
}

function createSearchPinIcon(number: number, selected = false) {
  return L.divIcon({
    className: `map-search-marker${selected ? " selected" : ""}`,
    html: String(number),
    iconSize: [34, 34],
    iconAnchor: [17, 17]
  });
}

function App() {
  return <Workspace />;
}

function Workspace() {
  const [view, setView] = useState<View>("browse");
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [viewerError, setViewerError] = useState("");
  const [cities, setCities] = useState<City[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [wallPhotos, setWallPhotos] = useState<Photo[]>([]);
  const [wallShuffleKey, setWallShuffleKey] = useState(() => Math.random());
  const [isLoadingWallPhotos, setIsLoadingWallPhotos] = useState(false);
  const [selectedCityId, setSelectedCityId] = useState<number | undefined>();
  const [selectedPlaceId, setSelectedPlaceId] = useState<number | undefined>();
  const [uploadTarget, setUploadTarget] = useState<UploadTarget | null>(null);
  const [placePrefill, setPlacePrefill] = useState<PlacePrefill | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const refreshRequestIdRef = useRef(0);

  const selectedCity = cities.find((city) => city.id === selectedCityId);

  useEffect(() => {
    api.viewer().then(setViewer).catch((error) => setViewerError(error instanceof Error ? error.message : "无法确认访问身份"));
  }, []);
  const visiblePlaces = useMemo(
    () => (selectedCityId ? places.filter((place) => place.city_id === selectedCityId) : places),
    [places, selectedCityId]
  );

  function showNotice(message: string, type: NoticeType = "info") {
    setNotice({ message, type });
  }

  async function refresh() {
    const requestId = ++refreshRequestIdRef.current;
    const [nextCities, nextPlaces, nextPhotos] = await Promise.all([
      api.cities(),
      api.places(),
      api.photos({ cityId: selectedCityId, placeId: selectedPlaceId })
    ]);
    if (requestId !== refreshRequestIdRef.current) return;
    setCities(nextCities);
    setPlaces(nextPlaces);
    setPhotos(nextPhotos);
  }

  function selectPlace(placeId?: number) {
    if (placeId === selectedPlaceId) {
      if (placeId && !photos.some((photo) => photo.place_id === placeId)) {
        void refresh().catch((err) => showNotice(err instanceof Error ? err.message : "照片加载失败", "error"));
      }
      return;
    }
    setSelectedPlaceId(placeId);
  }

  async function createAtSearchHit(hit: GeocodeHit) {
    const cityName = hit.city.trim();
    if (!cityName) {
      showNotice("高德未提供所属城市，请先在添加界面创建城市", "error");
      return;
    }
    try {
      let targetCity = cities.find((item) => item.name === cityName);
      if (!targetCity) {
        const center = cityMapCenter(cityName, hit.province);
        targetCity = await api.createCity({
          name: cityName,
          province: hit.province,
          center_lat: center?.[0] ?? hit.lat,
          center_lng: center?.[1] ?? hit.lng
        });
        setCities((current) => [...current, targetCity!]);
        showNotice(`已创建城市：${cityName}`, "success");
      }
      setPlacePrefill({ cityId: targetCity.id, name: hit.name, lat: hit.lat, lng: hit.lng, key: Date.now() });
      setView("add");
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "城市创建失败", "error");
    }
  }

  useEffect(() => {
    refresh().catch((err) => showNotice(err instanceof Error ? err.message : "加载失败", "error"));
  }, [selectedCityId, selectedPlaceId]);

  useEffect(() => {
    if (notice?.type !== "success") return;
    const timeoutId = window.setTimeout(() => setNotice(null), SUCCESS_FEEDBACK_DURATION_MS);
    return () => window.clearTimeout(timeoutId);
  }, [notice]);

  useEffect(() => {
    if (view !== "wall") return;
    let cancelled = false;
    setIsLoadingWallPhotos(true);
    api
      .photos()
      .then((nextPhotos) => {
        if (!cancelled) setWallPhotos(nextPhotos);
      })
      .catch((err) => {
        if (!cancelled) showNotice(err instanceof Error ? err.message : "照片墙加载失败", "error");
      })
      .finally(() => {
        if (!cancelled) setIsLoadingWallPhotos(false);
      });

    return () => {
      cancelled = true;
    };
  }, [view]);

  function openPhotoWall() {
    setWallShuffleKey(Math.random());
    setView("wall");
  }

  if (!viewer) {
    return <main className="app-shell"><p className="notice">{viewerError || "正在加载觅光..."}</p></main>;
  }

  const canManagePhoto = (photo: Photo) =>
    viewer.role === "owner" || (viewer.role === "collaborator" && photo.created_by_invite_id === viewer.invite_id);
  const canManagePlace = (place: Place) =>
    viewer.role === "owner" || (viewer.role === "collaborator" && place.created_by_invite_id === viewer.invite_id);

  return (
    <main className="app-shell" onContextMenu={viewer.role === "guest" ? (event) => {
      if (event.target instanceof HTMLImageElement) event.preventDefault();
    } : undefined}>
      <header className="topbar">
        <div className="brand-lockup">
          <h1 className="brand-wordmark" aria-label="LumiTrail 觅光">
            <span>LumiTrail</span>
            <strong>觅光</strong>
          </h1>
          <button
            className={`brand-wall-button ${view === "wall" ? "active" : ""}`}
            type="button"
            onClick={openPhotoWall}
          >
            照片墙
          </button>
        </div>
        <nav>
          <button
            className={`nav-button ${view === "browse" ? "active" : ""}`}
            type="button"
            onClick={() => setView("browse")}
          >
            首页
          </button>
          {viewer.role !== "guest" && (
            <button className={`nav-button ${view === "add" ? "active" : ""}`} type="button" onClick={() => setView("add")}>
              添加
            </button>
          )}
          {viewer.role === "owner" && (
            <button className={`nav-button ${view === "share" ? "active" : ""}`} type="button" onClick={() => setView("share")}>
              分享
            </button>
          )}
        </nav>
      </header>

      {notice && <p className="notice">{notice.message}</p>}

      {view === "browse" ? (
        <BrowseView
          cities={cities}
          selectedCity={selectedCity}
          places={visiblePlaces}
          photos={photos}
          selectedCityId={selectedCityId}
          selectedPlaceId={selectedPlaceId}
          canManagePhoto={canManagePhoto}
          canManagePlace={canManagePlace}
          canReorderPhotos={viewer.role === "owner"}
          onCityChange={(cityId) => {
            setSelectedCityId(cityId);
            setSelectedPlaceId(undefined);
            setPhotos([]);
          }}
          onPlaceSelect={(placeId) => {
            selectPlace(placeId);
          }}
          onPlaceMarkerSelect={(place) => {
            selectPlace(place.id);
          }}
          onPhotosChanged={() => refresh().catch((err) => showNotice(err.message, "error"))}
          onPlacesChanged={() => refresh().catch((err) => showNotice(err.message, "error"))}
          onUploadToPlace={viewer.role === "guest" ? undefined : (place) => {
            setUploadTarget({ cityId: place.city_id, placeId: place.id, key: Date.now() });
            setView("add");
          }}
          onCreateAtSearchHit={viewer.role === "guest" ? undefined : createAtSearchHit}
        />
      ) : view === "wall" ? (
        <PhotoWallView
          photos={wallPhotos}
          cities={cities}
          places={places}
          isLoading={isLoadingWallPhotos}
          shuffleKey={wallShuffleKey}
        />
      ) : view === "add" ? (
        <AddView
          cities={cities}
          places={places}
          viewerRole={viewer.role}
          uploadTarget={uploadTarget}
          placePrefill={placePrefill}
          onChanged={() => refresh().catch((err) => showNotice(err.message, "error"))}
          onNotice={showNotice}
        />
      ) : (
        <ShareView />
      )}
    </main>
  );
}

function BrowseView({
  cities,
  selectedCity,
  places,
  photos,
  selectedCityId,
  selectedPlaceId,
  canManagePhoto,
  canManagePlace,
  canReorderPhotos,
  onCityChange,
  onPlaceSelect,
  onPlaceMarkerSelect,
  onPhotosChanged,
  onPlacesChanged,
  onUploadToPlace,
  onCreateAtSearchHit
}: {
  cities: City[];
  selectedCity?: City;
  places: Place[];
  photos: Photo[];
  selectedCityId?: number;
  selectedPlaceId?: number;
  canManagePhoto: (photo: Photo) => boolean;
  canManagePlace: (place: Place) => boolean;
  canReorderPhotos: boolean;
  onCityChange: (cityId?: number) => void;
  onPlaceSelect: (placeId?: number) => void;
  onPlaceMarkerSelect: (place: Place) => void;
  onPhotosChanged: () => void;
  onPlacesChanged: () => void;
  onUploadToPlace?: (place: Place) => void;
  onCreateAtSearchHit?: (hit: GeocodeHit) => Promise<void>;
}) {
  const [previewPhotoState, setPreviewPhotoState] = useState<PhotoPreviewState | null>(null);
  const [filmScreenState, setFilmScreenState] = useState<FilmScreenState | null>(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 });
  const [filmZoom, setFilmZoom] = useState(1);
  const [filmPan, setFilmPan] = useState({ x: 0, y: 0 });
  const [isDeletingPhoto, setIsDeletingPhoto] = useState(false);
  const [deletingPlaceId, setDeletingPlaceId] = useState<number | null>(null);
  const [editingPlace, setEditingPlace] = useState<Place | null>(null);
  const [placeEditName, setPlaceEditName] = useState("");
  const [placeEditDescription, setPlaceEditDescription] = useState("");
  const [isSavingPlace, setIsSavingPlace] = useState(false);
  const [draggingPhotoId, setDraggingPhotoId] = useState<number | null>(null);
  const [isReorderingPhotos, setIsReorderingPhotos] = useState(false);
  const [isPhoneCityMenuOpen, setIsPhoneCityMenuOpen] = useState(false);
  const previewDragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const filmDragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const rotatedPlaceListDragRef = useRef<{ pointerId: number; x: number; y: number; moved: boolean } | null>(null);
  const suppressPlaceListClickRef = useRef(false);
  const activeFilmFrameRef = useRef<HTMLButtonElement | null>(null);
  const selectedPlace = places.find((place) => place.id === selectedPlaceId);
  const fallbackCenter = selectedCity ? cityMapCenter(selectedCity.name, selectedCity.province) : undefined;
  const cityById = useMemo(() => new Map(cities.map((city) => [city.id, city])), [cities]);
  const selectedPlaceCity = selectedPlace ? cityById.get(selectedPlace.city_id) : undefined;
  const previewPhoto = previewPhotoState?.photos[previewPhotoState.index] ?? null;
  const canNavigatePreview = (previewPhotoState?.photos.length ?? 0) > 1;
  const selectedFilmPhoto = filmScreenState?.photos[filmScreenState.selectedIndex] ?? null;
  const filmScreenPlace = filmScreenState
    ? places.find((place) => place.id === filmScreenState.place.id) ?? filmScreenState.place
    : undefined;

  function selectPhoneCity(cityId?: number) {
    onCityChange(cityId);
    setIsPhoneCityMenuOpen(false);
  }

  function handleRotatedPlaceListPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!isRotatedPhoneViewport() || !event.isPrimary) return;
    rotatedPlaceListDragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false
    };
  }

  function handleRotatedPlaceListPointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = rotatedPlaceListDragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;

    const deltaX = event.clientX - drag.x;
    const deltaY = event.clientY - drag.y;
    if (drag.moved || Math.abs(deltaX) + Math.abs(deltaY) > 4) {
      event.preventDefault();
      if (!drag.moved) {
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      drag.moved = true;
      suppressPlaceListClickRef.current = true;
      event.currentTarget.scrollTop += Math.abs(deltaX) >= Math.abs(deltaY) ? deltaX : -deltaY;
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
  }

  function handleRotatedPlaceListPointerEnd(event: PointerEvent<HTMLDivElement>) {
    const drag = rotatedPlaceListDragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    rotatedPlaceListDragRef.current = null;
    window.setTimeout(() => {
      suppressPlaceListClickRef.current = false;
    }, 250);
  }

  async function deletePreviewPhoto(photo: Photo) {
    if (!window.confirm("确定要删除这张照片吗？此操作不可恢复。")) return;

    setIsDeletingPhoto(true);
    try {
      await api.deletePhoto(photo.id);
      setPreviewPhotoState(null);
      onPhotosChanged();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "照片删除失败");
    } finally {
      setIsDeletingPhoto(false);
    }
  }

  async function deleteFilmPhoto(photo: Photo) {
    if (!window.confirm("确定要删除这张照片吗？此操作不可恢复。")) return;

    setIsDeletingPhoto(true);
    try {
      await api.deletePhoto(photo.id);
      setFilmScreenState((state) => {
        if (!state) return state;
        const nextPhotos = state.photos.filter((item) => item.id !== photo.id);
        if (nextPhotos.length === 0) return null;
        return { ...state, photos: nextPhotos, selectedIndex: Math.min(state.selectedIndex, nextPhotos.length - 1) };
      });
      onPhotosChanged();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "照片删除失败");
    } finally {
      setIsDeletingPhoto(false);
    }
  }

  async function deletePlace(place: Place) {
    if (!window.confirm(`确定删除地点“${place.name}”吗？有照片的地点需要先删除照片。`)) return;

    setDeletingPlaceId(place.id);
    try {
      await api.deletePlace(place.id);
      if (selectedPlaceId === place.id) {
        onPlaceSelect(undefined);
      }
      onPlacesChanged();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "地点删除失败");
    } finally {
      setDeletingPlaceId(null);
    }
  }

  function openPlaceEditor(place: Place) {
    setEditingPlace(place);
    setPlaceEditName(place.name);
    setPlaceEditDescription(place.description ?? "");
  }

  async function savePlaceEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingPlace) return;

    setIsSavingPlace(true);
    try {
      const updatedPlace = await api.updatePlace(editingPlace.id, {
        name: placeEditName.trim(),
        description: placeEditDescription.trim()
      });
      setFilmScreenState((state) => (state?.place.id === updatedPlace.id ? { ...state, place: updatedPlace } : state));
      setEditingPlace(null);
      onPlacesChanged();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "地点保存失败");
    } finally {
      setIsSavingPlace(false);
    }
  }

  function openPlacePhotoPreview(placePhotos: Photo[], index: number) {
    setPreviewPhotoState({ photos: placePhotos, index });
  }

  function openPlaceFilmScreen(place: Place, city: City | undefined, placePhotos: Photo[], initialPhotoId?: number) {
    const selectedIndex = initialPhotoId ? placePhotos.findIndex((photo) => photo.id === initialPhotoId) : 0;
    setFilmScreenState({ place, city, photos: placePhotos, selectedIndex: selectedIndex >= 0 ? selectedIndex : 0 });
  }

  function selectFilmScreenPhoto(index: number) {
    setFilmScreenState((state) => (state ? { ...state, selectedIndex: index } : state));
  }

  function showPreviousFilmPhoto() {
    flushSync(() => {
      setFilmScreenState((state) => {
        if (!state || state.photos.length === 0) return state;
        return { ...state, selectedIndex: (state.selectedIndex - 1 + state.photos.length) % state.photos.length };
      });
    });
  }

  function showNextFilmPhoto() {
    flushSync(() => {
      setFilmScreenState((state) => {
        if (!state || state.photos.length === 0) return state;
        return { ...state, selectedIndex: (state.selectedIndex + 1) % state.photos.length };
      });
    });
  }

  function handlePreviousFilmPointer(event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    showPreviousFilmPhoto();
  }

  function handleNextFilmPointer(event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    showNextFilmPhoto();
  }

  function showPreviousPreviewPhoto() {
    flushSync(() => {
      setPreviewPhotoState((state) => {
        if (!state || state.photos.length === 0) return state;
        return { ...state, index: (state.index - 1 + state.photos.length) % state.photos.length };
      });
    });
  }

  function showNextPreviewPhoto() {
    flushSync(() => {
      setPreviewPhotoState((state) => {
        if (!state || state.photos.length === 0) return state;
        return { ...state, index: (state.index + 1) % state.photos.length };
      });
    });
  }

  function handlePreviousPreviewPointer(event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    showPreviousPreviewPhoto();
  }

  function handleNextPreviewPointer(event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    showNextPreviewPhoto();
  }

  function handlePreviewWheel(event: WheelEvent<HTMLDivElement>) {
    event.preventDefault();
    const zoomStep = event.deltaY < 0 ? 0.14 : -0.14;
    setPreviewZoom((value) => {
      const nextValue = Math.min(5, Math.max(1, Number((value + zoomStep).toFixed(2))));
      if (nextValue <= 1) {
        setPreviewPan({ x: 0, y: 0 });
      }
      return nextValue;
    });
  }

  function handlePreviewDragStart(event: PointerEvent<HTMLImageElement>) {
    if (previewZoom <= 1) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    previewDragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: previewPan.x,
      originY: previewPan.y
    };
  }

  function handlePreviewDragMove(event: PointerEvent<HTMLImageElement>) {
    const drag = previewDragRef.current;
    if (!drag) return;
    event.preventDefault();
    setPreviewPan({
      x: drag.originX + event.clientX - drag.startX,
      y: drag.originY + event.clientY - drag.startY
    });
  }

  function handlePreviewDragEnd(event: PointerEvent<HTMLImageElement>) {
    if (previewDragRef.current) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    previewDragRef.current = null;
  }

  function handleFilmStageWheel(event: WheelEvent<HTMLDivElement>) {
    event.preventDefault();
    const zoomStep = event.deltaY < 0 ? 0.14 : -0.14;
    setFilmZoom((value) => {
      const nextValue = Math.min(5, Math.max(1, Number((value + zoomStep).toFixed(2))));
      if (nextValue <= 1) {
        setFilmPan({ x: 0, y: 0 });
      }
      return nextValue;
    });
  }

  function handleFilmDragStart(event: PointerEvent<HTMLImageElement>) {
    if (filmZoom <= 1) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    filmDragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: filmPan.x,
      originY: filmPan.y
    };
  }

  function handleFilmDragMove(event: PointerEvent<HTMLImageElement>) {
    const drag = filmDragRef.current;
    if (!drag) return;
    event.preventDefault();
    setFilmPan({
      x: drag.originX + event.clientX - drag.startX,
      y: drag.originY + event.clientY - drag.startY
    });
  }

  function handleFilmDragEnd(event: PointerEvent<HTMLImageElement>) {
    if (filmDragRef.current) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    filmDragRef.current = null;
  }

  function handleFilmFramesWheel(event: WheelEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.scrollLeft += Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
  }

  function handleFilmFrameDragStart(event: DragEvent<HTMLButtonElement>, photoId: number) {
    setDraggingPhotoId(photoId);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(photoId));
  }

  function handleFilmFrameDragOver(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }

  async function handleFilmFrameDrop(event: DragEvent<HTMLButtonElement>, targetPhotoId: number) {
    event.preventDefault();
    if (!filmScreenState || !canReorderPhotos) return;

    const sourcePhotoId = draggingPhotoId ?? Number(event.dataTransfer.getData("text/plain"));
    setDraggingPhotoId(null);
    if (!sourcePhotoId || sourcePhotoId === targetPhotoId) return;

    const sourceIndex = filmScreenState.photos.findIndex((photo) => photo.id === sourcePhotoId);
    const targetIndex = filmScreenState.photos.findIndex((photo) => photo.id === targetPhotoId);
    if (sourceIndex < 0 || targetIndex < 0) return;

    const nextPhotos = [...filmScreenState.photos];
    const [movedPhoto] = nextPhotos.splice(sourceIndex, 1);
    nextPhotos.splice(targetIndex, 0, movedPhoto);
    const selectedPhotoId = selectedFilmPhoto?.id;
    setFilmScreenState({
      ...filmScreenState,
      photos: nextPhotos,
      selectedIndex: Math.max(0, nextPhotos.findIndex((photo) => photo.id === selectedPhotoId))
    });

    setIsReorderingPhotos(true);
    try {
      await api.reorderPhotos(filmScreenState.place.id, nextPhotos.map((photo) => photo.id));
      onPhotosChanged();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "照片顺序保存失败");
      setFilmScreenState(filmScreenState);
    } finally {
      setIsReorderingPhotos(false);
    }
  }

  useEffect(() => {
    if (!previewPhotoState || previewPhotoState.photos.length <= 1) return;

    const handlePreviewKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        showPreviousPreviewPhoto();
      }
      if (event.key === "ArrowRight") {
        showNextPreviewPhoto();
      }
    };

    window.addEventListener("keydown", handlePreviewKeyDown);
    return () => {
      window.removeEventListener("keydown", handlePreviewKeyDown);
    };
  }, [previewPhotoState]);

  useEffect(() => {
    setPreviewZoom(1);
    setPreviewPan({ x: 0, y: 0 });
    previewDragRef.current = null;
  }, [previewPhoto?.id]);

  useEffect(() => {
    setFilmZoom(1);
    setFilmPan({ x: 0, y: 0 });
    filmDragRef.current = null;
  }, [selectedFilmPhoto?.id]);

  useEffect(() => {
    activeFilmFrameRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [filmScreenState?.selectedIndex, filmScreenState?.place.id]);


  return (
    <section className="layout">
      <aside className="sidebar">
        <div className="field sidebar-panel city-filter-panel">
          <span className="city-filter-label">城市</span>
          <select
            className="desktop-city-select"
            value={selectedCityId ?? ""}
            onChange={(event) => onCityChange(event.target.value ? Number(event.target.value) : undefined)}
          >
            <option value="">全部城市</option>
            {cities.map((city) => (
              <option key={city.id} value={city.id}>
                {city.province ? `${city.province} / ${city.name}` : city.name}
              </option>
            ))}
          </select>
          <div
            className="phone-city-select"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setIsPhoneCityMenuOpen(false);
              }
            }}
          >
            <button
              className="phone-city-select-trigger"
              type="button"
              aria-expanded={isPhoneCityMenuOpen}
              onClick={() => setIsPhoneCityMenuOpen((isOpen) => !isOpen)}
            >
              <span>
                {selectedCity
                  ? selectedCity.province
                    ? `${selectedCity.province} / ${selectedCity.name}`
                    : selectedCity.name
                  : "全部城市"}
              </span>
              <span aria-hidden="true">⌄</span>
            </button>
            {isPhoneCityMenuOpen && (
              <div className="phone-city-select-menu" role="listbox" aria-label="城市">
                <button
                  className={!selectedCityId ? "active" : ""}
                  type="button"
                  role="option"
                  aria-selected={!selectedCityId}
                  onClick={() => selectPhoneCity(undefined)}
                >
                  全部城市
                </button>
                {cities.map((city) => (
                  <button
                    key={city.id}
                    className={selectedCityId === city.id ? "active" : ""}
                    type="button"
                    role="option"
                    aria-selected={selectedCityId === city.id}
                    onClick={() => selectPhoneCity(city.id)}
                  >
                    {city.province ? `${city.province} / ${city.name}` : city.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="sidebar-panel places-panel">
          <div className="place-list-heading">
            <span>地点</span>
            <strong>{places.length}</strong>
          </div>
          <div
            className="place-list"
            onPointerDown={handleRotatedPlaceListPointerDown}
            onPointerMove={handleRotatedPlaceListPointerMove}
            onPointerUp={handleRotatedPlaceListPointerEnd}
            onPointerCancel={handleRotatedPlaceListPointerEnd}
            onClickCapture={(event) => {
              if (!suppressPlaceListClickRef.current) return;
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            {places.map((place) => {
              const placeCity = cityById.get(place.city_id);
              return (
                <div key={place.id} className={`place-card ${selectedPlaceId === place.id ? "active" : ""}`}>
                  <button className="place-card-main" type="button" onClick={() => onPlaceSelect(place.id)}>
                    <span>
                      {placeCity
                        ? placeCity.province
                          ? `${placeCity.province} / ${placeCity.name}`
                          : placeCity.name
                        : "未设置城市"}
                    </span>
                    <strong>{place.name}</strong>
                  </button>
                  {canManagePlace(place) && (
                    <div className="place-card-actions">
                      <button
                        className="edit-place"
                        type="button"
                        onClick={() => openPlaceEditor(place)}
                      >
                        编辑
                      </button>
                      <button
                        className="delete-place"
                        type="button"
                        disabled={deletingPlaceId === place.id}
                        onClick={() => deletePlace(place)}
                      >
                        {deletingPlaceId === place.id ? "删除中" : "删除"}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {places.length === 0 && <p className="muted">还没有地点</p>}
          </div>
        </div>
      </aside>

      <section className="home-map-panel">
        <PlaceMap
            city={selectedCity}
            cities={cities}
            places={places}
            fallbackCenter={fallbackCenter}
            selectedPlace={selectedPlace}
            selectedPlaceCity={selectedPlaceCity}
            selectedPlaceId={selectedPlaceId}
            photos={photos}
            onSelectPlace={onPlaceMarkerSelect}
            onClearSelection={() => onPlaceSelect(undefined)}
            onOpenFilmScreen={openPlaceFilmScreen}
            onUploadToPlace={onUploadToPlace}
            onCreateAtSearchHit={onCreateAtSearchHit}
        />
      </section>
      {editingPlace && (
        <div className="place-edit-modal" role="dialog" aria-modal="true" onClick={() => setEditingPlace(null)}>
          <form className="place-edit-panel" onSubmit={savePlaceEdit} onClick={(event) => event.stopPropagation()}>
            <h2>编辑地点</h2>
            <label>
              地点名
              <input
                value={placeEditName}
                onChange={(event) => setPlaceEditName(event.target.value)}
                required
                disabled={isSavingPlace}
              />
            </label>
            <label>
              地点备注
              <textarea
                value={placeEditDescription}
                onChange={(event) => setPlaceEditDescription(event.target.value)}
                placeholder="写一点这里的回忆"
                disabled={isSavingPlace}
              />
            </label>
            <div className="place-edit-actions">
              <button type="button" className="nav-button-secondary" onClick={() => setEditingPlace(null)}>
                取消
              </button>
              <button type="submit" disabled={isSavingPlace}>
                {isSavingPlace ? "保存中" : "保存"}
              </button>
            </div>
          </form>
        </div>
      )}
      {filmScreenState && selectedFilmPhoto && (
        <div className="film-screen" role="dialog" aria-modal="true" onClick={() => setFilmScreenState(null)}>
          <section className="film-screen-panel" onClick={(event) => event.stopPropagation()}>
            <header className="film-screen-header">
              <div>
                <span>
                  {filmScreenState.city?.province
                    ? `${filmScreenState.city.province} / ${filmScreenState.city.name}`
                    : filmScreenState.city?.name}
                </span>
                <div className="film-screen-heading-row">
                  <h2>{filmScreenPlace?.name ?? filmScreenState.place.name}</h2>
                  <span>{filmScreenState.photos.length} 张照片</span>
                </div>
              </div>
              {filmScreenPlace?.description && <p className="film-place-note">{filmScreenPlace.description}</p>}
              <div className="film-screen-actions">
                {onUploadToPlace && <button type="button" onClick={() => onUploadToPlace(filmScreenState.place)}>上传</button>}
                <button type="button" onClick={() => setFilmScreenState(null)}>
                  关闭
                </button>
              </div>
            </header>

            <div className="film-stage">
              <button
                className="film-stage-nav previous"
                type="button"
                onPointerDown={handlePreviousFilmPointer}
                aria-label="上一张胶片"
              >
                ‹
              </button>
              <div className="film-stage-photo" onWheel={handleFilmStageWheel}>
                <img
                  className={filmZoom > 1 ? "zoomed" : ""}
                  src={`${API_BASE}${selectedFilmPhoto.medium_url}`}
                  alt={selectedFilmPhoto.filename}
                  onPointerDown={handleFilmDragStart}
                  onPointerMove={handleFilmDragMove}
                  onPointerUp={handleFilmDragEnd}
                  onPointerCancel={handleFilmDragEnd}
                  style={{ transform: `translate(${filmPan.x}px, ${filmPan.y}px) scale(${filmZoom})` }}
                />
                {canManagePhoto(selectedFilmPhoto) && (
                  <button
                    className="film-stage-delete"
                    type="button"
                    disabled={isDeletingPhoto}
                    onClick={() => deleteFilmPhoto(selectedFilmPhoto)}
                    aria-label={`删除 ${selectedFilmPhoto.filename}`}
                  >
                    {isDeletingPhoto ? "删除中" : "删除"}
                  </button>
                )}
              </div>
              <button
                className="film-stage-nav next"
                type="button"
                onPointerDown={handleNextFilmPointer}
                aria-label="下一张胶片"
              >
                ›
              </button>
            </div>

            <div className="film-strip" aria-label="该地点全部照片">
              <div className="film-perforation" aria-hidden="true">
                {Array.from({ length: 18 }, (_, index) => (
                  <span key={index} />
                ))}
              </div>
              <div className="film-frames" onWheel={handleFilmFramesWheel}>
                {filmScreenState.photos.map((photo, index) => (
                  <button
                    key={photo.id}
                    className={`film-frame ${index === filmScreenState.selectedIndex ? "active" : ""} ${
                      draggingPhotoId === photo.id ? "dragging" : ""
                    }`}
                    ref={index === filmScreenState.selectedIndex ? activeFilmFrameRef : undefined}
                    type="button"
                    draggable={canReorderPhotos}
                    onClick={() => selectFilmScreenPhoto(index)}
                    onDragStart={(event) => handleFilmFrameDragStart(event, photo.id)}
                    onDragOver={handleFilmFrameDragOver}
                    onDrop={(event) => handleFilmFrameDrop(event, photo.id)}
                    onDragEnd={() => setDraggingPhotoId(null)}
                    disabled={isReorderingPhotos}
                    aria-label={`选择 ${photo.filename}`}
                  >
                    <img src={`${API_BASE}${photo.thumb_url}`} alt={photo.filename} loading="lazy" />
                    <span>{new Date(photo.shot_at).toLocaleDateString()}</span>
                  </button>
                ))}
              </div>
              <div className="film-perforation" aria-hidden="true">
                {Array.from({ length: 18 }, (_, index) => (
                  <span key={index} />
                ))}
              </div>
            </div>
          </section>
        </div>
      )}
      {previewPhoto && (
        <div className="photo-preview" role="dialog" aria-modal="true" onClick={() => setPreviewPhotoState(null)}>
          <div className="photo-preview-content" onClick={(event) => event.stopPropagation()}>
            <div className="preview-actions">
              {canManagePhoto(previewPhoto) && (
                <button
                  className="delete-photo"
                  type="button"
                  disabled={isDeletingPhoto}
                  onClick={() => deletePreviewPhoto(previewPhoto)}
                >
                  {isDeletingPhoto ? "删除中" : "删除"}
                </button>
              )}
              <button className="preview-close" type="button" onClick={() => setPreviewPhotoState(null)}>
                关闭
              </button>
            </div>
            {canNavigatePreview && (
              <button
                className="preview-nav previous"
                type="button"
                onPointerDown={handlePreviousPreviewPointer}
                aria-label="预览上一张照片"
              >
                ‹
              </button>
            )}
            <div className="photo-preview-viewport" onWheel={handlePreviewWheel}>
              <img
                className={`preview-image ${previewZoom > 1 ? "zoomed" : ""}`}
                src={`${API_BASE}${previewPhoto.medium_url}`}
                alt={previewPhoto.filename}
                onPointerDown={handlePreviewDragStart}
                onPointerMove={handlePreviewDragMove}
                onPointerUp={handlePreviewDragEnd}
                onPointerCancel={handlePreviewDragEnd}
                style={{ transform: `translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})` }}
              />
            </div>
            {canNavigatePreview && (
              <button
                className="preview-nav next"
                type="button"
                onPointerDown={handleNextPreviewPointer}
                aria-label="预览下一张照片"
              >
                ›
              </button>
            )}
            <div className="preview-meta">
              <strong>{new Date(previewPhoto.shot_at).toLocaleDateString()}</strong>
              {previewPhoto.description && <span>{previewPhoto.description}</span>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function PlaceMap({
  city,
  cities,
  places,
  fallbackCenter,
  selectedPlace,
  selectedPlaceCity,
  selectedPlaceId,
  photos,
  onSelectPlace,
  onClearSelection,
  onOpenFilmScreen,
  onUploadToPlace,
  onCreateAtSearchHit
}: {
  city?: City;
  cities: City[];
  places: Place[];
  fallbackCenter?: [number, number];
  selectedPlace?: Place;
  selectedPlaceCity?: City;
  selectedPlaceId?: number;
  photos: Photo[];
  onSelectPlace: (place: Place) => void;
  onClearSelection: () => void;
  onOpenFilmScreen: (place: Place, city: City | undefined, placePhotos: Photo[], initialPhotoId?: number) => void;
  onUploadToPlace?: (place: Place) => void;
  onCreateAtSearchHit?: (hit: GeocodeHit) => Promise<void>;
}) {
  const [locationQuery, setLocationQuery] = useState("");
  const [locationStatus, setLocationStatus] = useState("");
  const [isLocating, setIsLocating] = useState(false);
  const [searchResults, setSearchResults] = useState<GeocodeHit[]>([]);
  const [activeSearchIndex, setActiveSearchIndex] = useState<number | null>(null);
  const [resolvedPlaces, setResolvedPlaces] = useState<ResolvedPlace[]>([]);
  const [selectedMarkerPosition, setSelectedMarkerPosition] = useState<MapMarkerPosition | null>(null);
  const [popoverPoint, setPopoverPoint] = useState<PopoverPoint | null>(null);
  const mapNodeRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerLayerRef = useRef<L.LayerGroup | null>(null);
  const searchLayerRef = useRef<L.LayerGroup | null>(null);
  const searchMarkersRef = useRef<L.Marker[]>([]);
  const searchRequestIdRef = useRef(0);
  const preserveViewAfterBlankClickRef = useRef(false);
  const selectedPlacePhotos = selectedPlace ? photos.filter((photo) => photo.place_id === selectedPlace.id) : [];
  const visiblePopoverPhotos = selectedPlacePhotos.slice(0, POPOVER_COLLAPSED_PHOTO_COUNT);
  const remainingPopoverPhotoCount = Math.max(0, selectedPlacePhotos.length - POPOVER_COLLAPSED_PHOTO_COUNT);
  const filmScreenTriggerLabel = remainingPopoverPhotoCount > 0 ? `+${remainingPopoverPhotoCount}` : "+";
  const cityById = useMemo(() => new Map(cities.map((item) => [item.id, item])), [cities]);
  const selectedResolvedPlace = selectedPlace
    ? resolvedPlaces.find((item) => item.place.id === selectedPlace.id)
    : undefined;

  function focusSearchResult(index: number, hits: GeocodeHit[] = searchResults) {
    const hit = hits[index];
    const map = mapRef.current;
    if (!hit || !map) return;
    searchMarkersRef.current.forEach((marker, markerIndex) => marker.setIcon(createSearchPinIcon(markerIndex + 1, markerIndex === index)));
    setActiveSearchIndex(index);
    map.setView([hit.lat, hit.lng], Math.max(map.getZoom(), 15));
    setLocationStatus(`已定位：${hit.name}`);
  }

  async function submitLocationSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const map = mapRef.current;
    const searchLayer = searchLayerRef.current;
    if (!map || !searchLayer) return;

    setIsLocating(true);
    setLocationStatus("");
    const requestId = ++searchRequestIdRef.current;
    try {
      const hits = await geocodeLocations({
        city: city?.name,
        province: city?.province,
        query: locationQuery
      });
      if (requestId !== searchRequestIdRef.current) return;
      preserveViewAfterBlankClickRef.current = false;
      searchLayer.clearLayers();
      searchMarkersRef.current = hits.map((hit, index) => {
        const marker = L.marker([hit.lat, hit.lng], {
          icon: createSearchPinIcon(index + 1, hits.length === 1),
          bubblingMouseEvents: false
        }).addTo(searchLayer);
        marker.bindPopup(() => {
          const content = document.createElement("div");
          content.className = "map-search-popup";
          const title = document.createElement("strong");
          title.textContent = hit.name;
          content.append(title);
          const detail = document.createElement("span");
          detail.textContent = hit.detail || "高德未提供详细地址";
          content.append(detail);
          if (onCreateAtSearchHit) {
            const createButton = document.createElement("button");
            createButton.type = "button";
            createButton.textContent = "创建地址";
            createButton.addEventListener("click", async (event) => {
              event.stopPropagation();
              createButton.disabled = true;
              try { await onCreateAtSearchHit(hit); } finally { createButton.disabled = false; }
            });
            content.append(createButton);
          }
          return content;
        });
        marker.on("click", () => {
          focusSearchResult(index, hits);
          marker.openPopup();
        });
        return marker;
      });
      setSearchResults(hits);
      if (hits.length === 1) {
        focusSearchResult(0, hits);
      } else {
        setActiveSearchIndex(null);
        map.fitBounds(L.latLngBounds(hits.map((hit) => [hit.lat, hit.lng])), { padding: [36, 36], maxZoom: 13 });
        setLocationStatus(`找到 ${hits.length} 个地点，请从列表或地图上选择`);
      }
    } catch (err) {
      if (requestId === searchRequestIdRef.current) {
        setLocationStatus(err instanceof Error ? err.message : "定位失败");
      }
    } finally {
      if (requestId === searchRequestIdRef.current) setIsLocating(false);
    }
  }

  useEffect(() => {
    if (!mapNodeRef.current || mapRef.current) return;
    const firstPlace = places[0];
    const initialCenter: L.LatLngExpression =
      city && typeof city.center_lat === "number" && typeof city.center_lng === "number"
        ? [city.center_lat, city.center_lng]
        : fallbackCenter
          ? fallbackCenter
        : firstPlace && typeof firstPlace.lat === "number" && typeof firstPlace.lng === "number"
          ? [firstPlace.lat, firstPlace.lng]
          : [32.06, 118.78];

    const map = L.map(mapNodeRef.current, {
      zoomControl: false,
      attributionControl: true,
      minZoom: 6,
      maxZoom: 17,
      maxBounds: CHINA_MAP_BOUNDS,
      maxBoundsViscosity: 1,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 180
    }).setView(initialCenter, 12);
    applyMapBounds(map);

    L.tileLayer("https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}", {
      subdomains: ["1", "2", "3", "4"],
      minZoom: 6,
      maxZoom: 17,
      attribution: "&copy; 高德地图"
    }).addTo(map);

    const markerLayer = L.layerGroup().addTo(map);
    const searchLayer = L.layerGroup().addTo(map);
    const removeRotatedPhoneMapPan = installRotatedPhoneMapPan(map, mapNodeRef.current);
    mapRef.current = map;
    markerLayerRef.current = markerLayer;
    searchLayerRef.current = searchLayer;

    return () => {
      removeRotatedPhoneMapPan();
      map.remove();
      mapRef.current = null;
      markerLayerRef.current = null;
      searchLayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const handleMapClick = () => {
      preserveViewAfterBlankClickRef.current = true;
      onClearSelection();
      setLocationStatus("");
    };

    map.on("click", handleMapClick);
    return () => {
      map.off("click", handleMapClick);
    };
  }, [onClearSelection]);

  useEffect(() => {
    searchRequestIdRef.current += 1;
    setIsLocating(false);
    preserveViewAfterBlankClickRef.current = false;
    searchLayerRef.current?.clearLayers();
    searchMarkersRef.current = [];
    setSearchResults([]);
    setActiveSearchIndex(null);
    setLocationQuery("");
    setLocationStatus("");
  }, [city?.id]);

  useEffect(() => {
    let cancelled = false;

    async function resolveVisiblePlaces() {
      const resolved = await Promise.all(
        places.map(async (place) => {
          if (typeof place.lat === "number" && typeof place.lng === "number") {
            return { place, lat: place.lat, lng: place.lng, label: place.name };
          }

          const placeCity = cityById.get(place.city_id) ?? city;
          try {
            const hit = await geocodeLocation({
              city: placeCity?.name,
              province: placeCity?.province,
              query: place.name
            });
            return { place, lat: hit.lat, lng: hit.lng, label: hit.label };
          } catch {
            return undefined;
          }
        })
      );

      if (!cancelled) {
        setResolvedPlaces(resolved.filter((item): item is ResolvedPlace => Boolean(item)));
      }
    }

    setResolvedPlaces([]);
    void resolveVisiblePlaces();

    return () => {
      cancelled = true;
    };
  }, [city, cityById, places]);

  useEffect(() => {
    if (selectedPlace) {
      preserveViewAfterBlankClickRef.current = false;
    } else {
      setSelectedMarkerPosition(null);
      setPopoverPoint(null);
    }
  }, [selectedPlace?.id]);

  useEffect(() => {
    const map = mapRef.current;
    const searchLayer = searchLayerRef.current;
    if (!map || !searchLayer || !selectedPlace) return;

    const zoomToPlace = (position: [number, number], label: string, showTemporaryPin: boolean) => {
      searchLayer.clearLayers();
      searchMarkersRef.current = [];
      setSearchResults([]);
      setActiveSearchIndex(null);
      if (showTemporaryPin) {
        L.marker(position, {
          icon: createPhotoPinIcon(true),
          bubblingMouseEvents: false
        })
          .bindTooltip(label)
          .addTo(searchLayer);
      }
      map.setView(position, 15);
      setSelectedMarkerPosition({ lat: position[0], lng: position[1], label });
      setLocationStatus("已定位到地点附近");
    };

    if (selectedResolvedPlace) {
      zoomToPlace([selectedResolvedPlace.lat, selectedResolvedPlace.lng], selectedResolvedPlace.label, false);
      return;
    }

    if (typeof selectedPlace.lat === "number" && typeof selectedPlace.lng === "number") {
      zoomToPlace([selectedPlace.lat, selectedPlace.lng], selectedPlace.name, false);
      return;
    }

    setLocationStatus("");
    geocodeLocation({
      city: selectedPlaceCity?.name ?? city?.name,
      province: selectedPlaceCity?.province ?? city?.province,
      query: selectedPlace.name
    })
      .then((hit) => zoomToPlace([hit.lat, hit.lng], hit.label, true))
      .catch((err) => setLocationStatus(err instanceof Error ? err.message : "定位失败"));
  }, [city, selectedPlace, selectedPlaceCity, selectedResolvedPlace]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedMarkerPosition) {
      setPopoverPoint(null);
      return;
    }

    const updatePoint = () => {
      const point = map.latLngToContainerPoint([selectedMarkerPosition.lat, selectedMarkerPosition.lng]);
      const container = map.getContainer();
      const minX = 188;
      const maxX = Math.max(minX, container.clientWidth - minX);
      const x = Math.min(Math.max(point.x, minX), maxX);
      const placement = point.y > 260 ? "top" : "bottom";
      const y = placement === "top" ? point.y : Math.min(point.y + 48, container.clientHeight - 24);
      setPopoverPoint({ x, y, placement });
    };

    updatePoint();
    map.on("move zoom", updatePoint);
    return () => {
      map.off("move zoom", updatePoint);
    };
  }, [selectedMarkerPosition]);

  useEffect(() => {
    const map = mapRef.current;
    const markerLayer = markerLayerRef.current;
    if (!map || !markerLayer) return;

    const bounds = L.latLngBounds([]);
    applyMapBounds(map);
    resolvedPlaces.forEach(({ lat, lng }) => bounds.extend([lat, lng]));

    const drawMarkers = () => {
      markerLayer.clearLayers();
      const groups: { places: ResolvedPlace[]; point: L.Point }[] = [];
      for (const item of resolvedPlaces) {
        if (item.place.id === selectedPlaceId) continue;
        const point = map.project([item.lat, item.lng]);
        const group = groups.find(({ point: center }) => center.distanceTo(point) < 64);
        if (group) {
          group.places.push(item);
          group.point = L.point(
            (group.point.x * (group.places.length - 1) + point.x) / group.places.length,
            (group.point.y * (group.places.length - 1) + point.y) / group.places.length
          );
        } else {
          groups.push({ places: [item], point });
        }
      }

      for (const group of groups) {
        if (group.places.length === 1) {
          const { place, lat, lng } = group.places[0];
          const marker = L.marker([lat, lng], { icon: createPhotoPinIcon(), bubblingMouseEvents: false });
          marker.on("click", () => onSelectPlace(place));
          marker.bindTooltip(place.name);
          marker.addTo(markerLayer);
          continue;
        }
        const center = map.unproject(group.point);
        const marker = L.marker(center, {
          icon: L.divIcon({
            className: "map-place-cluster",
            html: `<span>${group.places.length}</span>`,
            iconSize: [46, 46],
            iconAnchor: [23, 23]
          }),
          bubblingMouseEvents: false
        });
        marker.bindTooltip(`${group.places.length} 个地点，点击查看`);
        marker.on("click", () => {
          if (map.getZoom() < map.getMaxZoom()) {
            map.setView(center, Math.min(map.getMaxZoom(), map.getZoom() + 2));
            return;
          }
          const list = document.createElement("div");
          list.className = "map-cluster-list";
          for (const { place } of group.places) {
            const button = document.createElement("button");
            button.type = "button";
            const placeCity = cityById.get(place.city_id);
            button.textContent = placeCity ? `${placeCity.name} / ${place.name}` : place.name;
            button.addEventListener("click", () => {
              marker.closePopup();
              onSelectPlace(place);
            });
            list.append(button);
          }
          marker.bindPopup(list).openPopup();
        });
        marker.addTo(markerLayer);
      }

      const selected = resolvedPlaces.find(({ place }) => place.id === selectedPlaceId);
      if (selected) {
        const marker = L.marker([selected.lat, selected.lng], {
          icon: createPhotoPinIcon(true), bubblingMouseEvents: false, zIndexOffset: 1000
        });
        marker.on("click", () => onSelectPlace(selected.place));
        marker.bindTooltip(selected.place.name);
        marker.addTo(markerLayer);
      }
    };
    drawMarkers();
    map.on("zoomend", drawMarkers);

    if (preserveViewAfterBlankClickRef.current || selectedPlaceId) {
      return () => { map.off("zoomend", drawMarkers); };
    }

    const cityCenterLat = city?.center_lat;
    const cityCenterLng = city?.center_lng;
    const cityCenter: L.LatLngExpression | undefined =
      typeof cityCenterLat === "number" && typeof cityCenterLng === "number"
        ? [cityCenterLat, cityCenterLng]
        : fallbackCenter;

    if (cityCenter) {
      map.setView(cityCenter, 11);
      return () => { map.off("zoomend", drawMarkers); };
    }

    if (resolvedPlaces.length > 1 && bounds.isValid()) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
    } else if (resolvedPlaces.length === 1) {
      map.setView([resolvedPlaces[0].lat, resolvedPlaces[0].lng], 13);
    } else if (city) {
      geocodeLocation({
        city: city.name,
        province: city.province,
        query: city.name
      })
        .then((hit) => map.setView([hit.lat, hit.lng], 11))
        .catch(() => undefined);
    }
    return () => { map.off("zoomend", drawMarkers); };
  }, [city, cityById, fallbackCenter, resolvedPlaces, selectedPlaceId, onSelectPlace]);

  return (
    <div className="city-map-wrap">
      <form className="map-search" onSubmit={submitLocationSearch}>
        <input
          value={locationQuery}
          onChange={(event) => {
            searchRequestIdRef.current += 1;
            setIsLocating(false);
            setLocationQuery(event.target.value);
            setSearchResults([]);
            setActiveSearchIndex(null);
            setLocationStatus("");
            searchLayerRef.current?.clearLayers();
            searchMarkersRef.current = [];
          }}
          placeholder={city ? "输入地点，如 玄武湖" : "输入城市或地点，如 苏州"}
          aria-label="输入地点"
        />
        <button type="submit" disabled={isLocating}>
          {isLocating ? "定位中" : "定位"}
        </button>
        {locationStatus && <span role="status">{locationStatus}</span>}
        {searchResults.length > 0 && <div className="map-search-results" role="listbox" aria-label="定位结果">
          {searchResults.map((hit, index) => <button
            key={`${hit.name}-${hit.lat}-${hit.lng}-${index}`}
            type="button"
            role="option"
            aria-selected={activeSearchIndex === index}
            className={`map-search-result${activeSearchIndex === index ? " active" : ""}`}
            onClick={() => focusSearchResult(index)}
          >
            <b>{index + 1}</b>
            <span>
              <strong>{hit.name || hit.label}</strong>
              <small>{hit.detail || "高德未提供详细地址"}</small>
            </span>
          </button>)}
        </div>}
      </form>
      <div ref={mapNodeRef} className="city-map" />
      {selectedPlace && popoverPoint && (
        <section
          className={`place-photo-popover ${popoverPoint.placement === "bottom" ? "below" : ""}`}
          style={{ left: popoverPoint.x, top: popoverPoint.y }}
          onClick={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="place-popover-top">
            <div className="place-popover-heading">
              <span>{selectedPlaceCity?.province ? `${selectedPlaceCity.province} / ${selectedPlaceCity.name}` : selectedPlaceCity?.name}</span>
              <strong>{selectedPlace.name}</strong>
            </div>
            {onUploadToPlace && <button className="place-popover-upload" type="button" onClick={() => onUploadToPlace(selectedPlace)}>上传</button>}
          </div>
          {selectedPlacePhotos.length > 0 ? (
            <div className="place-popover-photos">
              {visiblePopoverPhotos.map((photo) => (
                <button
                  key={photo.id}
                  className="place-popover-photo"
                  type="button"
                  onClick={() => onOpenFilmScreen(selectedPlace, selectedPlaceCity, selectedPlacePhotos, photo.id)}
                  aria-label={`打开 ${photo.filename} 的胶片大屏`}
                >
                  <img src={`${API_BASE}${photo.thumb_url}`} alt={photo.filename} loading="lazy" />
                  <span>{new Date(photo.shot_at).toLocaleDateString()}</span>
                </button>
              ))}
              {selectedPlacePhotos.length > 0 && (
                <button
                  className="place-photo-more"
                  type="button"
                  onClick={() => onOpenFilmScreen(selectedPlace, selectedPlaceCity, selectedPlacePhotos)}
                  aria-label="打开胶片大屏"
                >
                  {filmScreenTriggerLabel}
                </button>
              )}
            </div>
          ) : (
            <p className="place-popover-empty">这个地点还没有照片</p>
          )}
        </section>
      )}
    </div>
  );
}

function photoWallSeed(photo: Photo, shuffleKey: number) {
  const source = `${shuffleKey}:${photo.id}:${photo.place_id}:${photo.shot_at}:${photo.filename}`;
  let hash = 0;
  for (const char of source) {
    hash = (hash * 31 + char.charCodeAt(0)) % 1000003;
  }
  return hash;
}

function arrangePhotoWallPhotos(photos: Photo[], shuffleKey: number) {
  const remaining = [...photos].sort((left, right) => {
    const seedDifference = photoWallSeed(left, shuffleKey) - photoWallSeed(right, shuffleKey);
    if (seedDifference !== 0) return seedDifference;
    return right.id - left.id;
  });
  const arranged: Photo[] = [];

  while (remaining.length > 0) {
    const previousPlaceId = arranged.length > 0 ? arranged[arranged.length - 1].place_id : undefined;
    const nextIndex = remaining.findIndex((photo) => photo.place_id !== previousPlaceId);
    const [nextPhoto] = remaining.splice(nextIndex >= 0 ? nextIndex : 0, 1);
    arranged.push(nextPhoto);
  }

  return arranged;
}

function PhotoWallView({
  photos,
  cities,
  places,
  isLoading,
  shuffleKey
}: {
  photos: Photo[];
  cities: City[];
  places: Place[];
  isLoading: boolean;
  shuffleKey: number;
}) {
  const [wallPreviewIndex, setWallPreviewIndex] = useState<number | null>(null);
  const [wallPreviewZoom, setWallPreviewZoom] = useState(1);
  const [wallCityId, setWallCityId] = useState("");
  const [wallPlaceId, setWallPlaceId] = useState("");
  const [wallOrder, setWallOrder] = useState<"random" | "newest" | "oldest">("random");
  const cityById = useMemo(() => new Map(cities.map((city) => [city.id, city])), [cities]);
  const placeById = useMemo(() => new Map(places.map((place) => [place.id, place])), [places]);
  const wallPlaces = places.filter((place) => !wallCityId || place.city_id === Number(wallCityId));
  const wallPhotos = useMemo(() => {
    const filtered = photos.filter((photo) =>
      (!wallCityId || photo.city_id === Number(wallCityId))
      && (!wallPlaceId || photo.place_id === Number(wallPlaceId))
    );
    if (wallOrder === "random") return arrangePhotoWallPhotos(filtered, shuffleKey);
    return filtered.sort((left, right) => {
      const dateDifference = left.shot_at.localeCompare(right.shot_at);
      return (wallOrder === "newest" ? -dateDifference : dateDifference) || right.id - left.id;
    });
  }, [photos, shuffleKey, wallCityId, wallPlaceId, wallOrder]);
  const previewPhoto = wallPreviewIndex === null ? null : wallPhotos[wallPreviewIndex] ?? null;

  useEffect(() => {
    setWallPreviewZoom(1);
  }, [previewPhoto?.id]);

  useEffect(() => {
    if (!previewPhoto) return;
    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousBodyOverflow;
    };
  }, [previewPhoto]);

  function wallPhotoLocation(photo: Photo) {
    const city = cityById.get(photo.city_id);
    const place = placeById.get(photo.place_id);
    const cityLabel = city ? (city.province ? `${city.province} / ${city.name}` : city.name) : "未知城市";
    return place ? `${cityLabel} · ${place.name}` : cityLabel;
  }

  function showPreviousWallPhoto() {
    setWallPreviewIndex((index) => {
      if (index === null || wallPhotos.length === 0) return index;
      return (index - 1 + wallPhotos.length) % wallPhotos.length;
    });
  }

  function showNextWallPhoto() {
    setWallPreviewIndex((index) => {
      if (index === null || wallPhotos.length === 0) return index;
      return (index + 1) % wallPhotos.length;
    });
  }

  function handleWallPreviewWheel(event: WheelEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    const zoomStep = event.deltaY < 0 ? 0.14 : -0.14;
    setWallPreviewZoom((value) => Math.min(5, Math.max(1, Number((value + zoomStep).toFixed(2)))));
  }

  return (
    <section className="photo-wall">
      <header className="photo-wall-hero">
        <div>
          <span>Photo Wall</span>
          <h2>照片墙</h2>
        </div>
        <strong>{isLoading ? "加载中" : `${wallPhotos.length} 张照片`}</strong>
      </header>
      <div className="photo-wall-filters" aria-label="筛选照片">
        <label>城市
          <select value={wallCityId} onChange={(event) => {
            setWallCityId(event.target.value);
            setWallPlaceId("");
            setWallPreviewIndex(null);
          }}>
            <option value="">全部城市</option>
            {cities.map((city) => <option key={city.id} value={city.id}>{city.province ? `${city.province} / ${city.name}` : city.name}</option>)}
          </select>
        </label>
        <label>地点
          <select value={wallPlaceId} onChange={(event) => {
            setWallPlaceId(event.target.value);
            setWallPreviewIndex(null);
          }}>
            <option value="">全部地点</option>
            {wallPlaces.map((place) => <option key={place.id} value={place.id}>{wallCityId ? place.name : `${cityById.get(place.city_id)?.name ?? "未知城市"} / ${place.name}`}</option>)}
          </select>
        </label>
        <label>排序
          <select value={wallOrder} onChange={(event) => {
            setWallOrder(event.target.value as "random" | "newest" | "oldest");
            setWallPreviewIndex(null);
          }}>
            <option value="random">每次随机</option>
            <option value="newest">拍摄日期：新到旧</option>
            <option value="oldest">拍摄日期：旧到新</option>
          </select>
        </label>
      </div>

      {wallPhotos.length > 0 ? (
        <div className="photo-wall-grid" aria-label="全部照片">
          {wallPhotos.map((photo, index) => (
            <button
              key={photo.id}
              className="photo-wall-card"
              type="button"
              style={{ "--tilt": `${((index % 5) - 2) * 0.8}deg` } as CSSProperties}
              onClick={() => setWallPreviewIndex(index)}
            >
              <img src={`${API_BASE}${photo.thumb_url}`} alt={photo.filename} loading="lazy" />
              <span>{new Date(photo.shot_at).toLocaleDateString()}</span>
              <strong>{wallPhotoLocation(photo)}</strong>
            </button>
          ))}
        </div>
      ) : (
        <p className="photo-wall-empty">{isLoading ? "正在整理照片..." : wallCityId || wallPlaceId ? "这里还没有照片" : "还没有照片"}</p>
      )}

      {previewPhoto && (
        <div className="photo-wall-viewer" role="dialog" aria-modal="true" onClick={() => setWallPreviewIndex(null)}>
          <button
            className="photo-wall-viewer-nav previous"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              showPreviousWallPhoto();
            }}
            aria-label="上一张照片"
          >
            ‹
          </button>
          <section
            className="photo-wall-viewer-panel"
            onClick={(event) => event.stopPropagation()}
            onWheel={handleWallPreviewWheel}
          >
            <header>
              <div>
                <span>{wallPhotoLocation(previewPhoto)}</span>
                <strong>{new Date(previewPhoto.shot_at).toLocaleDateString()}</strong>
              </div>
              <button type="button" onClick={() => setWallPreviewIndex(null)}>
                关闭
              </button>
            </header>
            <img
              className={wallPreviewZoom > 1 ? "zoomed" : ""}
              src={`${API_BASE}${previewPhoto.medium_url}`}
              alt={previewPhoto.filename}
              style={{ transform: `scale(${wallPreviewZoom})` }}
            />
          </section>
          <button
            className="photo-wall-viewer-nav next"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              showNextWallPhoto();
            }}
            aria-label="下一张照片"
          >
            ›
          </button>
        </div>
      )}
    </section>
  );
}

function ShareView() {
  const [status, setStatus] = useState<ShareStatus | null>(null);
  const [invitations, setInvitations] = useState<ShareInvitation[]>([]);
  const [issued, setIssued] = useState<NewShareInvitation | null>(null);
  const [role, setRole] = useState<"guest" | "collaborator">("guest");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function refreshShare() {
    const [nextStatus, nextInvitations] = await Promise.all([api.shareStatus(), api.invitations()]);
    setStatus(nextStatus);
    setInvitations(nextInvitations);
  }

  useEffect(() => {
    void refreshShare().catch((error) => setMessage(error instanceof Error ? error.message : "分享状态加载失败"));
  }, []);

  async function start() {
    setBusy(true);
    setMessage("");
    try {
      setStatus(await api.startShare());
      await refreshShare();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "启动分享失败");
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    setBusy(true);
    setMessage("");
    try {
      setStatus(await api.stopShare());
      setIssued(null);
      await refreshShare();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "停止分享失败");
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const next = await api.createInvitation({ label: label.trim(), role });
      setIssued(next);
      setLabel("");
      await refreshShare();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "生成访问码失败");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: number) {
    setBusy(true);
    try {
      await api.revokeInvitation(id);
      await refreshShare();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "撤销邀请失败");
    } finally {
      setBusy(false);
    }
  }

  async function renew(id: number) {
    setBusy(true);
    setMessage("");
    try {
      setIssued(await api.renewInvitation(id));
      await refreshShare();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "重新邀请失败");
    } finally {
      setBusy(false);
    }
  }

  async function deleteIdentity(invite: ShareInvitation) {
    if (!window.confirm(`删除“${invite.label}”的身份？该身份会立即失去访问权限，照片和地点会保留。`)) return;
    setBusy(true);
    setMessage("");
    try {
      await api.deleteIdentity(invite.id);
      if (issued?.id === invite.id) setIssued(null);
      await refreshShare();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "删除身份失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="share-panel">
      <h2>分享觅光</h2>
      <div className="backup-panel">
        <strong>本机完整备份</strong>
        <p>下载数据库、原图和网页预览图。请将备份文件保存在安全的位置。</p>
        <a className="backup-download" href="/api/backups/export">下载完整备份</a>
      </div>
      <p>访客只能浏览预览图，不能使用下载和修改功能。共创者可以添加内容，并管理自己创建的地点和照片。</p>
      <p>分享期间，请保持电脑和觅光运行。停止分享会立即使访问码与已登录的访客失效。</p>
      {message && <p className="notice error" role="alert">{message}</p>}
      {status?.active ? (
        <>
          <div className="share-url"><strong>分享网址</strong><a href={status.url ?? "#"} target="_blank" rel="noreferrer">{status.url}</a></div>
          <form onSubmit={create} className="share-form">
            <label>访问身份<select value={role} onChange={(event) => setRole(event.target.value as "guest" | "collaborator")}>
              <option value="guest">访客 · 仅浏览</option>
              <option value="collaborator">共创 · 可添加内容</option>
            </select></label>
            <label>邀请备注<input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="例如：小明" maxLength={128} required /></label>
            <button type="submit" disabled={busy}>生成一次性访问码</button>
          </form>
          {issued && <div className="share-code" role="status">
            <strong>{issued.label}的访问码（只显示这一次）</strong>
            <code>{issued.code}</code>
            <button type="button" onClick={() => void navigator.clipboard.writeText(`${issued.url}\n访问码：${issued.code}`)}>复制网址和访问码</button>
          </div>}
          <button type="button" className="share-stop" onClick={() => void stop()} disabled={busy}>停止分享</button>
        </>
      ) : (
        <button type="button" onClick={() => void start()} disabled={busy}>{busy ? "正在启动分享..." : "开始分享"}</button>
      )}
      {invitations.length > 0 && <div className="share-invitations">
        <h3>邀请记录</h3>
        {invitations.map((invite) => <div key={invite.id} className="share-invitation">
          <span>{invite.label} · {invite.role === "guest" ? "访客" : "共创"} · {invite.revoked ? "已停止" : invite.redeemed ? "已使用" : "未使用"}</span>
          <div className="share-invitation-actions">
            {invite.revoked
              ? <button type="button" onClick={() => void renew(invite.id)} disabled={busy || !status?.active}>重新邀请</button>
              : <button type="button" onClick={() => void revoke(invite.id)} disabled={busy}>撤销</button>}
            <button type="button" className="share-delete-identity" onClick={() => void deleteIdentity(invite)} disabled={busy}>删除身份</button>
          </div>
        </div>)}
      </div>}
    </section>
  );
}

function AddView({
  cities,
  places,
  viewerRole,
  uploadTarget,
  placePrefill,
  onChanged,
  onNotice
}: {
  cities: City[];
  places: Place[];
  viewerRole: Viewer["role"];
  uploadTarget: UploadTarget | null;
  placePrefill: PlacePrefill | null;
  onChanged: () => void;
  onNotice: (message: string, type?: NoticeType) => void;
}) {
  return (
    <section className="add-grid">
      <CreateCityForm onNotice={onNotice} onChanged={onChanged} />
      <CreatePlaceForm cities={cities} prefill={placePrefill} onNotice={onNotice} onChanged={onChanged} />
      <UploadForm cities={cities} places={places} viewerRole={viewerRole} uploadTarget={uploadTarget} onChanged={onChanged} />
    </section>
  );
}

function CreateCityForm({
  onChanged,
  onNotice
}: {
  onChanged: () => void;
  onNotice: (message: string, type?: NoticeType) => void;
}) {
  const [province, setProvince] = useState("");
  const cityOptions = citiesForProvince(province);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const cityName = String(form.get("name"));
    const center = cityMapCenter(cityName, province);
    try {
      await api.createCity({
        name: cityName,
        province,
        center_lat: center?.[0],
        center_lng: center?.[1]
      });
      formElement.reset();
      setProvince("");
      onNotice("城市已创建", "success");
      onChanged();
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "城市创建失败");
    }
  }

  return (
    <form className="panel stack" onSubmit={submit}>
      <h2>城市</h2>
      <select
        name="province"
        value={province}
        onChange={(event) => setProvince(event.target.value)}
        required
      >
        <option value="">选择省份</option>
        {CHINA_LOCATIONS.map((item) => (
          <option key={item.province} value={item.province}>
            {item.province}
          </option>
        ))}
      </select>
      <select name="name" required disabled={!province}>
        <option value="">选择城市</option>
        {cityOptions.map((city) => (
          <option key={city} value={city}>
            {city}
          </option>
        ))}
      </select>
      <button type="submit">创建城市</button>
    </form>
  );
}

function CreatePlaceForm({
  cities,
  prefill,
  onChanged,
  onNotice
}: {
  cities: City[];
  prefill: PlacePrefill | null;
  onChanged: () => void;
  onNotice: (message: string, type?: NoticeType) => void;
}) {
  const [cityId, setCityId] = useState("");
  const [placeName, setPlaceName] = useState("");
  const [coordinates, setCoordinates] = useState<{ cityId: number; lat: number; lng: number } | null>(null);

  useEffect(() => {
    if (!prefill) return;
    setCityId(String(prefill.cityId));
    setPlaceName(prefill.name);
    setCoordinates({ cityId: prefill.cityId, lat: prefill.lat, lng: prefill.lng });
  }, [prefill?.key]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      await api.createPlace({
        city_id: Number(form.get("city_id")),
        name: String(form.get("name")),
        description: String(form.get("description") || ""),
        ...(coordinates && Number(form.get("city_id")) === coordinates.cityId
          ? { lat: coordinates.lat, lng: coordinates.lng } : {})
      });
      formElement.reset();
      setCityId("");
      setPlaceName("");
      setCoordinates(null);
      onNotice("地点已创建", "success");
      onChanged();
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "地点创建失败");
    }
  }

  return (
    <form className="panel stack" onSubmit={submit}>
      <h2>地点</h2>
      <select name="city_id" value={cityId} onChange={(event) => {
        setCityId(event.target.value);
        if (Number(event.target.value) !== coordinates?.cityId) setCoordinates(null);
      }} required>
        <option value="">选择城市</option>
        {cities.map((city) => (
          <option key={city.id} value={city.id}>
            {city.name}
          </option>
        ))}
      </select>
      <input name="name" value={placeName} onChange={(event) => setPlaceName(event.target.value)} placeholder="地点名" required />
      <textarea name="description" placeholder="备注" />
      <button type="submit">创建地点</button>
    </form>
  );
}

function UploadForm({
  cities,
  places,
  viewerRole,
  uploadTarget,
  onChanged
}: {
  cities: City[];
  places: Place[];
  viewerRole: Viewer["role"];
  uploadTarget: UploadTarget | null;
  onChanged: () => void;
}) {
  const [selectedUploadCityId, setSelectedUploadCityId] = useState("");
  const [selectedUploadPlaceId, setSelectedUploadPlaceId] = useState("");
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadFeedback, setUploadFeedback] = useState<UploadFeedback | null>(null);
  const uploadPlaceOptions = places.filter(
    (place) => !selectedUploadCityId || place.city_id === Number(selectedUploadCityId)
  );

  useEffect(() => {
    if (!uploadTarget) return;
    setSelectedUploadCityId(String(uploadTarget.cityId));
    setSelectedUploadPlaceId(String(uploadTarget.placeId));
    setUploadFeedback(null);
    document.getElementById("upload-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [uploadTarget?.key]);

  function moveFile(index: number, direction: -1 | 1) {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= selectedFiles.length) return;
    const next = [...selectedFiles];
    [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
    setSelectedFiles(next);
  }

  useEffect(() => {
    if (uploadFeedback?.type !== "success") return;
    const timeoutId = window.setTimeout(() => setUploadFeedback(null), SUCCESS_FEEDBACK_DURATION_MS);
    return () => window.clearTimeout(timeoutId);
  }, [uploadFeedback]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const source = new FormData(formElement);
    const form = new FormData();
    for (const file of selectedFiles) {
      form.append("files", file);
    }

    const cityId = selectedUploadCityId;
    const placeId = selectedUploadPlaceId;
    if (!cityId) {
      setUploadFeedback({ type: "error", title: "还不能上传", detail: "请选择已有城市。" });
      return;
    }
    if (!placeId) {
      setUploadFeedback({ type: "error", title: "还不能上传", detail: "请选择已有地点。" });
      return;
    }
    if (!selectedFiles.length) {
      setUploadFeedback({ type: "error", title: "还不能上传", detail: "请先选择照片。" });
      return;
    }

    const selectedCity = cities.find((city) => city.id === Number(cityId));
    const selectedPlace = places.find((place) => place.id === Number(placeId));
    const cityLabel = selectedCity ? selectedCity.name : "所选城市";
    const placeLabel = selectedPlace ? selectedPlace.name : "所选地点";

    form.append("city_id", cityId);
    form.append("place_id", placeId);
    const shotAt = String(source.get("shot_at") || "");
    if (shotAt) form.append("shot_at", shotAt);

    setIsUploading(true);
    setUploadFeedback({
      type: "working",
      title: "正在上传照片",
      detail: "正在保存原片并生成网页预览，请稍等。"
    });

    let uploaded: Photo[] = [];
    try {
      if (viewerRole === "collaborator") {
        for (const [index, file] of selectedFiles.entries()) {
          setUploadFeedback({ type: "working", title: `正在上传 ${index + 1}/${selectedFiles.length}`, detail: file.name });
          const next = await api.uploadSharedPhoto(file, Number(cityId), Number(placeId), shotAt || undefined, (sent) => {
            setUploadFeedback({ type: "working", title: `正在上传 ${index + 1}/${selectedFiles.length}`, detail: `${file.name} · ${Math.round(sent / file.size * 100)}%` });
          });
          uploaded = [...uploaded, ...next];
          onChanged();
        }
      } else {
        uploaded = await api.uploadPhotos(form);
      }
      formElement.reset();
      setSelectedFiles([]);
      setUploadFeedback({
        type: "success",
        title: `上传成功：${uploaded.length} 张照片`,
        detail: `已保存到 ${cityLabel} / ${placeLabel}。`
      });
      onChanged();
    } catch (err) {
      const message = err instanceof Error ? err.message : "照片上传失败";
      if (uploaded.length) {
        setSelectedFiles(selectedFiles.slice(uploaded.length));
        formElement.querySelector<HTMLInputElement>('input[type="file"]')!.value = "";
      }
      setUploadFeedback({ type: "error", title: uploaded.length ? `已上传 ${uploaded.length} 张，其余失败` : "上传失败", detail: message });
    } finally {
      setIsUploading(false);
    }
  }

  return (
    <form id="upload-panel" className="panel stack wide" onSubmit={submit} aria-busy={isUploading}>
      <h2>上传</h2>
      {uploadFeedback && (
        <div
          className={`upload-feedback ${uploadFeedback.type}`}
          role={uploadFeedback.type === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          <strong>{uploadFeedback.title}</strong>
          <span>{uploadFeedback.detail}</span>
        </div>
      )}
      <label>
        城市
        <select
          name="city_id"
          value={selectedUploadCityId}
          onChange={(event) => {
            setSelectedUploadCityId(event.target.value);
            setSelectedUploadPlaceId("");
            setUploadFeedback(null);
          }}
          disabled={isUploading}
          required
        >
          <option value="">选择已有城市</option>
          {cities.map((city) => (
            <option key={city.id} value={city.id}>
              {city.province ? `${city.province} / ${city.name}` : city.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        地点
        <select name="place_id" value={selectedUploadPlaceId} onChange={(event) => setSelectedUploadPlaceId(event.target.value)} disabled={isUploading} required>
          <option value="">选择已有地点</option>
          {uploadPlaceOptions.map((place) => (
            <option key={place.id} value={place.id}>
              {place.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        拍摄日期
        <input name="shot_at" type="date" disabled={isUploading} />
        <small>留空时读取每张照片的拍摄日期；无法读取时请填写统一日期。</small>
      </label>
      <label>
        照片
        <input
          name="files"
          type="file"
          accept=".jpg,.jpeg,.png,.webp,.heic,.heif,.nef,.raw,.dng,.arw,.cr2,.cr3,.raf,.orf,.rw2"
          disabled={isUploading}
          multiple
          onChange={(event) => setSelectedFiles(Array.from(event.target.files ?? []))}
        />
      </label>
      {selectedFiles.length > 1 && <div className="upload-file-order">
        <div className="upload-file-order-heading">
          <strong>上传顺序（{selectedFiles.length} 张）</strong>
          <button type="button" disabled={isUploading} onClick={() => setSelectedFiles([...selectedFiles].sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true })))}>按文件名排序</button>
          <button type="button" disabled={isUploading} onClick={() => setSelectedFiles([...selectedFiles].sort((a, b) => a.lastModified - b.lastModified || a.name.localeCompare(b.name, "zh-CN", { numeric: true })))}>按修改时间排序</button>
        </div>
        <ol>{selectedFiles.map((file, index) => <li key={`${file.name}-${file.lastModified}-${index}`}>
          <span>{file.name}</span>
          <button type="button" aria-label={`上移 ${file.name}`} disabled={isUploading || index === 0} onClick={() => moveFile(index, -1)}>↑</button>
          <button type="button" aria-label={`下移 ${file.name}`} disabled={isUploading || index === selectedFiles.length - 1} onClick={() => moveFile(index, 1)}>↓</button>
        </li>)}</ol>
      </div>}
      <button type="submit" disabled={isUploading}>
        {isUploading ? "上传中..." : "上传照片"}
      </button>
    </form>
  );
}

export default App;
