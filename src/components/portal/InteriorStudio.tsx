"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { LivePlacement } from "@/components/portal/DeliveredWorld";
import { formatMoney } from "@/lib/pricing";
import {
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
  finish_id: string | null;
  quantity: number;
  position_x: number;
  position_z: number;
  rotation_deg: number;
  size_m: [number, number, number];
  price_cents: number | null;
  price_status: string;
}

interface InteriorResponse {
  ok: boolean;
  rooms: RoomShape[];
  configs: RoomConfigRow[];
  placements: PlacementRow[];
  catalogue: {
    finishes: FinishOption[];
    assets: CatalogueAsset[];
    categories: string[];
  };
  pricing: { productPricingConfigured: boolean; unpricedItems: number };
  message?: string;
}

const SURFACES = [
  { key: "wallFinishId", column: "wall_finish_id", label: "Wall finish" },
  { key: "floorFinishId", column: "floor_finish_id", label: "Floor finish" },
  { key: "ceilingFinishId", column: "ceiling_finish_id", label: "Ceiling finish" },
] as const;

const NUDGE_M = 0.25;

/** Finds a legal position for a new piece, starting at the room centre. */
function findPlacement(
  room: RoomShape,
  size: [number, number, number],
  existing: Array<{ x: number; z: number; rotationDeg: number; size: [number, number, number] }>,
  doors: DoorZone[],
): { x: number; z: number; rotationDeg: number } | null {
  const centre: Point = room.polygon.reduce(
    (acc, point) => [acc[0] + point[0] / room.polygon.length, acc[1] + point[1] / room.polygon.length],
    [0, 0] as Point,
  );
  for (const rotationDeg of [0, 90]) {
    for (let radius = 0; radius <= 2.4; radius += 0.3) {
      const steps = radius === 0 ? 1 : 8;
      for (let step = 0; step < steps; step += 1) {
        const angle = (step / steps) * Math.PI * 2;
        const x = centre[0] + Math.cos(angle) * radius;
        const z = centre[1] + Math.sin(angle) * radius;
        const check = validatePlacement({ x, z, rotationDeg, size }, room, existing, doors);
        if (check.ok) return { x, z, rotationDeg };
      }
    }
  }
  return null;
}

