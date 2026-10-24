import type { City, Photo, Place, Viewer, ShareStatus, ShareInvitation, NewShareInvitation } from "./types";

export const API_BASE = "";

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...options.headers
    },
    ...options
  });

  if (response.redirected && response.url.includes("/share/login")) {
    window.location.assign("/share/login");
    throw new Error("请重新输入访问码");
  }

  if (!response.ok) {
    const detail = await response.json().catch(() => ({ detail: response.statusText }));
    throw new Error(detail.detail ?? "Request failed");
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

export const api = {
  viewer: () => request<Viewer>("/api/share/viewer"),
  shareStatus: () => request<ShareStatus>("/api/share/status"),
  startShare: () => request<ShareStatus>("/api/share/start", { method: "POST" }),
  stopShare: () => request<ShareStatus>("/api/share/stop", { method: "POST" }),
  invitations: () => request<ShareInvitation[]>("/api/share/invitations"),
  createInvitation: (payload: { label: string; role: "guest" | "collaborator" }) =>
    request<NewShareInvitation>("/api/share/invitations", { method: "POST", body: JSON.stringify(payload) }),
  revokeInvitation: (id: number) => request<void>(`/api/share/invitations/${id}`, { method: "DELETE" }),
  renewInvitation: (id: number) => request<NewShareInvitation>(`/api/share/invitations/${id}/renew`, { method: "POST" }),
  deleteIdentity: (id: number) => request<void>(`/api/share/invitations/${id}/identity`, { method: "DELETE" }),
  cities: () => request<City[]>("/api/cities"),
  createCity: (payload: {
    name: string;
    province?: string;
    description?: string;
    center_lat?: number;
    center_lng?: number;
  }) =>
    request<City>("/api/cities", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  places: (cityId?: number) =>
    request<Place[]>(cityId ? `/api/places?city_id=${cityId}` : "/api/places"),
  createPlace: (payload: {
    city_id: number;
    name: string;
    description?: string;
    lat?: number;
    lng?: number;
  }) =>
    request<Place>("/api/places", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updatePlace: (placeId: number, payload: { name?: string; description?: string }) =>
    request<Place>(`/api/places/${placeId}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  deletePlace: (placeId: number) =>
    request<void>(`/api/places/${placeId}`, {
      method: "DELETE"
    }),
  photos: (filters: { cityId?: number; placeId?: number } = {}) => {
    const params = new URLSearchParams();
    if (filters.cityId) params.set("city_id", String(filters.cityId));
    if (filters.placeId) params.set("place_id", String(filters.placeId));
    const query = params.toString();
    return request<Photo[]>(query ? `/api/photos?${query}` : "/api/photos");
  },
  uploadPhotos: (formData: FormData) =>
    request<Photo[]>("/api/photos/upload", {
      method: "POST",
      body: formData
    }),
  async uploadSharedPhoto(file: File, cityId: number, placeId: number, shotAt: string | undefined, onProgress: (sent: number) => void): Promise<Photo[]> {
    const { upload_id } = await request<{ upload_id: string }>("/share/upload/start", {
      method: "POST",
      body: JSON.stringify({ filename: file.name, size: file.size, city_id: cityId, place_id: placeId, shot_at: shotAt })
    });
    let offset = 0;
    let chunkBytes = 4 * 1024 * 1024;
    while (offset < file.size) {
      const chunk = file.slice(offset, offset + chunkBytes);
      try {
        const result = await request<{ received: number }>(`/share/upload/${upload_id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream", "X-Upload-Offset": String(offset) },
          body: chunk
        });
        offset = result.received;
      } catch (error) {
        const state = await request<{ received: number }>(`/share/upload/${upload_id}`);
        if (state.received > offset) {
          offset = state.received;
        } else if (chunkBytes > 512 * 1024) {
          chunkBytes = 512 * 1024;
          continue;
        } else {
          throw error;
        }
      }
      onProgress(offset);
    }
    return request<Photo[]>(`/share/upload/${upload_id}/finish`, { method: "POST" });
  },
  deletePhoto: (photoId: number) =>
    request<void>(`/api/photos/${photoId}`, {
      method: "DELETE"
    }),
  reorderPhotos: (placeId: number, photoIds: number[]) =>
    request<Photo[]>("/api/photos/order", {
      method: "PATCH",
      body: JSON.stringify({ place_id: placeId, photo_ids: photoIds })
    })
};
