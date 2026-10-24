export interface City {
  id: number;
  name: string;
  slug: string;
  province?: string | null;
  description?: string | null;
  center_lat?: number | null;
  center_lng?: number | null;
  created_by_invite_id?: number | null;
}

export interface Place {
  id: number;
  city_id: number;
  name: string;
  slug: string;
  place_type?: string | null;
  lat?: number | null;
  lng?: number | null;
  description?: string | null;
  created_by_invite_id?: number | null;
}

export interface Photo {
  id: number;
  city_id: number;
  place_id: number;
  filename: string;
  description?: string | null;
  shot_at: string;
  thumb_url: string;
  medium_url: string;
  width?: number | null;
  height?: number | null;
  sort_order: number;
  is_favorite: boolean;
  created_by_invite_id?: number | null;
}

export interface Viewer {
  role: "owner" | "guest" | "collaborator";
  invite_id: number | null;
  label: string;
}

export interface ShareStatus {
  active: boolean;
  url: string | null;
}

export interface ShareInvitation {
  id: number;
  label: string;
  role: "guest" | "collaborator";
  created_at: string;
  expires_at: string;
  redeemed: boolean;
  revoked: boolean;
}

export interface NewShareInvitation {
  id: number;
  label: string;
  role: "guest" | "collaborator";
  code: string;
  url: string;
}
