import "./role-permissions.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { MapPin, Plus, Search, Trash2, Pencil, Check, X, Download, Upload, LocateFixed, Layers, MousePointer2, Undo2, FolderPlus, Folder, ChevronDown, ChevronRight, Eye, EyeOff, Settings } from "lucide-react";
import booleanPointInPolygon from "@turf/boolean-point-in-polygon";
import { point, polygon } from "@turf/helpers";
import { deleteArea, deleteFolder, getUserRole, loadAreas, loadFolders, moveAreas, replaceAllAreas, saveArea, saveFolder, type UserRole } from "./db";
import type { Area, AreaFolder, Point, SearchResult } from "./types";
import { getSession, isAuthConfigured, signIn, signOut, type AuthSession } from "./auth";

const COLORS = ["#2878D0", "#16A085", "#D97706", "#8B5CF6", "#E05252", "#0F9D8A"];
const DEFAULT_CENTER = { lat: 37.5665, lng: 126.9780 };

function toggleKey(keys: Set<string>, key: string) {
  const next = new Set(keys);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

function MapWorkspace({ session, onSignOut }: { session: AuthSession; onSignOut: () => void }) {
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const overlaysRef = useRef<Map<string, any>>(new Map());
  const areaInfoWindowRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const draftOverlayRef = useRef<any>(null);
  const draftPointsRef = useRef<Point[]>([]);
  const drawModeRef = useRef(false);
  const geocoderRef = useRef<any>(null);
  const [sdkReady, setSdkReady] = useState(false);
  const [role, setRole] = useState<UserRole | null>(null);
  const [areas, setAreas] = useState<Area[]>([]);
  const [folders, setFolders] = useState<AreaFolder[]>([]);
  const [folderStatus, setFolderStatus] = useState<"loading" | "ready" | "error">("loading");
  const foldersReady = folderStatus === "ready";
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [hiddenFolders, setHiddenFolders] = useState<Set<string>>(new Set());
  const [checkedAreas, setCheckedAreas] = useState<Set<string>>(new Set());
  const [folderDraft, setFolderDraft] = useState<{ id: string | null; name: string } | null>(null);
  const [moveTarget, setMoveTarget] = useState("");
  const [folderBusy, setFolderBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawMode, setDrawMode] = useState(false);
  const [draftPoints, setDraftPoints] = useState<Point[]>([]);
  const [areaName, setAreaName] = useState("");
  const [areaColor, setAreaColor] = useState(COLORS[0]);
  const [areaDescription, setAreaDescription] = useState("");
  const [query, setQuery] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const [memoIds, setMemoIds] = useState<string[]>([]);
  const [matchedAreas, setMatchedAreas] = useState<Area[]>([]);
  const [notice, setNotice] = useState("지도를 불러오는 중입니다.");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editColor, setEditColor] = useState(COLORS[0]);
  const [editMemo, setEditMemo] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState("");
  const [editName, setEditName] = useState("");

  const selectedArea = areas.find(a => a.id === selectedId) ?? null;
  const canCreate = role === "admin" || role === "editor";
  const canImport = role === "admin";
  const canManageArea = (area: Area) => role === "admin" || (role === "editor" && area.userId === session.user.id);
  const roleLabel = role === "admin" ? "관리자" : role === "editor" ? "일반 사용자" : role === "viewer" ? "게스트 · 조회 전용" : "권한 확인 중";

  const canManageFolder = (folder: AreaFolder) =>
    role === "admin" || (role === "editor" && folder.user_id === session.user.id);
  const selectedForMove = areas.filter(area => checkedAreas.has(area.id) && canManageArea(area));
  const folderGroups = new Map<string, Area[]>();
  const folderKeys = new Set(folders.map(folder => folder.id));
  for (const area of areas) {
    const key = area.folderId && folderKeys.has(area.folderId) ? area.folderId : "";
    const group = folderGroups.get(key);
    if (group) group.push(area);
    else folderGroups.set(key, [area]);
  }

  useEffect(() => {
    let cancelled = false;
    loadFolders(session).then(value => {
      if (cancelled) return;
      setFolders(value);
      setFolderStatus("ready");
    }).catch(() => {
      if (!cancelled) setFolderStatus("error");
    });
    return () => { cancelled = true; };
  }, [session]);

  useEffect(() => {
    let cancelled = false;
    getUserRole(session).then(value => {
      if (!cancelled) setRole(value);
    }).catch(error => {
      if (!cancelled) {
        setRole("viewer"); // 권한 확인 실패 시 편집 권한을 주지 않습니다.
        setNotice(error instanceof Error ? `권한 확인 실패: ${error.message}` : "권한 확인에 실패했습니다. 조회 전용으로 표시합니다.");
      }
    });
    return () => { cancelled = true; };
  }, [session]);

  const paintArea = useCallback((area: Area) => {
    if (!mapRef.current || !window.kakao) return;
    const kakao = window.kakao;
    polygons(area.points).forEach((part,index)=>{
    const path = mapPath(part, kakao.maps);
    const old = overlaysRef.current.get(area.id + ":" + index);
    if (old) old.setMap(null);
    const polygonOverlay = new kakao.maps.Polygon({
      map: mapRef.current,
      path,
      strokeWeight: 3,
      strokeColor: area.color,
      strokeOpacity: 0.9,
      strokeStyle: "solid",
      fillColor: area.color,
      fillOpacity: area.id === selectedId ? 0.32 : 0.18
    });
    kakao.maps.event.addListener(polygonOverlay, "click", (mouseEvent: any) => {
      if (drawModeRef.current) return;
      kakao.maps.event.preventMap();

      const label = document.createElement("div");
      label.style.padding = "8px 12px";
      label.style.maxWidth = "220px";
      label.style.overflowWrap = "anywhere";
      label.textContent = area.name;
      setMemoIds([area.id]);
      areaInfoWindowRef.current?.close();
      areaInfoWindowRef.current = new kakao.maps.InfoWindow({
        position: mouseEvent.latLng,
        content: label
      });
      areaInfoWindowRef.current.open(mapRef.current);
    });
    overlaysRef.current.set(area.id + ":" + index, polygonOverlay);
    });
  }, [selectedId]);

  const redrawAll = useCallback((list: Area[]) => {
    areaInfoWindowRef.current?.close();
    overlaysRef.current.forEach(overlay => overlay.setMap(null));
    overlaysRef.current.clear();
    list.forEach(paintArea);
  }, [paintArea]);

  useEffect(() => {
    let cancelled = false;
    const key = import.meta.env.VITE_KAKAO_MAP_KEY;
    if (!key || key.includes("여기에_")) {
      setNotice("카카오 JavaScript 키를 .env 파일에 입력한 뒤 실행해 주세요.");
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>("#kakao-map-sdk");
    const init = async () => {
      if (cancelled || !mapEl.current || !window.kakao?.maps) return;
      window.kakao.maps.load(async () => {
        if (cancelled || !mapEl.current) return;
        const kakao = window.kakao;
        const map = new kakao.maps.Map(mapEl.current, {
          center: new kakao.maps.LatLng(DEFAULT_CENTER.lat, DEFAULT_CENTER.lng),
          level: 7
        });
        mapRef.current = map;
        geocoderRef.current = new kakao.maps.services.Geocoder();
        const saved = await loadAreas(session);
        if (cancelled) return;
        setAreas(saved);
        setSdkReady(true);
        setNotice("지도 준비 완료 · 영역을 그리거나 주소를 검색하세요.");
        saved.forEach(paintArea);
        kakao.maps.event.addListener(map, "click", (mouseEvent: any) => {
          areaInfoWindowRef.current?.close();
          if (!drawModeRef.current) return;
          const latlng = mouseEvent.latLng;
          const next: Point = [latlng.getLng(), latlng.getLat()];
          draftPointsRef.current = [...draftPointsRef.current, next];
          setDraftPoints([...draftPointsRef.current]);
          if (draftOverlayRef.current) draftOverlayRef.current.setMap(null);
          if (draftPointsRef.current.length >= 2) {
            draftOverlayRef.current = new kakao.maps.Polygon({
              map,
              path: draftPointsRef.current.map(([lng, lat]) => new kakao.maps.LatLng(lat, lng)),
              strokeWeight: 3, strokeColor: areaColor, strokeOpacity: 1,
              fillColor: areaColor, fillOpacity: 0.2
            });
          }
        });
      });
    };
    if (window.kakao?.maps) {
      init();
    } else if (existing) {
      existing.addEventListener("load", init, { once: true });
    } else {
      const script = document.createElement("script");
      script.id = "kakao-map-sdk";
      script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(key)}&autoload=false&libraries=services`;
      script.async = true;
      script.onload = init;
      script.onerror = () => setNotice("카카오맵 SDK를 불러오지 못했습니다. 키와 등록 도메인을 확인해 주세요.");
      document.head.appendChild(script);
    }
    return () => { cancelled = true; };
  }, [session]); // SDK bootstrap once

  useEffect(() => {
    if (!sdkReady) return;
    const folderIds = new Set(folders.map(folder => folder.id));
    redrawAll(areas.filter(area => {
      const key = area.folderId && folderIds.has(area.folderId) ? area.folderId : "";
      return !hiddenFolders.has(key);
    }));
  }, [areas, folders, hiddenFolders, sdkReady, redrawAll]);

  useEffect(() => {
    if (mapRef.current && window.kakao) {
      mapRef.current.setDraggable(!drawMode);
      mapRef.current.setZoomable(!drawMode);
    }
  }, [drawMode]);

  const startDrawing = () => {
    if(savingParcel) return;
    resetLots(); setBatch(false);
    clearParcel();
    if (!canCreate) { setNotice("게스트 계정은 폴리곤을 생성할 수 없습니다."); return; }
    areaInfoWindowRef.current?.close();
    draftPointsRef.current = [];
    setDraftPoints([]);
    setAreaName("");
    setAreaDescription("");
    setMemoIds([]);
    drawModeRef.current = true;
    setDrawMode(true);
    if (draftOverlayRef.current) draftOverlayRef.current.setMap(null);
    setNotice("지도에서 꼭짓점을 차례로 클릭하세요. 최소 3개가 필요합니다.");
  };

  const undoPoint = () => {
    draftPointsRef.current = draftPointsRef.current.slice(0, -1);
    setDraftPoints([...draftPointsRef.current]);
    if (draftOverlayRef.current) draftOverlayRef.current.setMap(null);
    if (draftPointsRef.current.length >= 2 && window.kakao && mapRef.current) {
      const pts = draftPointsRef.current.map(([lng, lat]) => new window.kakao.maps.LatLng(lat, lng));
      draftOverlayRef.current = new window.kakao.maps.Polygon({
        map: mapRef.current, path: pts, strokeWeight: 3, strokeColor: areaColor,
        fillColor: areaColor, fillOpacity: 0.2
      });
    }
  };

  const cancelDrawing = () => {
    drawModeRef.current = false;
    setDrawMode(false);
    draftPointsRef.current = [];
    setDraftPoints([]);
    if (draftOverlayRef.current) draftOverlayRef.current.setMap(null);
    setNotice("그리기를 취소했습니다.");
  };

  const finishDrawing = async () => {
    if (!canCreate) { setNotice("게스트 계정은 폴리곤을 저장할 수 없습니다."); return; }
    const pts = draftPointsRef.current;
    if (pts.length < 3) { setNotice("폴리곤은 꼭짓점이 최소 3개 필요합니다."); return; }
    const name = areaName.trim() || `새 영역 ${areas.length + 1}`;
    const area: Area = {
      id: crypto.randomUUID(), name, color: areaColor,
      description: areaDescription.trim(), points: pts, createdAt: Date.now(), userId: session.user.id
    };
    await saveArea(area, session);
    const next = [...areas, area];
    setAreas(next);
    setMemoIds([area.id]);
    setSelectedId(area.id);
    drawModeRef.current = false;
    setDrawMode(false);
    setDraftPoints([]);
    draftPointsRef.current = [];
    if (draftOverlayRef.current) draftOverlayRef.current.setMap(null);
    setNotice(`'${name}' 영역을 저장했습니다.`);
  };


  const keyId = "map-area-manager:vworld:" + session.user.id;
  const settings = useRef<HTMLDialogElement>(null);
  const [parcelKey, setParcelKey] = useState(() =>
    localStorage.getItem(keyId) || sessionStorage.getItem(keyId) || sessionStorage.getItem("vworldKey") || "");
  const [keyDraft, setKeyDraft] = useState("");
  const [rememberKey, setRememberKey] = useState(false);
  const [keyError, setKeyError] = useState("");
  useEffect(() => {
    if (sessionStorage.getItem("vworldKey")) {
      if (parcelKey && !localStorage.getItem(keyId)) sessionStorage.setItem(keyId, parcelKey);
      sessionStorage.removeItem("vworldKey");
    }
  }, [keyId, parcelKey]);
  function applyKey(value: string) {
    try {
      if (value) (rememberKey ? localStorage : sessionStorage).setItem(keyId, value);
      if (!value || !rememberKey) localStorage.removeItem(keyId);
      if (!value || rememberKey) sessionStorage.removeItem(keyId);
    } catch {
      setKeyError("브라우저의 사이트 데이터 저장 권한을 확인하세요.");
      return;
    }
    resetLots(); setParcelKey(value);
    setKeyDraft("");
    clearParcel();
    settings.current?.close();
    setNotice(value ? "브이월드 설정을 저장했습니다." : "브이월드 키를 삭제했습니다.");
  }
  const [parcel, setParcel] = useState<{points:Point[][][]; address:string; pnu:string} | null>(null);
  const [parcelName, setParcelName] = useState("");
  const [parcelMessage, setParcelMessage] = useState("");
  const [savingParcel, setSavingParcel] = useState(false);
  const lookupId = useRef(0);
  const clearParcel = () => {
    lookupId.current++;
    setParcel(null);
    setParcelMessage("");
  };
  useEffect(() => {
    if (!parcel || !mapRef.current) return;
    return previewLotsOnMap(mapRef.current, [parcel], areaInfoWindowRef, 3);
  }, [parcel]);

  const previewParcel = async (a:any, id:number) => {
    try {
      const pnu = parcelNumber(a);
      setParcelMessage("필지 경계를 조회하고 있습니다…");
      const points = await fetchParcel(pnu, parcelKey.trim(), Number(a.x), Number(a.y));
      if (id !== lookupId.current) return;
      setParcel({address:a.address_name, points, pnu});
      setParcelName(a.address_name);
      setParcelMessage("주황색 경계 · 브이월드 연속지적도(참고용)");
    } catch (e) {
      if (id === lookupId.current) setParcelMessage(e instanceof Error ? e.message : "필지 조회 실패");
    }
  };
  const saveParcel = async () => {
    if (!parcel || !canCreate || savingParcel || drawMode || !parcelName.trim()) return;
    const id = lookupId.current;
    const description = "브이월드 연속지적도 · " + parcel.address + " · PNU " + parcel.pnu;
    if (areas.some(a => a.description.endsWith("PNU " + parcel.pnu))) {
      setParcelMessage("이미 저장된 필지입니다."); return;
    }
    const area: Area = {id:crypto.randomUUID(), name:parcelName.trim(), color:areaColor,
      points:parcel.points, description, createdAt:Date.now(), userId:session.user.id};
    setSavingParcel(true);
    try {
      await saveArea(area, session);
      setAreas(prev => [...prev,area]);
      if (id === lookupId.current) {
        clearParcel();
        setSelectedId(area.id);
        if (searchResult && containsPosition(area,point([searchResult.x,searchResult.y])))
          setMatchedAreas(prev => [...prev,area]);
      }
      setNotice(area.name + " 영역을 저장했습니다.");
    } catch {
      if (id === lookupId.current) setParcelMessage("저장 실패 · 권한과 연결 상태를 확인하세요.");
    } finally { setSavingParcel(false); }
  };

  const [batch,setBatch]=useState(false);
  const [lotText,setLotText]=useState("");
  const [lotName,setLotName]=useState("");
  const [lots,setLots]=useState<Lot[]>([]);
  const [lotErrors,setLotErrors]=useState<string[]>([]);
  const [lotStatus,setLotStatus]=useState("");
  const [loadingLots,setLoadingLots]=useState(false);
  const batchId=useRef(0);
  const resetLots=()=>{
    batchId.current++;
    setLots([]); setLotErrors([]); setLotStatus(""); setLoadingLots(false);
  };
  useEffect(()=>()=>{batchId.current++;},[]);
  useEffect(()=>{
    if (!lots.length || !mapRef.current) return;
    return previewLotsOnMap(mapRef.current, lots, areaInfoWindowRef, 2);
  },[lots]);
  async function previewLots(){
    resetLots();
    const id=batchId.current;
    if(!parcelKey.trim()) return setLotStatus("상단 설정에서 브이월드 키를 등록하세요.");
    if(!geocoderRef.current) return setLotStatus("지도 준비 후 다시 시도하세요.");
    const queries=lotQueries(lotText);
    const found=new Map<string,Lot>(), errors:string[]=[];
    setLoadingLots(true);
    for(const [i,{query,number}] of queries.entries()){
      if(id!==batchId.current) return;
      setLotStatus((i+1)+" / "+queries.length+" 조회 중");
      try {
        const a=await lookupLot(geocoderRef.current,query,number);
        if(id!==batchId.current) return;
        const pnu=parcelNumber(a);
        if(found.has(pnu)) continue;
        const points=await fetchParcel(pnu,parcelKey.trim(),Number(a.x),Number(a.y));
        found.set(pnu,{address:a.address_name,points,pnu});
      } catch(e){errors.push(query+" · "+(e instanceof Error?e.message:"조회 실패"));}
    }
    if(id!==batchId.current) return;
    setLoadingLots(false); setLots([...found.values()]); setLotErrors(errors);
    const duplicates=queries.length-found.size-errors.length;
    setLotStatus(found.size+"필지 확인"+(duplicates?" · 중복 "+duplicates+"건 제외":"")+
      (errors.length?" · 경고 "+errors.length+"건은 저장에서 제외됩니다.":""));
  }
  const canSaveLots = canCreate && !savingParcel && !loadingLots && !!lotName.trim()
    && lots.length >= (lotErrors.length ? 1 : 2);
  async function saveLots(){
    if (!canSaveLots) return;
    const area:Area={id:crypto.randomUUID(),name:lotName.trim(),userId:session.user.id,
      color:areaColor,createdAt:Date.now(),points:lots.flatMap(l=>l.points),
      description:lots.map(l=>l.address).join(", ")};
    setSavingParcel(true);
    try {
      await saveArea(area,session);
      setAreas(prev=>[...prev,area]); setSelectedId(area.id);
      resetLots(); setLotName(""); setLotText(""); setBatch(false);
      setNotice(area.name+" · "+lots.length+"필지를 한 구역으로 저장했습니다." + (lotErrors.length ? " (경고 "+lotErrors.length+"건 제외)" : ""));
    } catch {setLotStatus("저장 실패 · 권한과 연결 상태를 확인하세요.");}
    finally {setSavingParcel(false);}
  }

  const searchAddress = () => {
    clearParcel();
    const id = lookupId.current;
    if (!query.trim()) { setNotice("검색할 주소를 입력해 주세요."); return; }
    if (!geocoderRef.current) { setNotice("지도 서비스가 아직 준비되지 않았습니다."); return; }
    setMemoIds([]);
    areaInfoWindowRef.current?.close();
    geocoderRef.current.addressSearch(query.trim(), (result: any[], status: string) => {
      if (id !== lookupId.current) return;
      if (status !== window.kakao.maps.services.Status.OK || !result.length) {
        setSearchResult(null); setMatchedAreas([]);
        setNotice("주소를 찾지 못했습니다. 도로명 또는 지번 주소를 확인해 주세요.");
        return;
      }
      const item = result[0];
      if (parcelKey.trim() && !drawMode && !item.road_address?.address_name?.includes(query.trim()) && item.address) {
        const a = item.address;
        const number = (a.mountain_yn === "Y" ? "산" : "") + a.main_address_no + (Number(a.sub_address_no) ? "-" + a.sub_address_no : "");
        const entered = query.trim().match(/(?:^|\s)(산\s*)?\d+(?:-\d+)?(?:번지)?$/)?.[0].replace(/\s|번지/g,"");
        if (result.length === 1 && entered === number && item.address_type !== "ROAD_ADDR" && item.address_type !== "ROAD")
          void previewParcel(a,id);
        else setParcelMessage("경계 조회는 시·군과 동·리, 정확한 지번을 입력하세요.");
      }
      const found: SearchResult = {
        address: item.road_address?.address_name || item.address?.address_name || query,
        x: Number(item.x), y: Number(item.y)
      };
      setSearchResult(found);
      const pt = point([found.x, found.y]);
      const matches = areas.filter(area => {
        try {
          return containsPosition(area,pt);
        } catch { return false; }
      });
      setMatchedAreas(matches);
      setMemoIds(matches.map(area => area.id));
      if (markerRef.current) markerRef.current.setMap(null);
      markerRef.current = new window.kakao.maps.Marker({
        map: mapRef.current, position: new window.kakao.maps.LatLng(found.y, found.x)
      });
      mapRef.current.setCenter(new window.kakao.maps.LatLng(found.y, found.x));
      mapRef.current.setLevel(3);
      setNotice(matches.length
        ? `검색 위치가 ${matches.length}개 영역에 포함됩니다.`
        : "검색 위치는 저장된 폴리곤 외부에 있습니다.");
    });
  };

  const removeArea = async (area: Area) => {
    if (!canManageArea(area)) { setNotice("이 영역을 삭제할 권한이 없습니다."); return; }
    if (!window.confirm(`'${area.name}' 영역을 삭제할까요?`)) return;
    await deleteArea(area.id, session);
    setAreas(prev => prev.filter(a => a.id !== area.id));
    setCheckedAreas(previous => new Set([...previous].filter(id => id !== area.id)));
    if (selectedId === area.id) setSelectedId(null);
    setNotice(`'${area.name}' 영역을 삭제했습니다.`);
  };

  const saveAreaEdit = async (area: Area) => {
    if (!canManageArea(area) || savingEdit || !editName.trim()) return;
    const changes = {
      name: editName.trim(), color: editColor,
      description: withMemo(area, editMemo.trim())
    };
    setSavingEdit(true);
    setEditError("");
    try {
      await saveArea({ ...area, ...changes }, session);
      const apply = (list: Area[]) => list.map(a => a.id === area.id ? {...a, ...changes} : a);
      setAreas(apply);
      setMatchedAreas(apply);
      if (changes.description !== area.description) setMemoIds([area.id]);
      setEditingId(null);
      setNotice("구역 정보를 저장했습니다.");
    } catch {
      setEditError("저장하지 못했습니다. 연결과 수정 권한을 확인하고 다시 시도하세요.");
    } finally { setSavingEdit(false); }
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), areas }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `map-areas-${new Date().toISOString().slice(0,10)}.json`; a.click();
    URL.revokeObjectURL(url);
  };

  const importJson = async (file?: File) => {
    if (!file || !foldersReady || folderBusy) return;
    if (!canImport) { setNotice("백업 파일 불러오기는 관리자 계정만 사용할 수 있습니다."); return; }
    try {
      const parsed = JSON.parse(await file.text());
      const incoming = Array.isArray(parsed) ? parsed : parsed.areas;
      if (!Array.isArray(incoming) || !incoming.every((a: any) =>
        a && typeof a.id === "string" && typeof a.name === "string" &&
        validPoints(a.points)
      )) throw new Error("invalid");
      if (!window.confirm(`${incoming.length}개 영역으로 현재 데이터를 교체할까요?`)) return;
      const restored = incoming.map((area: Area) => ({
        ...area,
        userId: area.userId || session.user.id,
        folderId: area.folderId && folderKeys.has(area.folderId) ? area.folderId : null
      }));
      await replaceAllAreas(restored, session);
      setAreas(restored);
      setCheckedAreas(new Set());
      setSelectedId(null);
      setMemoIds([]);
      setNotice(`${incoming.length}개 영역을 불러왔습니다.`);
    } catch { setNotice("올바른 백업 JSON 파일이 아닙니다."); }
  };

  const submitFolder = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = folderDraft?.name.trim();
    if (!name || !folderDraft || folderBusy) return;
    setFolderBusy(true);
    try {
      const folder = await saveFolder(name, folderDraft.id, session);
      setFolders(previous => [...previous.filter(item => item.id !== folder.id), folder]
        .sort((a, b) => a.name.localeCompare(b.name, "ko")));
      setFolderDraft(null);
      setNotice(folderDraft.id ? "폴더 이름을 변경했습니다." : "폴더를 만들었습니다.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "폴더를 저장하지 못했습니다.");
    } finally {
      setFolderBusy(false);
    }
  };

  const removeFolder = async (folder: AreaFolder) => {
    if (folderBusy || !window.confirm(`'${folder.name}' 폴더를 삭제할까요? 영역은 미분류로 이동합니다.`)) return;
    setFolderBusy(true);
    try {
      await deleteFolder(folder.id, session);
      setFolders(previous => previous.filter(item => item.id !== folder.id));
      setAreas(previous => previous.map(area => area.folderId === folder.id ? { ...area, folderId: null } : area));
      if (moveTarget === folder.id) setMoveTarget("");
      if (folderDraft?.id === folder.id) setFolderDraft(null);
      setNotice("폴더를 삭제했습니다. 폴더의 영역은 미분류로 이동했습니다.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "폴더를 삭제하지 못했습니다.");
    } finally {
      setFolderBusy(false);
    }
  };

  const moveSelectedAreas = async () => {
    if (folderBusy || !moveTarget || !selectedForMove.length) return;
    const folderId = moveTarget === "unfiled" ? null : moveTarget;
    setFolderBusy(true);
    try {
      const moved = new Set(await moveAreas(selectedForMove.map(area => area.id), folderId, session));
      setAreas(previous => previous.map(area => moved.has(area.id) ? { ...area, folderId } : area));
      setCheckedAreas(previous => new Set([...previous].filter(id => !moved.has(id))));
      setNotice(moved.size === selectedForMove.length
        ? `${moved.size}개 영역을 이동했습니다.`
        : `선택한 ${selectedForMove.length}개 중 ${moved.size}개 영역을 이동했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "영역을 이동하지 못했습니다.");
    } finally {
      setFolderBusy(false);
    }
  };

  const focusArea = (area: Area) => {
    setMemoIds([area.id]);
    setSelectedId(area.id);
    const folderKey = area.folderId && folderKeys.has(area.folderId) ? area.folderId : "";
    if (hiddenFolders.has(folderKey)) {
      setHiddenFolders(previous => {
        const next = new Set(previous);
        next.delete(folderKey);
        return next;
      });
    }
    if (mapRef.current && window.kakao) {
      const bounds = new window.kakao.maps.LatLngBounds();
      polygons(area.points).flat(2).forEach(([lng, lat]) => bounds.extend(new window.kakao.maps.LatLng(lat, lng)));
      mapRef.current.setBounds(bounds);
    }
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand"><div className="brand-icon"><Layers size={20}/></div><div><strong>Map Area Manager</strong><small>개인용 지도 영역 관리</small></div></div>
        <div className="top-actions">
          <span className={`role-badge ${role === "viewer" ? "viewer" : ""}`}>{roleLabel}</span>
          <span className="signed-in">{session.user.email}</span>
          <button className="button subtle" onClick={() => {
            setKeyDraft(""); setKeyError("");
            setRememberKey(!!localStorage.getItem(keyId));
            settings.current?.showModal();
          }}><Settings size={16}/> 설정</button>
          <button className="button subtle" onClick={() => {sessionStorage.removeItem(keyId); onSignOut();}}>로그아웃</button>
          <button className="button subtle" onClick={exportJson}><Download size={16}/> 백업</button>
          {canImport && foldersReady && <label className="button subtle file-button"><Upload size={16}/> 불러오기<input type="file" accept=".json,application/json" disabled={folderBusy} onChange={e => importJson(e.target.files?.[0])}/></label>}
        </div>
      </header>
      <dialog ref={settings} aria-labelledby="key-title" onClose={()=>setKeyDraft("")}
        style={{width:"min(400px,92vw)",margin:"auto",padding:24,border:0,borderRadius:16,color:"#22334a",boxShadow:"0 12px 64px #10284840"}}>
        <form style={{display:"grid",gap:16,fontSize:14,lineHeight:1.6}} onSubmit={e=>{
          e.preventDefault(); applyKey(keyDraft.trim() || parcelKey);
        }}>
          <h2 id="key-title" style={{fontSize:18}}>브이월드 필지 조회 설정</h2>
          <p>인증키를 등록하면 지번 검색 시 필지 경계가 자동으로 표시됩니다.</p>
          <label>웹 인증키
            <input type="password" autoComplete="off" style={{width:"100%",padding:10,border:"1px solid #ccd6e3",borderRadius:8}}
              placeholder={parcelKey ? "등록됨 · 변경할 때만 입력" : "브이월드 개발키 입력"}
              value={keyDraft} onChange={e=>setKeyDraft(e.target.value)}/>
          </label>
          <div>
            <label style={{display:"flex",alignItems:"center",gap:8}}>
              <input type="checkbox" style={{width:16,height:16}} checked={rememberKey} onChange={e=>setRememberKey(e.target.checked)}/>
              이 브라우저에 키 기억하기
            </label>
            <p style={{fontSize:12,color:"#52647a",marginTop:6}}>체크하면 로그아웃 후에도 키가 이 기기에 남습니다. 공용 PC에서는 체크하지 마세요. 체크하지 않으면 이 탭에서 로그아웃하거나 탭을 닫을 때 삭제됩니다.</p>
          </div>
          {keyError && <p role="alert">{keyError}</p>}
          <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
            {parcelKey && <button type="button" className="button subtle" style={{marginRight:"auto",color:"#b42318"}} onClick={()=>applyKey("")}>키 삭제</button>}
            <button type="button" className="button subtle" onClick={()=>settings.current?.close()}>취소</button>
            <button className="button primary" disabled={!parcelKey && !keyDraft.trim()}>저장</button>
          </div>
        </form>
      </dialog>

      <div className="workspace">
        <aside className="sidebar">
          <section className="search-section">
            <div className="section-heading"><h2>주소 검색</h2><MapPin size={17}/></div>
            {canCreate && !drawMode && <button className="button subtle full" disabled={savingParcel} onClick={()=>{
              clearParcel(); resetLots(); setBatch(!batch); setMemoIds([]); setSearchResult(null); setMatchedAreas([]);
              markerRef.current?.setMap(null);
            }}>{batch?"일반 검색으로 돌아가기":"여러 지번으로 구역 만들기"}</button>}
            {batch ? <div className="draw-panel" style={{maxHeight:"42vh",overflowY:"auto"}}>
              <strong>여러 지번을 한 구역으로</strong>
              <p>줄바꿈이나 쉼표로 구분하세요. 같은 동·리는 지번만 이어 써도 됩니다.</p>
              <textarea aria-label="지번 목록" rows={4} style={{width:"100%",padding:8,font:"inherit",fontSize:12,resize:"vertical"}}
                placeholder={"원주시 행구동 703-2, 703-3\n원주시 행구동 705"} value={lotText} disabled={savingParcel||loadingLots}
                onChange={e=>{resetLots();setLotText(e.target.value);}}/>
              {loadingLots ? <button className="button subtle full" onClick={resetLots}>조회 중지</button> :
                <button className="button subtle full" disabled={!lotText.trim()||savingParcel} onClick={previewLots}>필지 경계 미리보기</button>}
              <div aria-live="polite" style={{fontSize:12}}>{lotStatus}</div>
              {!!lotErrors.length && <details style={{fontSize:12,color:"#ac3025"}}>
                <summary style={{cursor:"pointer"}}>제외된 지번과 사유 보기 ({lotErrors.length}건)</summary>
                {lotErrors.map((msg,i)=><p key={i} style={{color:"#ac3025"}}>{msg}</p>)}
              </details>}
              {!!lotErrors.length && !lots.length && <p>저장할 필지가 없습니다. 지번을 확인한 뒤 다시 조회하세요.</p>}
              {!!lots.length && <div style={{fontSize:12}}>지도에서 주황색 필지를 클릭하면 지번이 표시됩니다.</div>}
              {!!lots.length && <details style={{fontSize:11}}><summary>확인된 지번 보기</summary>
                {lots.map(l=><div key={l.pnu}>{l.address}</div>)}</details>}
              {lots.length===1 && !lotErrors.length && <p>서로 다른 지번을 두 개 이상 입력하세요.</p>}
              <label>구역 이름<input value={lotName} disabled={savingParcel} onChange={e=>setLotName(e.target.value)}/></label>
              <button className="button primary full" disabled={!canSaveLots} onClick={saveLots}>
                {savingParcel?"저장 중…":lotErrors.length && lots.length ? "확인된 "+lots.length+"필지만 한 구역으로 저장" : "한 구역으로 저장"}</button>
            </div> : <>
            <div className="search-box">
              <input value={query} onChange={e => {clearParcel(); setQuery(e.target.value);}} onKeyDown={e => e.key === "Enter" && searchAddress()} placeholder="도로명 또는 지번 주소"/>
              <button aria-label="주소 검색" onClick={searchAddress}><Search size={18}/></button>
            </div>
            {parcelMessage && <div className="result-card" role="status">
              <strong>{parcelMessage}</strong>
              {parcel && <>
                <p>{parcel.address}</p>
                {canCreate && <><label>영역 이름<input value={parcelName} onChange={e=>setParcelName(e.target.value)}/></label>
                  <button className="button primary full" disabled={savingParcel || drawMode || !parcelName.trim()} onClick={saveParcel}>
                    {savingParcel ? "저장 중…" : "이 필지를 구역으로 저장"}</button></>}
                <button className="button subtle" disabled={savingParcel} onClick={clearParcel}>경계 닫기</button>
              </>}
            </div>}
            {searchResult && <div className="result-card">
              <div className="result-title"><LocateFixed size={16}/> 검색 결과</div>
              <div className="result-address">{searchResult.address}</div>
              {matchedAreas.length ? <div className="match-list"><span className="status good">폴리곤 내부</span>{matchedAreas.map(a => <button key={a.id} className="match-item" onClick={() => { const area = areas.find(item => item.id === a.id); if (area) focusArea(area); }}><i style={{background:a.color}}/>{a.name}</button>)}</div>
              : <div className="status neutral">저장된 영역에 포함되지 않음</div>}
            </div>}
            </>}
          </section>

          <section className="areas-section">
            <div className="section-heading"><h2>저장된 영역 <span className="count">{areas.length}</span></h2>{canCreate && <button className="icon-button" onClick={startDrawing} title="새 영역 그리기"><Plus size={19}/></button>}</div>
            {role === "viewer" && <div className="readonly-notice"><strong>게스트 계정 · 조회 전용</strong><span>모든 폴리곤을 조회할 수 있지만 새 영역 생성, 수정 및 삭제는 할 수 없습니다.</span></div>}
            {canCreate && <button className="button primary full" onClick={startDrawing}><Plus size={17}/> 새 폴리곤 그리기</button>}
            {drawMode && <div className="draw-panel">
              <div className="draw-title"><MousePointer2 size={16}/> 영역 그리는 중</div>
              <p>지도에서 꼭짓점을 클릭하세요. {draftPoints.length}개 입력됨</p>
              <label>영역 이름<input value={areaName} onChange={e => setAreaName(e.target.value)} placeholder="예: 강남 A구역"/></label>
              <label>설명 (선택)<input value={areaDescription} onChange={e => setAreaDescription(e.target.value)} placeholder="영역 메모"/></label>
              <div className="color-row">{COLORS.map(c => <button key={c} className={`color-dot ${areaColor===c?"chosen":""}`} style={{background:c}} onClick={() => setAreaColor(c)} aria-label={`색상 ${c}`}/>)}</div>
              <div className="draw-actions">
                <button className="button subtle" onClick={undoPoint} disabled={!draftPoints.length}><Undo2 size={15}/> 되돌리기</button>
                <button className="button subtle" onClick={cancelDrawing}><X size={15}/> 취소</button>
                <button className="button primary" onClick={finishDrawing} disabled={draftPoints.length<3}><Check size={15}/> 저장</button>
              </div>
            </div>}
            {foldersReady && canCreate && <div className="folder-tools">
              <button className="button subtle" disabled={folderBusy} onClick={() => setFolderDraft({ id: null, name: "" })}>
                <FolderPlus size={16}/> 새 폴더
              </button>
              {selectedForMove.length > 0 && <div className="folder-move">
                <select aria-label="이동할 폴더" value={moveTarget} onChange={e => setMoveTarget(e.target.value)}>
                  <option value="">이동할 폴더 선택</option>
                  <option value="unfiled">미분류</option>
                  {folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                </select>
                <button className="button primary" disabled={!moveTarget || folderBusy} onClick={moveSelectedAreas}>
                  {selectedForMove.length}개 이동
                </button>
              </div>}
            </div>}
            {folderDraft && <form className="rename-row folder-rename" onSubmit={submitFolder}>
              <input autoFocus aria-label="폴더 이름" placeholder="폴더 이름" maxLength={80}
                value={folderDraft.name} onChange={e => setFolderDraft({ ...folderDraft, name: e.target.value })}/>
              <button type="submit" aria-label="폴더 이름 저장" disabled={folderBusy || !folderDraft.name.trim()}><Check size={15}/></button>
              <button type="button" aria-label="취소" disabled={folderBusy} onClick={() => setFolderDraft(null)}><X size={15}/></button>
            </form>}
            <div className="area-list">
              {folderStatus === "error" && <div className="status neutral" role="status">폴더를 불러오지 못했습니다. 새로고침해 주세요.</div>}
              {!areas.length && !folders.length && <div className="empty-state"><div className="empty-icon"><Layers size={24}/></div><strong>저장된 영역이 없습니다</strong></div>}
              {[...folders, { id: "", name: "미분류", user_id: null }].map(folder => {
                const group = folderGroups.get(folder.id) ?? [];
                const collapsed = collapsedFolders.has(folder.id);
                const hidden = hiddenFolders.has(folder.id);
                return <div className="area-folder" key={folder.id}>
                  <div className="folder-header">
                    <button className="folder-toggle" aria-expanded={!collapsed}
                      onClick={() => setCollapsedFolders(previous => toggleKey(previous, folder.id))}>
                      {collapsed ? <ChevronRight size={15}/> : <ChevronDown size={15}/>}
                      <Folder size={16}/><span>{folder.name}</span><span className="count">{group.length}</span>
                    </button>
                    <button className="icon-button small" aria-label={`${folder.name} 지도에 ${hidden ? "표시" : "숨기기"}`}
                      onClick={() => setHiddenFolders(previous => toggleKey(previous, folder.id))}>
                      {hidden ? <EyeOff size={15}/> : <Eye size={15}/>}
                    </button>
                    {folder.id && canManageFolder(folder) && <>
                      <button className="icon-button small" aria-label={`${folder.name} 폴더 이름 변경`} disabled={folderBusy}
                        onClick={() => setFolderDraft({ id: folder.id, name: folder.name })}><Pencil size={14}/></button>
                      <button className="icon-button small danger" aria-label={`${folder.name} 폴더 삭제`} disabled={folderBusy}
                        onClick={() => removeFolder(folder)}><Trash2 size={14}/></button>
                    </>}
                  </div>
                  {!collapsed && <div className="folder-areas" style={{gridTemplateColumns:"minmax(0, 1fr)"}}>
                    {group.map(area => <div key={area.id} className={`area-card ${selectedId===area.id?"active":""}`}>
                      {foldersReady && canManageArea(area) && <input
                        type="checkbox"
                        className="area-select"
                        aria-label={`${area.name} 이동 대상으로 선택`}
                        checked={checkedAreas.has(area.id)}
                        onChange={() => setCheckedAreas(previous => toggleKey(previous, area.id))}
                      />}
                      <button className="area-main" onClick={() => focusArea(area)}>
                        <i className="area-swatch" style={{background:area.color}}/>
                        <span className="area-text">
                          <strong title={area.name} style={{overflow:"hidden",whiteSpace:"nowrap",textOverflow:"ellipsis"}}>{area.name}</strong>
                          {areaNotes(area).memo && <small title={areaNotes(area).memo} style={{color:"#475569",fontSize:11}}>메모 · {areaNotes(area).memo}</small>}
                          <small title={visibleDescription(area)}>{Array.isArray(area.points[0]?.[0]) && Array.isArray(area.points[0][0][0]) ? area.points.length+"개 영역" : Array.isArray(area.points[0]?.[0]) ? area.points.length+"필지" : area.points.length+"개 꼭짓점"}{visibleDescription(area) && " · " + visibleDescription(area)}</small>
                        </span>
                      </button>
                      {canManageArea(area) && <div className="area-actions">
                        <button className="icon-button small" title="구역 이름·색상·메모 수정" disabled={savingEdit} onClick={() => {
                          setEditingId(area.id); setEditName(area.name); setEditColor(area.color);
                          setEditMemo(areaNotes(area).memo); setEditError("");
                        }}><Pencil size={14}/></button>
                        <button className="icon-button small danger" title="삭제" onClick={() => removeArea(area)}><Trash2 size={14}/></button>
                      </div>}
                      {canManageArea(area) && editingId===area.id && (
                        <form onSubmit={e=>{e.preventDefault(); void saveAreaEdit(area);}}
                          onKeyDown={e=>{if(e.key==="Escape" && !savingEdit && !e.nativeEvent.isComposing) setEditingId(null);}}
                          style={{display:"grid",gap:10,marginTop:10,paddingTop:10,borderTop:"1px solid #dbe4ef",fontSize:12}}>
                          <label>구역 이름
                            <input required disabled={savingEdit} value={editName} onChange={e=>setEditName(e.target.value)}
                              style={{display:"block",width:"100%",marginTop:5,padding:7,border:"1px solid #cbd5e1",borderRadius:6}}/>
                          </label>
                          <div>구역 색상
                            <div style={{display:"flex",alignItems:"center",gap:9,marginTop:6,flexWrap:"wrap"}}>
                              {COLORS.map(c=><button key={c} type="button" disabled={savingEdit}
                                className={editColor===c?"color-dot chosen":"color-dot"} style={{background:c,padding:0}}
                                aria-label={"색상 "+c} aria-pressed={editColor===c} onClick={()=>setEditColor(c)}>
                                {editColor===c && <Check size={13} color="white"/>}
                              </button>)}
                              <input type="color" aria-label="직접 색상 선택" title="직접 색상 선택" disabled={savingEdit}
                                value={editColor} onChange={e=>setEditColor(e.target.value.toUpperCase())} style={{width:36,height:26}}/>
                            </div>
                          </div>
                          <label>메모
                            <textarea rows={4} value={editMemo} disabled={savingEdit} onChange={e=>setEditMemo(e.target.value)}
                              placeholder="확인할 내용이나 변경 이력을 적어 두세요."
                              style={{display:"block",width:"100%",marginTop:5,padding:8,resize:"vertical",font:"inherit",lineHeight:1.5,border:"1px solid #cbd5e1",borderRadius:6}}/>
                          </label>
                          <small>이 구역을 볼 수 있는 사용자에게 메모도 표시됩니다.</small>
                          {editError && <div role="alert" style={{color:"#b91c1c"}}>{editError}</div>}
                          <div style={{display:"flex",justifyContent:"flex-end",gap:6}}>
                            <button className="button" type="button" disabled={savingEdit} onClick={()=>setEditingId(null)}>취소</button>
                            <button className="button primary" disabled={savingEdit || !editName.trim()}>{savingEdit?"저장 중…":"저장"}</button>
                          </div>
                        </form>
                      )}
                    </div>)}
                  </div>}
                </div>;
              })}
            </div>
          </section>
          <div className="sidebar-footer"><span className={`connection-dot ${sdkReady?"online":""}`}/>{notice}</div>
        </aside>
        <section className="map-panel">
          <div className="map-toolbar">
            <div><strong>지도</strong><span>{role === "viewer" ? "조회 전용 모드입니다" : "서울 중심으로 시작합니다"}</span></div>
            {drawMode && <span className="drawing-indicator"><span/> 그리기 모드 · 지도 클릭으로 꼭짓점 추가</span>}
          </div>
          <div style={{position:"relative",display:"flex",flex:1,minHeight:0,isolation:"isolate"}}>
            <div ref={mapEl} id="map" style={{zIndex:0,minWidth:0}} />
            <MapNotes areas={areas} ids={memoIds} onClose={()=>setMemoIds([])} />
          </div>
          {!sdkReady && <div className="map-loading"><div className="spinner"/><strong>카카오맵 연결 준비</strong><span>API 키와 도메인 설정을 확인하고 있습니다.</span></div>}
          <div className="map-legend"><span><i className="legend-area"/> 저장된 폴리곤</span><span><i className="legend-pin"/> 검색 위치</span></div>
        </section>
      </div>
    </main>
  );
}


export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getSession().then(setSession).finally(() => setChecking(false));
  }, []);

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try { setSession(await signIn(email.trim(), password)); }
    catch (err) { setError(err instanceof Error ? err.message : "로그인에 실패했습니다."); }
    finally { setBusy(false); }
  };

  const handleLogout = async () => {
    if (session) await signOut(session);
    setSession(null);
  };

  if (checking) return <div className="auth-screen"><div className="auth-card">로그인 상태 확인 중...</div></div>;
  if (!isAuthConfigured) return <div className="auth-screen"><div className="auth-card"><h1>Supabase 설정 필요</h1><p>배포 환경변수에 Supabase URL과 anon key를 등록해야 합니다.</p><p>설정 방법은 프로젝트의 README.md를 확인하세요.</p></div></div>;
  if (!session) return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={handleLogin}>
        <div className="auth-mark"><Layers size={23}/></div>
        <h1>Map Area Manager</h1>
        <p>등록된 계정으로 로그인하세요.</p>
        <label>이메일<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label>비밀번호<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
        {error && <div className="auth-error">{error}</div>}
        <button className="button primary full" type="submit" disabled={busy}>{busy ? "로그인 중..." : "로그인"}</button>
      </form>
    </div>
  );
  return <MapWorkspace session={session} onSignOut={handleLogout}/>;
}

