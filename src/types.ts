export type Point = [number, number]; // [longitude, latitude]
export interface Area {
  id: string;
  userId: string;
  folderId?: string | null;
  name: string;
  color: string;
  description: string;
  points: Point[] | Point[][];
  createdAt: number;
}
export interface SearchResult {
  address: string;
  x: number;
  y: number;
}

export interface AreaFolder {
  id: string;
  user_id: string | null;
  name: string;
}
