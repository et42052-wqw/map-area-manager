export type Point = [number, number]; // [longitude, latitude]
export interface Area {
  id: string;
  userId: string;
  folderId?: string | null;
  name: string;
  color: string;
  description: string;
  points: Point[] | Point[][] | Point[][][]; // 단일 외곽선, 기존 외곽선 목록, 또는 다각형별 [외곽선, ...내부 경계]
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