function parcelNumber(a: any): string {
  if (!/^\d{10}$/.test(a?.b_code ?? "") || !/^[0-9]{1,4}$/.test(a.main_address_no)
    || !/^\d{0,4}$/.test(a.sub_address_no ?? "") || !["Y","N"].includes(a.mountain_yn))
    throw Error("법정동과 지번을 확인해 주세요.");
  return a.b_code + (a.mountain_yn === "Y" ? "2" : "1")
    + String(a.main_address_no).padStart(4,"0") + String(a.sub_address_no || "0").padStart(4,"0");
}

function parcelPolygons(response: any, pnu: string, key: string): Point[][][] {
  if (response?.status === "ERROR") {
    const e = response.error || {};
    const detail = [e.code, e.text || e.message].filter(v => typeof v === "string").join(" · ")
      .split(key).join("***").replace(/https?:\/\/\S+|[a-z0-9-]{24,}/gi,"***").slice(0,180);
    throw Error("브이월드 오류 · " + (detail || "상세 정보 없음"));
  }
  const features = response?.result?.featureCollection?.features;
  if (!Array.isArray(features) || features.filter(f => f?.properties?.pnu === pnu).length !== 1)
    throw Error("해당 지번과 일치하는 단일 필지 경계를 찾지 못했습니다.");
  const g = features.find(f => f?.properties?.pnu === pnu).geometry;
  const parts = g?.type === "Polygon" ? [g.coordinates] :
    g?.type === "MultiPolygon" ? g.coordinates : null;
  if (!Array.isArray(parts) || !parts.length) throw Error("필지 경계를 찾지 못했습니다.");
  return parts.map(part => {
    if (!Array.isArray(part) || !part.length) throw Error("필지 경계가 비어 있습니다.");
    return part.map(readRing);
  });
}