export function InteriorStudio({
  projectId,
  onPlacementsChange,
}: {
  projectId: string;
  onPlacementsChange?: (placements: LivePlacement[]) => void;
}) {
  const [data, setData] = useState<InteriorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activeRoom, setActiveRoom] = useState<string | null>(null);
  const [selectedPlacement, setSelectedPlacement] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");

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
    void fetchInterior()
      .then((payload) => {
        if (!active) return;
        setData(payload);
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "Could not load the interior.");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchInterior]);

  const send = useCallback(
    async (body: Record<string, unknown>) => {
      setBusy(true);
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
        const payload = (await response.json().catch(() => ({}))) as { message?: string };
        if (!response.ok) {
          setError(payload.message ?? "That change could not be saved.");
          return false;
        }
        setData(await fetchInterior());
        return true;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "That change could not be saved.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [fetchInterior, projectId, token],
  );

  const rooms = data?.rooms ?? [];
  const roomKey = (room: RoomShape) => `${room.floor}:${room.id}`;
  const currentRoom = rooms.find((room) => roomKey(room) === activeRoom) ?? rooms[0] ?? null;
  const config = currentRoom
    ? data?.configs.find(
        (row) => row.floor === currentRoom.floor && row.room_id === currentRoom.id,
      ) ?? null
    : null;

  const roomPlacements = useMemo(
    () =>
      (data?.placements ?? []).filter(
        (row) =>
          currentRoom && row.floor === currentRoom.floor && row.room_id === currentRoom.id,
      ),
    [data?.placements, currentRoom],
  );

  const selectedRow = roomPlacements.find((row) => row.id === selectedPlacement) ?? null;

  const livePlacements = useMemo<LivePlacement[]>(
    () =>
      (data?.placements ?? []).map((row) => ({
        id: row.id,
        floor: Number(row.floor),
        roomId: Number(row.room_id),
        label: row.label,
        x: Number(row.position_x),
        z: Number(row.position_z),
        rotationDeg: Number(row.rotation_deg),
        size: row.size_m,
        selected: row.id === selectedPlacement,
      })),
    [data?.placements, selectedPlacement],
  );

  useEffect(() => {
    onPlacementsChange?.(livePlacements);
  }, [livePlacements, onPlacementsChange]);

  const products = useMemo(() => {
    const all = data?.catalogue.assets ?? [];
    const needle = query.trim().toLowerCase();
    return all.filter((asset) => {
      if (category !== "all" && asset.category !== category) return false;
      if (!needle) return true;
      return (
        asset.label.toLowerCase().includes(needle) ||
        (asset.sku ?? "").toLowerCase().includes(needle) ||
        asset.category.toLowerCase().includes(needle)
      );
    });
  }, [category, data?.catalogue.assets, query]);

  const addProduct = async (asset: CatalogueAsset) => {
    if (!currentRoom) return;
    const spot = findPlacement(
      currentRoom,
      asset.sizeM,
      roomPlacements.map((row) => ({
        x: Number(row.position_x),
        z: Number(row.position_z),
        rotationDeg: Number(row.rotation_deg),
        size: row.size_m,
      })),
      [],
    );
    if (!spot) {
      setError(`There is no clear space left in ${currentRoom.name} for that piece.`);
      return;
    }
    const saved = await send({
      action: "placement.add",
      floor: currentRoom.floor,
      roomId: currentRoom.id,
      assetId: asset.assetId,
      x: spot.x,
      z: spot.z,
      rotationDeg: spot.rotationDeg,
    });
    if (saved) setNotice(`${asset.label} placed in ${currentRoom.name}.`);
  };

  const nudge = async (row: PlacementRow, dx: number, dz: number) => {
    await send({
      action: "placement.update",
      id: row.id,
      x: Number(row.position_x) + dx,
      z: Number(row.position_z) + dz,
    });
  };

  const replaceWith = async (row: PlacementRow, asset: CatalogueAsset) => {
    const saved = await send({ action: "placement.update", id: row.id, assetId: asset.assetId });
    if (saved) setNotice(`${row.label} replaced with ${asset.label}.`);
  };

  const rotate = async (row: PlacementRow, delta: number) => {
    await send({
      action: "placement.update",
      id: row.id,
      rotationDeg: (Number(row.rotation_deg) + delta + 360) % 360,
    });
  };

  const setFinish = async (key: (typeof SURFACES)[number]["key"], value: string | null) => {
    if (!currentRoom) return;
    await send({
      action: "room.finish",
      floor: currentRoom.floor,
      roomId: currentRoom.id,
      roomName: currentRoom.name,
      [key]: value,
    });
  };

  if (loading) {
    return (
      <div className="rounded-[12px] border border-black/[0.08] bg-white p-6">
        <p className="font-body text-[12px] text-neutral-500">Loading the interior studio…</p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-[12px] border border-black/[0.08] bg-white p-6">
        <p className="font-body text-[12px] text-red-700">{error}</p>
      </div>
    );
  }

  if (rooms.length === 0) {
    return (
      <div className="rounded-[12px] border border-black/[0.08] bg-white p-6">
        <p className="font-body text-[12px] text-neutral-600">
          This world has no published room geometry yet, so the interior studio is unavailable.
        </p>
      </div>
    );
  }

  const priced = data?.pricing.productPricingConfigured ?? false;

  return (
    <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
      <aside className="rounded-[12px] border border-black/[0.08] bg-white">
        <div className="border-b border-black/[0.06] px-4 py-3">
          <p className="font-body text-[9px] uppercase tracking-[0.14em] text-neutral-500">Rooms</p>
        </div>
        <ul className="max-h-[420px] overflow-y-auto">
          {rooms.map((room) => {
            const active = currentRoom && roomKey(room) === roomKey(currentRoom);
            return (
              <li key={roomKey(room)}>
                <button
                  type="button"
                  onClick={() => {
                    setActiveRoom(roomKey(room));
                    setSelectedPlacement(null);
                  }}
                  className={`flex w-full items-baseline justify-between gap-3 px-4 py-2.5 text-left ${
                    active ? "bg-[#f4f1ea]" : "hover:bg-[#faf8f4]"
                  }`}
                >
                  <span className="font-body text-[12px] text-[#3f3b33]">{room.name}</span>
                  <span className="font-body text-[10px] tabular-nums text-neutral-500">
                    {room.floor + 1}·{room.areaM2 ? `${room.areaM2.toFixed(0)} m²` : "—"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <div className="space-y-4">
        {currentRoom && (
          <section className="rounded-[12px] border border-black/[0.08] bg-white">
            <div className="flex items-baseline justify-between border-b border-black/[0.06] px-4 py-3">
              <h3 className="font-accent text-[20px] leading-none text-[#171713]">
                {currentRoom.name}
              </h3>
              <span className="font-body text-[10px] uppercase tracking-[0.12em] text-neutral-500">
                Floor {currentRoom.floor + 1} · {currentRoom.areaM2.toFixed(1)} m²
              </span>
            </div>
            <div className="grid gap-3 px-4 py-4 sm:grid-cols-3">
              {SURFACES.map((surface) => {
                const value = (config?.[surface.column] as string | null) ?? "";
                return (
                  <label key={surface.key} className="block">
                    <span className="block font-body text-[9px] uppercase tracking-[0.12em] text-neutral-500">
                      {surface.label}
                    </span>
                    <select
                      value={value}
                      onChange={(event) => void setFinish(surface.key, event.target.value || null)}
                      disabled={busy}
                      className="mt-1 h-9 w-full rounded-[7px] border border-black/[0.12] bg-white px-2 font-body text-[12px]"
                    >
                      <option value="">Engine default</option>
                      {(data?.catalogue.finishes ?? []).map((finish) => (
                        <option key={finish.id} value={finish.id}>
                          {finish.label}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })}
            </div>
          </section>
        )}

        {currentRoom && (
          <section className="rounded-[12px] border border-black/[0.08] bg-white">
            <div className="flex items-baseline justify-between border-b border-black/[0.06] px-4 py-3">
              <h3 className="font-accent text-[20px] leading-none text-[#171713]">
                Placed furniture
              </h3>
              <span className="font-body text-[10px] uppercase tracking-[0.12em] text-neutral-500">
                {roomPlacements.length} item{roomPlacements.length === 1 ? "" : "s"}
              </span>
            </div>
            {roomPlacements.length === 0 ? (
              <p className="px-4 py-4 font-body text-[11.5px] text-neutral-500">
                Nothing placed in this room yet. Choose a piece from the catalogue below.
              </p>
            ) : (
              <ul className="divide-y divide-black/[0.05]">
                {roomPlacements.map((row) => (
                  <li
                    key={row.id}
                    className={`flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 ${
                      row.id === selectedPlacement ? "bg-[#f4f1ea]" : ""
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedPlacement(row.id === selectedPlacement ? null : row.id)}
                      className="min-w-[150px] text-left"
                    >
                      <span className="block font-body text-[12px] text-[#3f3b33]">{row.label}</span>
                      <span className="font-body text-[10px] text-neutral-500">
                        {row.sku ?? row.asset_id} ·{" "}
                        {row.price_cents != null ? formatMoney(row.price_cents) : "price pending"}
                      </span>
                    </button>
                    <div className="flex items-center gap-1">
                      {[
                        { label: "←", dx: -NUDGE_M, dz: 0 },
                        { label: "→", dx: NUDGE_M, dz: 0 },
                        { label: "↑", dx: 0, dz: -NUDGE_M },
                        { label: "↓", dx: 0, dz: NUDGE_M },
                      ].map((control) => (
                        <button
                          key={control.label}
                          type="button"
                          disabled={busy}
                          onClick={() => void nudge(row, control.dx, control.dz)}
                          className="h-7 w-7 rounded-[6px] border border-black/[0.12] font-body text-[11px] text-[#3f3b33] disabled:opacity-40"
                          aria-label={`Move ${control.label}`}
                        >
                          {control.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void rotate(row, 15)}
                        className="h-7 rounded-[6px] border border-black/[0.12] px-2 font-body text-[10px] text-[#3f3b33] disabled:opacity-40"
                      >
                        Rotate
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void send({ action: "placement.remove", id: row.id })}
                        className="h-7 rounded-[6px] border border-black/[0.12] px-2 font-body text-[10px] text-[#a3422a] disabled:opacity-40"
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <section className="rounded-[12px] border border-black/[0.08] bg-white">
          <div className="border-b border-black/[0.06] px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-accent text-[20px] leading-none text-[#171713]">Catalogue</h3>
              <span className="font-body text-[10px] uppercase tracking-[0.12em] text-neutral-500">
                {products.length} of {data?.catalogue.assets.length ?? 0} products
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search products or SKU"
                className="h-9 min-w-[180px] flex-1 rounded-[7px] border border-black/[0.12] px-3 font-body text-[12px]"
              />
              <select
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                className="h-9 rounded-[7px] border border-black/[0.12] bg-white px-2 font-body text-[12px]"
              >
                <option value="all">All categories</option>
                {(data?.catalogue.categories ?? []).map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <ul className="grid max-h-[360px] gap-px overflow-y-auto bg-black/[0.04] sm:grid-cols-2">
            {products.map((asset) => (
              <li key={asset.assetId} className="flex items-start justify-between gap-3 bg-white px-4 py-3">
                <div>
                  <p className="font-body text-[12px] text-[#3f3b33]">{asset.label}</p>
                  <p className="font-body text-[10px] text-neutral-500">
                    {asset.sku ?? asset.assetId} · {asset.sizeM[0].toFixed(2)} × {asset.sizeM[2].toFixed(2)} m
                  </p>
                  <p className="font-body text-[10px] text-neutral-500">
                    {asset.priceMinor != null ? formatMoney(asset.priceMinor) : "Price pending"}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col gap-1">
                  <button
                    type="button"
                    disabled={busy || !currentRoom}
                    onClick={() => void addProduct(asset)}
                    className="rounded-[7px] bg-[#1f5e44] px-2.5 py-1.5 font-body text-[9px] uppercase tracking-[0.1em] text-white disabled:opacity-40"
                  >
                    Place
                  </button>
                  {selectedRow && selectedRow.asset_id !== asset.assetId && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void replaceWith(selectedRow, asset)}
                      className="rounded-[7px] border border-[#1f5e44] px-2.5 py-1.5 font-body text-[9px] uppercase tracking-[0.1em] text-[#1f5e44] disabled:opacity-40"
                      title={`Replace ${selectedRow.label} with this piece`}
                    >
                      Replace
                    </button>
                  )}
                </div>
              </li>
            ))}
            {products.length === 0 && (
              <li className="bg-white px-4 py-4 font-body text-[11.5px] text-neutral-500">
                No products match that search.
              </li>
            )}
          </ul>
        </section>

        {!priced && (
          <p className="rounded-[10px] border border-[#d8c6a9] bg-[#fbf6ec] px-4 py-3 font-body text-[11px] leading-5 text-[#7a5a24]">
            Product prices are not configured yet, so this arrangement is saved but not billed.
            Creston will price it from the approved rate card before issuing a quote.
          </p>
        )}
        {notice && <p className="font-body text-[11px] text-[#1f5e44]">{notice}</p>}
        {error && <p className="font-body text-[11px] text-[#a3422a]">{error}</p>}
      </div>
    </div>
  );
}
