"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DeliveredWorld, { type LivePlacement } from "@/components/portal/DeliveredWorld";
import { CATALOGUE, isStackableAsset, isSupportSurfaceAsset } from "@/lib/catalogue";
import { formatMoney } from "@/lib/pricing";
import {
  findRoomInteriorPoint,
  resolveRoomForPoint,
  validatePlacement,
  type DoorZone,
  type Point,
  type RoomShape,
} from "@/lib/interiorValidation";
import { getSupabaseClient } from "@/lib/supabase";

interface CatalogueAsset {
  assetId: string;
  sku?: string | null;
  label: string;
  category: string;
  description?: string;
  sizeM: [number, number, number];
  imageUrl?: string | null;
  priceMinor?: number | null;
  priceStatus?: string;
}

interface FinishOption {
  id: string;
  label: string;
  style: string;
  swatches: Record<string, string>;
}

interface RoomConfigRow {
  floor: number;
  room_id: number;
  wall_finish_id: string | null;
  floor_finish_id: string | null;
  ceiling_finish_id: string | null;
}

interface PlacementRow {
  id: string;
  floor: number;
  room_id: number;
  asset_id: string;
  sku: string | null;
  label: string;
  variant_id?: string | null;
  finish_id: string | null;
  quantity: number;
  position_x: number;
  position_y?: number;
  position_z: number;
  rotation_deg: number;
  size_m: [number, number, number];
  price_cents: number | null;
  price_status: string;
}

interface BakedBaselineItem {
  id: string;
  assetId: string;
  x: number;
  z: number;
  rotationDeg: number;
}

interface InteriorResponse {
  ok: boolean;
  rooms: RoomShape[];
  doors?: Array<DoorZone & { floor?: number }>;
  configs: RoomConfigRow[];
  placements: PlacementRow[];
  bakedPlacementIds?: string[];
  bakedBaseline?: BakedBaselineItem[];
  catalogue: {
    finishes: FinishOption[];
    assets: CatalogueAsset[];
    categories: string[];
  };
  pricing: { productPricingConfigured: boolean; unpricedItems: number };
  message?: string;
}

const SURFACES = [
  { key: "wallFinishId", column: "wall_finish_id", label: "Wall" },
  { key: "floorFinishId", column: "floor_finish_id", label: "Floor" },
  { key: "ceilingFinishId", column: "ceiling_finish_id", label: "Ceiling" },
] as const;