function readRing(ring: unknown): Point[] {
  if (!Array.isArray(ring) || ring.length < 4 || !ring.every(p => Array.isArray(p)
    && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[0]>124 && p[0]<132 && p[1]>32 && p[1]<39)
    || ring[0][0] !== ring[ring.length-1][0] || ring[0][1] !== ring[ring.length-1][1]
    || new Set(ring.map(p => p.slice(0,2).join(","))).size < 3)
    throw Error("필지 경계 좌표가 올바르지 않습니다.");
  return ring.slice(0,-1).map(([x,y]: Point) => [x,y]);
}

function fetchParcel(pnu: string, key: string, x: number, y: number, pointOnly = false): Promise<Point[][][]> {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return Promise.reject(Error("주소 좌표를 확인하세요."));
  return new Promise((resolve, reject) => {
    const callback = "parcel_" + crypto.randomUUID().replace(/-/g, "");
    const script = document.createElement("script");
    const params = new URLSearchParams({
      service:"data", request:"GetFeature", version:"2.0", data:"LP_PA_CBND_BUBUN",
      format:"json", crs:"EPSG:4326", geometry:"true", attribute:"true",
      geomFilter:pointOnly ? "POINT("+x+" "+y+")" : "BOX("+(x-.0005)+","+(y-.0005)+","+(x+.0005)+","+(y+.0005)+")",
      ...(pointOnly ? {} : {attrFilter:"pnu:=:"+pnu}),
      domain:location.origin, key, callback
    });
    const clean = () => {
      clearTimeout(timer);
      script.remove();
      delete (window as any)[callback];
    };
    const fail = () => { clean(); reject(Error("필지 조회 실패 · 브이월드 연결과 인증키를 확인하세요.")); };
    const timer = window.setTimeout(fail, 15000);
    (window as any)[callback] = (data: any) => {
      clean();
      const res = data?.response;
      if (!pointOnly && (res?.status === "NOT_FOUND" ||
          (res?.status === "ERROR" && !/KEY|AUTH|DOMAIN|ACCESS|LIMIT|QUOTA|인증|도메인/i.test([res.error?.code,res.error?.text].join(" "))))) {
        resolve(fetchParcel(pnu,key,x,y,true));
        return;
      }
      try { resolve(parcelPolygons(res, pnu, key)); } catch (err) { reject(err); }
    };
    script.onerror = fail;
    script.src = "https://api.vworld.kr/req/data?" + params;
    document.head.appendChild(script);
  });
}

// Keep the original description and its trailing PNU intact for duplicate detection.
const memoPrefix = "[map-area-memo:v1] ";
function areaNotes(area: Area) {
  const original = area.description || "";
  const end = original.indexOf("\n");
  if (original.startsWith(memoPrefix) && end > 0) {
    try {
      const memo = JSON.parse(original.slice(memoPrefix.length, end));
      if (typeof memo === "string") return { memo, original: original.slice(end + 1) };
    } catch { /* Preserve unrecognized legacy descriptions. */ }
  }
  return { memo: "", original };
}
function withMemo(area: Area, memo: string) {
  const { original } = areaNotes(area);
  return memo ? memoPrefix + JSON.stringify(memo) + "\n" + original : original;
}
function MapNotes({areas, ids, onClose}: {areas: Area[]; ids: string[]; onClose: () => void}) {
  const notes = areas.filter(area => ids.includes(area.id) && areaNotes(area).memo);
  if (!notes.length) return null;
  return (
    <section aria-label="구역 메모" aria-live="polite" style={{
      position:"absolute", top:12, left:12, zIndex:2, width:"min(310px, calc(100% - 24px))",
      maxHeight:"42%", display:"flex", flexDirection:"column", background:"#fff",
      border:"1px solid #dbe4ef", borderRadius:10, boxShadow:"0 3px 14px #172d4926", color:"#22364f"
    }}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"5px 6px 4px 14px",fontSize:12}}>
        <strong>구역 메모</strong>
        <button className="icon-button small" type="button" aria-label="메모 닫기" onClick={onClose}><X size={15}/></button>
      </div>
      <div key={ids.join(",")} style={{overflowY:"auto",overscrollBehavior:"contain",padding:"0 14px 12px",overflowWrap:"anywhere"}}>
        {notes.map(area => <div key={area.id} style={{borderTop:"1px solid #edf1f6",paddingTop:9,fontSize:13,lineHeight:1.55}}>
          <strong style={{borderLeft:"4px solid "+area.color,paddingLeft:7}}>{area.name}</strong>
          <div style={{whiteSpace:"pre-wrap",marginTop:5,color:"#37485d"}}>{areaNotes(area).memo}</div>
        </div>)}
      </div>
    </section>
  );
}