/** React Bits-style pointer-tracked spotlight card (zero React re-renders on hover). */
function SpotlightCard({
  children,
  className = "",
  style,
}: {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const spotRef = useRef<HTMLDivElement>(null);

  return (
    <div
      ref={cardRef}
      onPointerMove={(e) => {
        const rect = cardRef.current?.getBoundingClientRect();
        const el = spotRef.current;
        if (!rect || !el) return;
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        el.style.background = `radial-gradient(160px circle at ${x}px ${y}px, rgba(16, 185, 129, 0.16), transparent 72%)`;
        el.style.opacity = "1";
      }}
      onPointerLeave={() => {
        if (spotRef.current) spotRef.current.style.opacity = "0";
      }}
      style={{ position: "relative", ...style }}
      className={className}
    >
      <div
        ref={spotRef}
        aria-hidden="true"
        style={{
          pointerEvents: "none",
          position: "absolute",
          inset: 0,
          borderRadius: "inherit",
          opacity: 0,
          transition: "opacity 220ms ease",
          zIndex: 1,
        }}
      />
      {children}
    </div>
  );
}

function findPlacement(
  room: RoomShape,
  size: [number, number, number],
  existing: Array<{ x: number; y?: number; z: number; rotationDeg: number; size: [number, number, number] }>,
  doors: DoorZone[],
): { x: number; y: number; z: number; rotationDeg: number } | null {
  const centre: Point = findRoomInteriorPoint(room.polygon);
  for (const rotationDeg of [0, 90, 180, 270]) {
    for (let radius = 0; radius <= 6.0; radius += 0.25) {
      const steps = radius === 0 ? 1 : 12;
      for (let step = 0; step < steps; step += 1) {
        const angle = (step / steps) * Math.PI * 2;
        const x = centre[0] + Math.cos(angle) * radius;
        const z = centre[1] + Math.sin(angle) * radius;
        const check = validatePlacement({ x, y: 0, z, rotationDeg, size }, room, existing, doors);
        if (check.ok) return { x, y: 0, z, rotationDeg };
      }
    }
  }
  return null;
}

export function WorldWithCatalog({
  projectId,
  glbUrl,
  collisionUrl,
  onStill,
  defaultOpen = false,
  className = "",
}: {
  projectId: string;
  glbUrl: string;
  collisionUrl: string | null;
  onStill?: (blob: Blob) => void;
  defaultOpen?: boolean;
  className?: string;
}) {
  const [data, setData] = useState<InteriorResponse | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(defaultOpen);
  const [tab, setTab] = useState<"add" | "room">("add");
  const [activeRoom, setActiveRoom] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [swapTargetId, setSwapTargetId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rotTimerRef = useRef<number | null>(null);
  const mutationSeqRef = useRef<Record<string, number>>({});
  const dataRef = useRef<InteriorResponse | null>(null);
  dataRef.current = data;

  const token = useCallback(async () => {
    const { data: session } = await getSupabaseClient().auth.getSession();
    const value = session.session?.access_token;
    if (!value) throw new Error("Your session has expired. Sign in again.");
    return value;
  }, []);

  const fetchInterior = useCallback(async () => {
    const response = await fetch(
      `/api/portal/projects/${encodeURIComponent(projectId)}/interior`,
      { headers: { Authorization: `Bearer ${await token()}` } },
    );
    const payload = (await response.json()) as InteriorResponse;
    if (!response.ok) throw new Error(payload.message ?? "Could not load the interior.");
    return payload;
  }, [projectId, token]);

  useEffect(() => {
    let active = true;
    const fallbackData: InteriorResponse = {
      ok: true,
      rooms: [],
      configs: [],
      placements: [],
      catalogue: {
        finishes: CATALOGUE.finishes.map((p) => ({
          id: p.id,
          label: p.label,
          style: p.style,
          swatches: p.swatches,
        })),
        assets: CATALOGUE.assets,
        categories: CATALOGUE.categories,
      },
      pricing: { productPricingConfigured: false, unpricedItems: 0 },
    };
    if (!projectId) {
      setData(fallbackData);
      return;
    }
    void fetchInterior()
      .then((payload) => {
        if (active) setData(payload);
      })
      .catch(() => {
        if (active) setData(fallbackData);
      });
    return () => {
      active = false;
      if (rotTimerRef.current) window.clearTimeout(rotTimerRef.current);
    };
  }, [fetchInterior, projectId]);

  const send = useCallback(
    async (body: Record<string, unknown>, silentBusy = false) => {
      const action = String(body.action ?? "");
      const targetId = typeof body.id === "string" ? body.id : null;
      const reqSeq = targetId ? (mutationSeqRef.current[targetId] ?? 0) : 0;

      if (!silentBusy) setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const response = await fetch(
          `/api/portal/projects/${encodeURIComponent(projectId)}/interior`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${await token()}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          message?: string;
          placement?: PlacementRow;
          config?: RoomConfigRow;
        };
        if (!response.ok) {
          setError(payload.message ?? "Could not save that change.");
          // Only revert via fetchInterior if no newer local edit superseded this request.
          if (!targetId || (mutationSeqRef.current[targetId] ?? 0) === reqSeq) {
            setData(await fetchInterior());
          }
          return false;
        }

        if (action === "placement.add" && payload.placement) {
          const saved = payload.placement;
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  placements: prev.placements.some((r) => r.id === saved.id)
                    ? prev.placements.map((r) => (r.id === saved.id ? saved : r))
                    : [...prev.placements, saved],
                }
              : prev,
          );
          return true;
        }

        if (action === "placement.update" && payload.placement) {
          const saved = payload.placement;
          // Ignore stale responses if the user already moved/rotated this item again.
          if (targetId && (mutationSeqRef.current[targetId] ?? 0) !== reqSeq) {
            return true;
          }
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  placements: prev.placements.map((r) => (r.id === saved.id ? saved : r)),
                }
              : prev,
          );
          return true;
        }

        if (action === "placement.remove" && targetId) {
          setData((prev) =>
            prev
              ? { ...prev, placements: prev.placements.filter((r) => r.id !== targetId) }
              : prev,
          );
          return true;
        }

        if (action === "placement.clear") {
          setData((prev) => {
            if (!prev) return prev;
            const floor = body.floor != null ? Number(body.floor) : null;
            const roomId = body.roomId != null ? Number(body.roomId) : null;
            return {
              ...prev,
              placements: prev.placements.filter(
                (r) =>
                  (floor != null && r.floor !== floor) ||
                  (roomId != null && r.room_id !== roomId),
              ),
            };
          });
          return true;
        }

        if (action === "room.finish" && payload.config) {
          const savedCfg = payload.config;
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  configs: prev.configs.some(
                    (c) => c.floor === savedCfg.floor && c.room_id === savedCfg.room_id,
                  )
                    ? prev.configs.map((c) =>
                        c.floor === savedCfg.floor && c.room_id === savedCfg.room_id
                          ? savedCfg
                          : c,
                      )
                    : [...prev.configs, savedCfg],
                }
              : prev,
          );
          return true;
        }

        setData(await fetchInterior());
        return true;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Could not save that change.");
        return false;
      } finally {
        if (!silentBusy) setBusy(false);
      }
    },
    [fetchInterior, projectId, token],
  );

  const rooms = data?.rooms ?? [];
  const roomKey = (room: RoomShape) => `${room.floor}:${room.id}`;
  const currentRoom = rooms.find((room) => roomKey(room) === activeRoom) ?? rooms[0] ?? null;
  const config = currentRoom
    ? data?.configs.find((row) => row.floor === currentRoom.floor && row.room_id === currentRoom.id) ?? null
    : null;

  const roomPlacements = useMemo(
    () =>
      (data?.placements ?? []).filter(
        (row) => currentRoom && row.floor === currentRoom.floor && row.room_id === currentRoom.id,
      ),
    [data?.placements, currentRoom],
  );

  const selectedRow = useMemo(
    () => (data?.placements ?? []).find((row) => row.id === selectedId) ?? null,
    [data?.placements, selectedId],
  );

  useEffect(() => {
    if (!selectedId || !data) return;
    const hit = data.placements.find((row) => row.id === selectedId);
    if (hit) setActiveRoom(`${hit.floor}:${hit.room_id}`);
  }, [data, selectedId]);

  const bakedBaselineMap = useMemo(() => {
    const map = new Map<string, BakedBaselineItem>();
    for (const item of data?.bakedBaseline ?? []) map.set(item.id, item);
    return map;
  }, [data?.bakedBaseline]);

  const { livePlacements, hiddenBakedIds } = useMemo(() => {
    const placements = data?.placements ?? [];
    const presentBakedIds = new Set<string>();
    const list: LivePlacement[] = placements.map((row) => {
      const bakedId =
        row.variant_id && row.variant_id.startsWith("baked:")
          ? row.variant_id.slice("baked:".length)
          : null;
      if (bakedId) presentBakedIds.add(bakedId);
      const base = bakedId ? bakedBaselineMap.get(bakedId) : null;
      const modified = Boolean(
        !base ||
          base.assetId !== row.asset_id ||
          Math.abs(base.x - Number(row.position_x)) > 0.015 ||
          Math.abs(base.z - Number(row.position_z)) > 0.015 ||
          Math.abs(((base.rotationDeg - Number(row.rotation_deg) + 540) % 360) - 180) > 0.5 ||
          row.finish_id,
      );
      return {
        id: row.id,
        assetId: row.asset_id,
        bakedId,
        overrideBaked: modified,
        floor: Number(row.floor),
        roomId: Number(row.room_id),
        label: row.label,
        x: Number(row.position_x),
        y: Number(row.position_y ?? 0),
        z: Number(row.position_z),
        rotationDeg: Number(row.rotation_deg),
        size: row.size_m,
        selected: row.id === selectedId,
      };
    });
    const hidden = (data?.bakedPlacementIds ?? []).filter((id) => !presentBakedIds.has(id));
    return { livePlacements: list, hiddenBakedIds: hidden };
  }, [bakedBaselineMap, data?.bakedPlacementIds, data?.placements, selectedId]);

  // Count how many of each product are already in the current room, sorting unplaced items first.
  const countInRoom = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of roomPlacements) {
      counts.set(row.asset_id, (counts.get(row.asset_id) ?? 0) + 1);
    }
    return counts;
  }, [roomPlacements]);

  const products = useMemo(() => {
    const all = data?.catalogue.assets ?? [];
    const needle = query.trim().toLowerCase();
    return all
      .filter((asset) => {
        if (category !== "all" && asset.category !== category) return false;
        if (!needle) return true;
        return (
          asset.label.toLowerCase().includes(needle) ||
          (asset.sku ?? "").toLowerCase().includes(needle) ||
          asset.category.toLowerCase().includes(needle)
        );
      })
      .sort((a, b) => {
        const ca = countInRoom.get(a.assetId) ?? 0;
        const cb = countInRoom.get(b.assetId) ?? 0;
        if ((ca === 0) !== (cb === 0)) return ca === 0 ? -1 : 1;
        return a.label.localeCompare(b.label);
      });
  }, [category, countInRoom, data?.catalogue.assets, query]);

  const handleMove = useCallback(
    (id: string, x: number, z: number, y?: number) => {
      mutationSeqRef.current[id] = (mutationSeqRef.current[id] ?? 0) + 1;
      const snapshot = dataRef.current;
      const current = snapshot?.placements.find((r) => r.id === id);
      const nextRoom =
        current && snapshot
          ? resolveRoomForPoint([x, z], current.floor, snapshot.rooms, current.room_id, 3.0)
          : null;
      const nextRoomId = nextRoom?.id ?? current?.room_id;

      setData((prev) =>
        prev
          ? {
              ...prev,
              placements: prev.placements.map((r) =>
                r.id === id
                  ? {
                      ...r,
                      position_x: x,
                      position_z: z,
                      ...(y !== undefined ? { position_y: y } : {}),
                      ...(nextRoomId !== undefined ? { room_id: nextRoomId } : {}),
                    }
                  : r,
              ),
            }
          : prev,
      );
      void send(
        {
          action: "placement.update",
          id,
          x,
          z,
          ...(y !== undefined ? { y } : {}),
          ...(nextRoomId !== undefined ? { roomId: nextRoomId } : {}),
        },
        true,
      );
    },
    [send],
  );

  const handleSetRotation = useCallback(
    (id: string, deg: number, debounce = false) => {
      const normalized = ((deg % 360) + 360) % 360;
      mutationSeqRef.current[id] = (mutationSeqRef.current[id] ?? 0) + 1;
      setData((prev) =>
        prev
          ? {
              ...prev,
              placements: prev.placements.map((r) =>
                r.id === id ? { ...r, rotation_deg: normalized } : r,
              ),
            }
          : prev,
      );
      if (rotTimerRef.current) window.clearTimeout(rotTimerRef.current);
      if (debounce) {
        rotTimerRef.current = window.setTimeout(() => {
          void send({ action: "placement.update", id, rotationDeg: normalized }, true);
        }, 180);
      } else {
        void send({ action: "placement.update", id, rotationDeg: normalized }, true);
      }
    },
    [send],
  );

  const handleRotateDelta = useCallback(
    (id: string, delta: number) => {
      const target = data?.placements.find((r) => r.id === id);
      if (!target) return;
      handleSetRotation(id, Number(target.rotation_deg) + delta, false);
    },
    [data?.placements, handleSetRotation],
  );

  const handleSwapOpen = useCallback(
    (id: string) => {
      const row = data?.placements.find((r) => r.id === id);
      const asset = data?.catalogue.assets.find((a) => a.assetId === row?.asset_id);
      setSwapTargetId(id);
      setSelectedId(id);
      if (asset?.category) setCategory(asset.category);
      setTab("add");
      setCatalogOpen(true);
    },
    [data?.catalogue.assets, data?.placements],
  );

  const handleRemove = useCallback(
    (id: string) => {
      if (selectedId === id) setSelectedId(null);
      if (swapTargetId === id) setSwapTargetId(null);
      void send({ action: "placement.remove", id });
    },
    [selectedId, send, swapTargetId],
  );

  const addProduct = async (asset: CatalogueAsset) => {
    if (!currentRoom) {
      setError("Sign in as the project owner to add furniture to this room.");
      return;
    }
    const roomDoors = (data?.doors ?? []).filter(
      (door) => (door.floor ?? 0) === currentRoom.floor,
    );
    const existingInRoom = roomPlacements.map((row) => ({
      x: Number(row.position_x),
      y: Number(row.position_y ?? 0),
      z: Number(row.position_z),
      rotationDeg: Number(row.rotation_deg),
      size: row.size_m,
    }));

    let spot: { x: number; y: number; z: number; rotationDeg: number } | null = null;
    if (isStackableAsset(asset.assetId)) {
      for (const surface of roomPlacements) {
        if (!isSupportSurfaceAsset(surface.asset_id)) continue;
        const topY = Number(surface.position_y ?? 0) + Number(surface.size_m[1] ?? 0.5);
        const candidate = {
          x: Number(surface.position_x),
          y: topY,
          z: Number(surface.position_z),
          rotationDeg: Number(surface.rotation_deg),
          size: asset.sizeM,
        };
        if (validatePlacement(candidate, currentRoom, existingInRoom, roomDoors).ok) {
          spot = candidate;
          break;
        }
      }
    }

    let relaxed = false;
    if (!spot) {
      spot = findPlacement(currentRoom, asset.sizeM, existingInRoom, roomDoors);
    }
    if (!spot) {
      spot = findPlacement(currentRoom, asset.sizeM, existingInRoom, []);
      if (spot) relaxed = true;
    }
    if (!spot) {
      setError(`No clear space left in ${currentRoom.name} for ${asset.label}.`);
      return;
    }
    const ok = await send({
      action: "placement.add",
      floor: currentRoom.floor,
      roomId: currentRoom.id,
      assetId: asset.assetId,
      x: spot.x,
      y: spot.y,
      z: spot.z,
      rotationDeg: spot.rotationDeg,
      ...(relaxed ? { relaxed: true } : {}),
    });
    if (ok) {
      setNotice(
        spot.y > 0.05
          ? `Placed ${asset.label} on table in ${currentRoom.name}.`
          : `Added ${asset.label} to ${currentRoom.name}.`,
      );
    }
  };

  const replaceSelectedWith = async (asset: CatalogueAsset) => {
    if (!swapTargetId) return;
    const ok = await send({ action: "placement.update", id: swapTargetId, assetId: asset.assetId });
    if (ok) {
      setNotice(`Swapped to ${asset.label}.`);
      setSwapTargetId(null);
    }
  };

  const drawerContent = data ? (
    <div className="flex h-full flex-col" style={{ color: "#111827" }}>
      {/* Header: React Bits sliding segmented tabs + fold button */}
      <div
        style={{ borderBottom: "1px solid rgba(0, 0, 0, 0.06)" }}
        className="flex items-center justify-between gap-2 px-3 py-2.5"
      >
        <div
          style={{ backgroundColor: "rgba(0, 0, 0, 0.055)", borderRadius: 9999 }}
          className="relative grid flex-1 grid-cols-2 p-0.5"
        >
          <span
            aria-hidden="true"
            style={{
              position: "absolute",
              top: 2,
              bottom: 2,
              left: 2,
              width: "calc(50% - 2px)",
              borderRadius: 9999,
              backgroundColor: "rgba(255, 255, 255, 0.92)",
              boxShadow: "0 1px 3px rgba(0, 0, 0, 0.1)",
              transform: tab === "add" ? "translateX(0%)" : "translateX(100%)",
              transition: "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          />
          <button
            type="button"
            onClick={() => setTab("add")}
            style={{ color: tab === "add" ? "#111827" : "#4b5563" }}
            className="relative z-10 py-1.5 text-center font-body text-[11px] font-semibold transition-colors"
          >
            Add Furniture
          </button>
          <button
            type="button"
            onClick={() => setTab("room")}
            style={{ color: tab === "room" ? "#111827" : "#4b5563" }}
            className="relative z-10 py-1.5 text-center font-body text-[11px] font-semibold transition-colors"
          >
            In Room ({roomPlacements.length})
          </button>
        </div>
        <button
          type="button"
          onClick={() => setCatalogOpen(false)}
          aria-label="Fold catalog"
          title="Fold catalog"
          style={{ color: "#4b5563" }}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition hover:bg-black/5 hover:text-[#111827]"
        >
          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" aria-hidden="true">
            <path d="M8 5l5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      {/* Filters: Room selector + Search + Category Dropdown */}
      <div
        style={{ borderBottom: "1px solid rgba(0, 0, 0, 0.06)" }}
        className="space-y-2 px-3 py-2.5"
      >
        {currentRoom && (
          <div className="relative flex items-center">
            <svg
              viewBox="0 0 20 20"
              className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#059669]"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M10 2.5a5 5 0 0 0-5 5c0 3.7 5 9.5 5 9.5s5-5.8 5-9.5a5 5 0 0 0-5-5Z"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <circle cx="10" cy="7.5" r="1.5" fill="currentColor" />
            </svg>
            <select
              value={roomKey(currentRoom)}
              onChange={(e) => {
                setActiveRoom(e.target.value);
                setSelectedId(null);
              }}
              aria-label="Active room"
              style={{
                backgroundColor: "rgba(255, 255, 255, 0.65)",
                color: "#111827",
                border: "1px solid rgba(0, 0, 0, 0.08)",
              }}
              className="h-8 w-full rounded-xl pl-8 pr-2.5 font-body text-[11px] font-medium outline-none transition focus:border-[#10b981]"
            >
              {rooms.map((room) => (
                <option key={roomKey(room)} value={roomKey(room)} className="bg-white text-[#111827]">
                  {rooms.some((r) => r.floor !== room.floor) ? `F${room.floor + 1} · ` : ""}
                  {room.name} · {room.areaM2.toFixed(0)} m²
                </option>
              ))}
            </select>
          </div>
        )}

        {tab === "add" && (
          <>
            {swapTargetId && (
              <div className="flex items-center justify-between rounded-xl border border-[#10b981]/40 bg-[#ecfdf5]/90 px-2.5 py-1.5 font-body text-[10.5px] text-[#065f46]">
                <span>Swapping selected piece</span>
                <button type="button" onClick={() => setSwapTargetId(null)} className="font-semibold underline">
                  Cancel
                </button>
              </div>
            )}
            <div className="grid grid-cols-[1fr_auto] gap-1.5">
              <div className="relative flex items-center">
                <svg
                  viewBox="0 0 20 20"
                  className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-neutral-500"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M13.2 13.2 16.8 16.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search..."
                  style={{
                    backgroundColor: "rgba(255, 255, 255, 0.65)",
                    color: "#111827",
                    border: "1px solid rgba(0, 0, 0, 0.08)",
                    paddingLeft: 28,
                    paddingRight: 22,
                  }}
                  className="h-8 w-full rounded-xl pl-8 pr-6 font-body text-[11px] placeholder:text-neutral-500 outline-none transition focus:border-[#10b981] focus:bg-white/90"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="Clear search"
                    className="absolute right-2 text-[11px] text-neutral-400 hover:text-neutral-700"
                  >
                    ✕
                  </button>
                )}
              </div>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                aria-label="Furniture category"
                style={{
                  backgroundColor: "rgba(255, 255, 255, 0.65)",
                  color: "#111827",
                  border: "1px solid rgba(0, 0, 0, 0.08)",
                }}
                className="h-8 max-w-[104px] rounded-xl px-2 font-body text-[11px] font-medium capitalize outline-none transition focus:border-[#10b981]"
              >
                <option value="all" className="bg-white text-[#111827]">
                  All
                </option>
                {(data.catalogue.categories ?? []).map((cat) => (
                  <option key={cat} value={cat} className="bg-white capitalize text-[#111827]">
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
      </div>

      {tab === "add" ? (
        <div
          style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}
          className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5 [&::-webkit-scrollbar]:hidden"
        >
          {products.length === 0 ? (
            <p className="py-10 text-center font-body text-[11px] text-[#6b7280]">
              No matching furniture.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {products.map((asset) => {
                const qty = countInRoom.get(asset.assetId) ?? 0;
                const thumbUrl = asset.imageUrl || `/catalogue/thumbs/${asset.assetId}.png`;
                return (
                  <SpotlightCard
                    key={asset.assetId}
                    style={{
                      backgroundColor: "rgba(255, 255, 255, 0.56)",
                      borderRadius: 14,
                      border: "1px solid rgba(255, 255, 255, 0.72)",
                      boxShadow: "0 2px 8px rgba(0, 0, 0, 0.04)",
                    }}
                    className="group flex flex-col p-1.5 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md"
                  >
                    <div
                      style={{
                        backgroundColor: "rgba(243, 244, 246, 0.75)",
                        borderRadius: 10,
                      }}
                      className="relative aspect-[5/4] w-full overflow-hidden"
                    >
                      <img
                        src={thumbUrl}
                        alt={asset.label}
                        loading="lazy"
                        className="h-full w-full object-contain p-1.5 transition-transform duration-300 group-hover:scale-105"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void addProduct(asset)}
                        aria-label={`Add ${asset.label}`}
                        title={`Add ${asset.label}`}
                        style={{ top: 6, right: 6, backgroundColor: "#10b981", color: "#ffffff" }}
                        className="absolute z-10 flex h-6 w-6 items-center justify-center rounded-full font-body text-[15px] leading-none shadow-sm transition-transform duration-150 hover:scale-110 active:scale-90 disabled:opacity-40"
                      >
                        +
                      </button>
                      {qty > 0 && (
                        <span
                          style={{ backgroundColor: "rgba(255, 255, 255, 0.92)", color: "#065f46" }}
                          className="absolute bottom-1.5 left-1.5 z-10 rounded-full px-1.5 py-0.5 font-body text-[9px] font-semibold shadow-sm"
                        >
                          {qty} in room
                        </span>
                      )}
                    </div>
                    <div className="relative z-10 mt-1.5 px-1 pb-0.5">
                      <p style={{ color: "#111827" }} className="truncate font-body text-[11px] font-semibold">
                        {asset.label}
                      </p>
                      <div
                        style={{ color: "#6b7280" }}
                        className="mt-0.5 flex items-center justify-between gap-1 font-body text-[9.5px] tabular-nums"
                      >
                        <span className="truncate">
                          {asset.sizeM[0].toFixed(2)} × {asset.sizeM[2].toFixed(2)} m
                        </span>
                        {asset.priceMinor != null && (
                          <span className="shrink-0 font-semibold text-[#111827]">
                            {formatMoney(asset.priceMinor)}
                          </span>
                        )}
                      </div>
                      {swapTargetId && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void replaceSelectedWith(asset)}
                          className="mt-1.5 w-full rounded-lg border border-[#10b981]/50 bg-[#ecfdf5] py-0.5 font-body text-[9.5px] font-semibold text-[#065f46] transition hover:bg-[#d1fae5] disabled:opacity-40"
                        >
                          Swap
                        </button>
                      )}
                    </div>
                  </SpotlightCard>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div
          style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}
          className="flex min-h-0 flex-1 flex-col space-y-3.5 overflow-y-auto px-3 py-3 [&::-webkit-scrollbar]:hidden"
        >
          {selectedRow && (
            <SpotlightCard
              style={{
                backgroundColor: "rgba(255, 255, 255, 0.72)",
                borderRadius: 14,
                border: "1px solid rgba(16, 185, 129, 0.45)",
              }}
              className="space-y-2.5 p-3 shadow-sm"
            >
              <div className="relative z-10 flex items-center justify-between gap-2">
                <p className="truncate font-body text-[12px] font-semibold text-[#111827]">
                  {selectedRow.label}
                </p>
                <span className="rounded-full bg-[#ecfdf5] px-2 py-0.5 font-body text-[10px] font-semibold tabular-nums text-[#059669]">
                  {Math.round(Number(selectedRow.rotation_deg))}°
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={359}
                value={Math.round(Number(selectedRow.rotation_deg)) % 360}
                onChange={(e) => handleSetRotation(selectedRow.id, Number(e.target.value), true)}
                aria-label="Rotation angle"
                className="relative z-10 w-full accent-[#10b981]"
              />
              <div className="relative z-10 flex items-center justify-between gap-1">
                {([-90, -15, 15, 90] as const).map((step) => (
                  <button
                    key={step}
                    type="button"
                    onClick={() => handleRotateDelta(selectedRow.id, step)}
                    className="flex-1 rounded-lg border border-black/10 bg-white/80 py-1 font-body text-[10px] font-medium text-[#374151] transition hover:bg-white active:scale-95"
                  >
                    {step > 0 ? `+${step}°` : `${step}°`}
                  </button>
                ))}
              </div>
              <select
                value={selectedRow.finish_id ?? ""}
                disabled={busy}
                onChange={(e) =>
                  void send({
                    action: "placement.update",
                    id: selectedRow.id,
                    finishId: e.target.value || null,
                  })
                }
                className="relative z-10 h-8 w-full rounded-xl border border-black/10 bg-white/80 px-2 font-body text-[11px] text-[#111827] outline-none"
              >
                <option value="">Default finish</option>
                {(data.catalogue.finishes ?? []).map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </SpotlightCard>
          )}

          <div>
            <p className="mb-2 font-body text-[9.5px] font-semibold uppercase tracking-[0.16em] text-[#6b7280]">
              Items in {currentRoom?.name}
            </p>
            {roomPlacements.length === 0 ? (
              <p className="rounded-xl bg-white/45 px-3 py-4 text-center font-body text-[11px] text-[#6b7280]">
                No items yet — switch to Add Furniture to place pieces.
              </p>
            ) : (
              <div className="space-y-1.5">
                {roomPlacements.map((row) => (
                  <div
                    key={row.id}
                    style={{
                      backgroundColor:
                        row.id === selectedId ? "rgba(236, 253, 245, 0.88)" : "rgba(255, 255, 255, 0.56)",
                      border:
                        row.id === selectedId
                          ? "1px solid rgba(16, 185, 129, 0.45)"
                          : "1px solid rgba(255, 255, 255, 0.7)",
                    }}
                    className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 transition"
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedId(row.id === selectedId ? null : row.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <img
                        src={`/catalogue/thumbs/${row.asset_id}.png`}
                        alt=""
                        className="h-7 w-7 shrink-0 rounded-lg bg-white/80 object-contain p-0.5"
                      />
                      <span className="min-w-0 flex-1 truncate font-body text-[11px] font-medium text-[#111827]">
                        {row.label}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRemove(row.id)}
                      className="rounded-lg px-1.5 py-0.5 font-body text-[10px] text-red-600/80 transition hover:bg-red-50 hover:text-red-700"
                      aria-label={`Remove ${row.label}`}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {currentRoom && (
            <div className="space-y-2 border-t border-black/8 pt-3">
              <p className="font-body text-[9.5px] font-semibold uppercase tracking-[0.16em] text-[#6b7280]">
                Room finishes
              </p>
              <div className="grid grid-cols-3 gap-1.5">
                {SURFACES.map((surface) => {
                  const val = (config?.[surface.column] as string | null) ?? "";
                  return (
                    <label key={surface.key} className="block">
                      <span className="mb-1 block font-body text-[9.5px] text-[#6b7280]">
                        {surface.label}
                      </span>
                      <select
                        value={val}
                        disabled={busy}
                        onChange={(e) =>
                          void send({
                            action: "room.finish",
                            floor: currentRoom.floor,
                            roomId: currentRoom.id,
                            roomName: currentRoom.name,
                            [surface.key]: e.target.value || null,
                          })
                        }
                        className="h-7 w-full rounded-lg border border-black/10 bg-white/70 px-1.5 font-body text-[10px] text-[#111827] outline-none"
                      >
                        <option value="">Default</option>
                        {(data.catalogue.finishes ?? []).map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      <div
        style={{ borderTop: "1px solid rgba(0, 0, 0, 0.06)" }}
        className="space-y-2 px-3 py-2.5"
      >
        {(notice || error) && (
          <p className={`font-body text-[10.5px] ${error ? "text-red-600" : "text-[#059669]"}`}>
            {error ?? notice}
          </p>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void send({ action: "rebuild.request" }).then((ok) => {
              if (ok) setNotice("Updated Cycles bake queued for Creston Admin.");
            })
          }
          style={{
            backgroundColor: "rgba(255, 255, 255, 0.65)",
            color: "#065f46",
            borderColor: "rgba(16, 185, 129, 0.5)",
            borderRadius: 9999,
          }}
          className="w-full border py-2 font-body text-[10.5px] font-semibold tracking-[0.04em] transition hover:bg-[#10b981] hover:text-white active:scale-[0.98] disabled:opacity-40"
        >
          Request Updated Bake
        </button>
      </div>
    </div>
  ) : null;

  return (
    <DeliveredWorld
      glbUrl={glbUrl}
      collisionUrl={collisionUrl}
      onStill={onStill}
      livePlacements={livePlacements}
      hiddenBakedIds={hiddenBakedIds}
      validationRooms={rooms}
      validationDoors={data?.doors ?? []}
      onCurrentRoomChange={(floor, roomId) => {
        setActiveRoom(`${floor}:${roomId}`);
      }}
      onSelectPlacement={setSelectedId}
      onMovePlacement={handleMove}
      onRotatePlacement={handleRotateDelta}
      onSetRotationPlacement={(id, deg) => handleSetRotation(id, deg, false)}
      onSwapPlacement={handleSwapOpen}
      onRemovePlacement={handleRemove}
      hasCatalog={Boolean(drawerContent)}
      catalogOpen={catalogOpen}
      onToggleCatalog={() => setCatalogOpen((o) => !o)}
      drawerContent={drawerContent}
      className={className}
    />
  );
}