function visibleDescription(area: Area): string {
  return areaNotes(area).original.replace(/\s*·\s*PNU\s+\d{19}\s*$/, "");
}

function polygons(points: Area["points"]): Point[][][] {
  const first = points[0]?.[0];
  if (!Array.isArray(first)) return [[points as Point[]]];
  if (!Array.isArray(first[0])) return (points as Point[][]).map(r => [r]);
  return points as Point[][][];
}

function mapPath(part: Point[][], maps: any, bounds?: any) {
  const paths = part.map(ring => ring.map(([lng,lat]) => {
    const p = new maps.LatLng(lat,lng);
    bounds?.extend(p);
    return p;
  }));
  return paths.length === 1 ? paths[0] : paths;
}

function validPoints(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && polygons(value).every(part =>
    Array.isArray(part) && part.length > 0 && part.every(r =>
      Array.isArray(r) && r.length >= 3 && r.every(p =>
        Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))));
}
function containsPosition(area: Area, pt: ReturnType<typeof point>) {
  return polygons(area.points).some(part =>
    booleanPointInPolygon(pt, polygon(part.map(r => [...r,r[0]]))));
}

type Lot = { address:string; points:Point[][][]; pnu:string };
function previewLotsOnMap(map: any, lots: Lot[], info: { current: any }, strokeWeight: number) {
  const maps = window.kakao.maps;
  const bounds = new maps.LatLngBounds();
  let popup: any = null;
  const dispose = lots.flatMap(lot => lot.points.map(part => {
    const overlay = new maps.Polygon({
      map, path: mapPath(part, maps, bounds), strokeWeight, strokeColor: "#c2410c",
      fillColor: "#fb923c", fillOpacity: 0.35, zIndex: 20, clickable: true
    });
    const showAddress = (event: any) => {
      maps.event.preventMap();
      info.current?.close();
      const label = document.createElement("div");
      label.style.cssText = "padding:8px 28px 8px 12px;max-width:240px;word-break:keep-all;font-size:13px";
      label.textContent = lot.address;
      popup = new maps.InfoWindow({
        position: event.latLng, content: label, removable: true, zIndex: 30
      });
      info.current = popup;
      popup.open(map);
    };
    maps.event.addListener(overlay, "click", showAddress);
    return () => {
      maps.event.removeListener(overlay, "click", showAddress);
      overlay.setMap(null);
    };
  }));
  map.setBounds(bounds);
  return () => {
    dispose.forEach(remove => remove());
    if (popup && info.current === popup) {
      popup.close();
      info.current = null;
    }
  };
}

function lotQueries(input:string) {
  let prefix = "";
  return input.split(/[,，;\n\t]+/).map(v=>v.trim()).filter(Boolean).map(v=>{
    const m = v.replace(/(^|\s)산\s+(?=\d)/,"$1산").match(/^(?:(.+?)\s+)?(산\s*)?(\d+(?:-\d+)?)(?:번지)?$/);
    if (!m) {prefix=""; return {query:v, number:""};}
    if (m[1]) prefix=m[1];
    const number=(m[2]?"산":"")+m[3];
    return {query:prefix ? prefix+" "+number : v, number:prefix ? number : ""};
  });
}
function matchesRegion(input: string, name: string) {
  const tokens = (s: string) => s.trim().replace(/^(강원특별자치도|강원도)(?=\s)/, "강원").split(/\s+/);
  const wanted = tokens(input);
  const actual = tokens(name.replace(/\s+(?:산\s*)?\d+(?:-\d+)?(?:번지)?$/, ""));
  // 읍·면 생략은 허용하되 마지막 동·리는 반드시 일치해야 한다.
  if (actual.pop() !== wanted.pop()) return false;
  let start = 0;
  return wanted.every(word => {
    const index = actual.indexOf(word, start);
    start = index + 1;
    return index >= 0;
  });
}

function selectLot(rows: any[], query: string, number: string) {
  const addresses = rows.filter(row => row?.address && !row.address_type?.startsWith("ROAD"))
    .map(row => row.address);
  if (!addresses.length) throw Error(rows.every(row => row?.address_type?.startsWith("ROAD"))
    ? "도로명주소만 검색됩니다. 동·리와 지번을 확인하세요." : "검색 결과에 지번 정보가 없습니다.");
  const region = query.slice(0, -number.length).trim();
  const local = addresses.filter(a => matchesRegion(region, a.address_name || ""));
  const examples = (list: any[]) => [...new Set(list.map(a => a.address_name).filter(Boolean))].slice(0,3).join(", ");
  if (!local.length) throw Error("입력한 지역과 일치하지 않습니다. 검색 결과 " + examples(addresses));
  const exact = local.filter(a =>
    (a.mountain_yn === "Y" ? "산" : "") + a.main_address_no +
    (Number(a.sub_address_no) ? "-" + a.sub_address_no : "") === number);
  if (!exact.length) throw Error("산 여부 또는 본번·부번이 다릅니다. 검색 결과 " + examples(local));
  const parcels = new Map(exact.map(a => [parcelNumber(a), a]));
  if (parcels.size > 1) throw Error("일치하는 필지가 " + parcels.size + "개입니다. 시·군·구와 읍·면을 추가하세요. " + examples(exact));
  return exact[0];
}

function lookupLot(geocoder:any, query:string, number:string):Promise<any> {
  return new Promise((resolve,reject)=>{
    if (!number) return reject(Error("동·리까지 포함한 지번 주소를 확인하세요."));
    const timer = window.setTimeout(()=>reject(Error("주소 검색 시간 초과")),12000);
    const all: any[] = [];
    const deadline = Date.now() + 12000;
    geocoder.addressSearch(query,(rows:any[],status:string,pagination?:{hasNextPage:boolean;nextPage:()=>void})=>{
      if (Date.now() > deadline) return;
      if (!pagination?.hasNextPage || !rows?.length || status !== window.kakao.maps.services.Status.OK) clearTimeout(timer);
      const codes = window.kakao.maps.services.Status;
      if (status === codes.ZERO_RESULT || (status === codes.OK && !rows?.length))
        return reject(Error("카카오 주소 검색 결과가 없습니다. 지번을 확인하세요."));
      if (status !== codes.OK) return reject(Error("카카오 주소 검색 오류 (" + status + "). 잠시 후 다시 조회하세요."));
      all.push(...rows);
      try {
        if (pagination?.hasNextPage) return pagination.nextPage();
        resolve(selectLot(all,query,number));
      } catch (error) { clearTimeout(timer); reject(error); }
    }, {size:30});
  });
}
