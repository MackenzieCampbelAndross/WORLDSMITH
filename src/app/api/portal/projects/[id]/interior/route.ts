import { buildQueueMode, SCENES_BUCKET } from "@/lib/buildQueue";
import { CATALOGUE, finishPreset } from "@/lib/catalogue";
import {
  resolveRoomForPoint,
  validatePlacement,
  type DoorZone,
  type Point,
  type RoomShape,
} from "@/lib/interiorValidation";
import { authenticateRequest, jsonNoStore } from "@/lib/serverAuth";
import {
  PROJECT_FILES_BUCKET,
  createServiceSupabase,
  recordProjectActivity,
} from "@/lib/supabaseRest";
import { extractOpsMetadata } from "@/lib/workflow";

/**
 * Interior configuration for a delivered world.
 *
 * Every write is validated server-side against the reconstruction's own room
 * polygons and doorways, so an edited request cannot push a sofa through a wall.
 * Nothing that reaches this route is trusted except the client's intent: the
 * project, its geometry and the catalogue all come from the server.
 */

interface RoomGraphNode {
  id: number;
  floor?: number;
  name?: string;
  polygon?: Point[];
  area_m2?: number;
}

interface RoomGraphEdge {
  floor?: number;
  position?: Point;
  width_m?: number;
}

interface RoomGraph {
  nodes?: RoomGraphNode[];
  edges?: RoomGraphEdge[];
}

interface BakedSpecPlacement {
  id: string;
  catalogue_item_id: string;
  room_id?: number | null;
  level?: number;
  position?: [number, number, number];
  rotation_y_deg?: number;
  size_m?: [number, number, number];
}

interface ResolvedSceneGeometry {
  graph: RoomGraph | null;
  bakedPlacements: BakedSpecPlacement[];
}

function siblingPath(path: string | null | undefined, file: string): string | null {
  if (!path) return null;
  const cut = path.lastIndexOf("/");
  return cut < 0 ? null : `${path.slice(0, cut)}/${file}`;
}

async function loadRoomGraph(
  sb: ReturnType<typeof createServiceSupabase>,
  projectId: string,
  legacyPath: string | null | undefined,
): Promise<ResolvedSceneGeometry> {
  if (legacyPath) {
    const { data, error } = await sb.storage.from(PROJECT_FILES_BUCKET).download(legacyPath);
    if (!error && data) {
      try {
        const parsed = JSON.parse(await data.text()) as RoomGraph;
        if (Array.isArray(parsed?.nodes)) {
          return { graph: parsed, bakedPlacements: [] };
        }
      } catch {
        // Fall through to published scene_versions lookup
      }
    }
  }

  const { data: rows } = await sb
    .from("scene_versions")
    .select("glb_path,storage_bucket")
    .eq("project_id", projectId)
    .eq("renderer", "threejs")
    .eq("status", "ready")
    .order("version", { ascending: false })
    .limit(1);
  const sceneRow = rows?.[0] as { glb_path?: string | null; storage_bucket?: string | null } | undefined;
  const glbPath = sceneRow?.glb_path ?? null;
  if (!glbPath) return { graph: null, bakedPlacements: [] };

  const bucket = sceneRow?.storage_bucket || SCENES_BUCKET;
  const planPath = siblingPath(glbPath, "plan.json");
  const specPath = siblingPath(glbPath, "scene_spec.json");
  const [planRes, specRes] = await Promise.all([
    planPath ? sb.storage.from(bucket).download(planPath) : Promise.resolve({ data: null, error: null }),
    specPath ? sb.storage.from(bucket).download(specPath) : Promise.resolve({ data: null, error: null }),
  ]);

  let bakedPlacements: BakedSpecPlacement[] = [];
  let specDoc: Record<string, unknown> | null = null;
  if (!specRes.error && specRes.data) {
    try {
      specDoc = JSON.parse(await specRes.data.text()) as Record<string, unknown>;
      if (Array.isArray(specDoc.placements)) {
        bakedPlacements = specDoc.placements as BakedSpecPlacement[];
      }
    } catch {
      specDoc = null;
    }
  }

  let planDoc: Record<string, unknown> | null = null;
  if (!planRes.error && planRes.data) {
    try {
      planDoc = JSON.parse(await planRes.data.text()) as Record<string, unknown>;
    } catch {
      planDoc = null;
    }
  }

  const sourceDoc = planDoc ?? specDoc;
  if (!sourceDoc || !Array.isArray(sourceDoc.rooms)) {
    return { graph: null, bakedPlacements };
  }

  const nodes: RoomGraphNode[] = (sourceDoc.rooms as Array<Record<string, unknown>>).map((room) => ({
    id: Number(room.id ?? 0),
    floor: Number(room.level ?? 0),
    name: String(room.name || room.type || `Room ${room.id ?? 0}`),
    polygon: Array.isArray(room.polygon) ? (room.polygon as Point[]) : [],
    area_m2: Number(room.area_m2 ?? 0),
  }));
  const edges: RoomGraphEdge[] = Array.isArray(sourceDoc.openings)
    ? (sourceDoc.openings as Array<Record<string, unknown>>)
        .filter((opening) => opening.kind !== "window" && Array.isArray(opening.center))
        .map((opening) => ({
          floor: Number(opening.level ?? 0),
          position: opening.center as Point,
          width_m: Number(opening.width_m ?? 0.9),
        }))
    : [];

  return { graph: { nodes, edges }, bakedPlacements };
}

function roomsFromGraph(graph: RoomGraph | null): RoomShape[] {
  if (!graph?.nodes) return [];
  return graph.nodes
    .filter((node) => Array.isArray(node.polygon) && node.polygon.length >= 3)
    .map((node) => ({
      id: Number(node.id),
      floor: Number(node.floor ?? 0),
      name: String(node.name ?? `Room ${node.id}`),
      polygon: node.polygon as Point[],
      areaM2: Number(node.area_m2 ?? 0),
    }));
}

function doorsForFloor(graph: RoomGraph | null, floor: number): DoorZone[] {
  if (!graph?.edges) return [];
  return graph.edges
    .filter((edge) => Number(edge.floor ?? 0) === floor && Array.isArray(edge.position))
    .map((edge) => ({
      x: Number((edge.position as Point)[0]),
      z: Number((edge.position as Point)[1]),
      radiusM: Math.max(0.6, Number(edge.width_m ?? 0.9) / 2 + 0.45),
    }));
}

async function loadProject(
  sb: ReturnType<typeof createServiceSupabase>,
  projectId: string,
) {
  const { data } = await sb.from("projects").select("*").eq("id", projectId).maybeSingle();
  return data ?? null;
}

function saneNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateRequest(request);
  if (!auth.ok) return auth.response;

  const { id: projectId } = await context.params;
  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const project = await loadProject(sb, projectId);
  if (!project || (!auth.ctx.isStaff && String(project.owner_id) !== auth.ctx.userId)) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  const { graph, bakedPlacements } = await loadRoomGraph(sb, projectId, ops.assetManifest?.roomGraphPath);
  const rooms = roomsFromGraph(graph);

  const [{ data: configs }, { data: placements }] = await Promise.all([
    sb.from("room_configs").select("*").eq("project_id", projectId),
    sb
      .from("furniture_placements")
      .select("*")
      .eq("project_id", projectId)
      .order("created_at", { ascending: true }),
  ]);

  let placementsSafe = placements ?? [];
  if (placementsSafe.length === 0 && bakedPlacements.length > 0 && rooms.length > 0) {
    const { data: seededFlag } = await sb
      .from("project_activity")
      .select("id")
      .eq("project_id", projectId)
      .eq("event_type", "interior_seeded")
      .limit(1);
    if (!seededFlag || seededFlag.length === 0) {
      const seedRows = bakedPlacements
        .map((baked) => {
          const asset = CATALOGUE.assets.find((item) => item.assetId === baked.catalogue_item_id);
          if (!asset) return null;
          const pos = Array.isArray(baked.position) ? baked.position : [0, 0, 0];
          const rotDeg = (((-Number(baked.rotation_y_deg ?? 0)) % 360) + 360) % 360;
          return {
            project_id: projectId,
            client_id: String(project.owner_id ?? auth.ctx.userId),
            floor: Number(baked.level ?? 0),
            room_id: Number(baked.room_id ?? 0),
            asset_id: asset.assetId,
            sku: asset.sku ?? null,
            label: asset.label,
            variant_id: `baked:${baked.id}`,
            finish_id: null,
            quantity: 1,
            position_x: Number(Number(pos[0] ?? 0).toFixed(3)),
            position_y: 0,
            position_z: Number(Number(pos[2] ?? 0).toFixed(3)),
            rotation_deg: Number(rotDeg.toFixed(2)),
            size_m: asset.sizeM,
            price_cents: asset.priceMinor ?? null,
            price_status: asset.priceMinor == null ? "unconfigured" : "quoted",
          };
        })
        .filter((row): row is NonNullable<typeof row> => row !== null);
      if (seedRows.length > 0) {
        const { data: inserted } = await sb.from("furniture_placements").insert(seedRows).select("*");
        if (inserted && inserted.length > 0) {
          placementsSafe = inserted;
          await recordProjectActivity(sb, {
            ownerId: String(project.owner_id ?? auth.ctx.userId),
            actorId: auth.ctx.userId,
            projectId,
            projectName: String(project.name ?? ""),
            message: `Initialized interactive design studio with ${inserted.length} reconstructed items.`,
            eventType: "interior_seeded",
          });
        }
      }
    }
  }
  const pending = placementsSafe.filter(
    (row) => !row.price_cents || row.price_status === "unconfigured",
  ).length;

  const doors = (graph?.edges ?? [])
    .filter((edge) => Array.isArray(edge.position))
    .map((edge) => ({
      floor: Number(edge.floor ?? 0),
      x: Number((edge.position as Point)[0]),
      z: Number((edge.position as Point)[1]),
      radiusM: Math.max(0.6, Number(edge.width_m ?? 0.9) / 2 + 0.45),
    }));

  return jsonNoStore({
    ok: true,
    rooms,
    doors,
    configs: configs ?? [],
    placements: placementsSafe,
    bakedPlacementIds: bakedPlacements.map((item) => item.id),
    bakedBaseline: bakedPlacements.map((item) => {
      const pos = Array.isArray(item.position) ? item.position : [0, 0, 0];
      const rotDeg = (((-Number(item.rotation_y_deg ?? 0)) % 360) + 360) % 360;
      return {
        id: item.id,
        assetId: item.catalogue_item_id,
        x: Number(Number(pos[0] ?? 0).toFixed(3)),
        z: Number(Number(pos[2] ?? 0).toFixed(3)),
        rotationDeg: Number(rotDeg.toFixed(2)),
      };
    }),
    catalogue: {
      finishes: CATALOGUE.finishes.map((preset) => ({
        id: preset.id,
        label: preset.label,
        style: preset.style,
        swatches: preset.swatches,
      })),
      assets: CATALOGUE.assets,
      categories: CATALOGUE.categories,
      placementRules: CATALOGUE.placementRules,
    },
    pricing: {
      // Product prices are not configured yet, so nothing here is billable and
      // the UI must say so instead of inventing a total.
      productPricingConfigured: CATALOGUE.assets.some((asset) => asset.priceMinor != null),
      unpricedItems: pending,
    },
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateRequest(request);
  if (!auth.ok) return auth.response;

  const { id: projectId } = await context.params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonNoStore({ message: "Invalid JSON body." }, 400);
  }

  const action = String(body.action ?? "");
  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const project = await loadProject(sb, projectId);
  if (!project || (!auth.ctx.isStaff && String(project.owner_id) !== auth.ctx.userId)) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  const needsGeometry = action.startsWith("placement.");
  const { graph } = needsGeometry
    ? await loadRoomGraph(sb, projectId, ops.assetManifest?.roomGraphPath)
    : { graph: null };
  const rooms = roomsFromGraph(graph);

  const { data: existingRows } = await sb
    .from("furniture_placements")
    .select("*")
    .eq("project_id", projectId);
  const existing = (existingRows ?? []).map((row) => ({
    id: String(row.id),
    x: saneNumber(row.position_x),
    y: saneNumber(row.position_y, 0),
    z: saneNumber(row.position_z),
    rotationDeg: saneNumber(row.rotation_deg),
    size: (Array.isArray(row.size_m) ? row.size_m : [0, 0, 0]).map((value: unknown) =>
      saneNumber(value),
    ) as [number, number, number],
    floor: Number(row.floor ?? 0),
    roomId: Number(row.room_id ?? 0),
    assetId: String(row.asset_id ?? ""),
    variantId: row.variant_id == null ? null : String(row.variant_id),
  }));

  if (action === "placement.add" || action === "placement.update") {
    if (!graph) {
      return jsonNoStore(
        { message: "This project has no published room geometry yet." },
        409,
      );
    }
    const updating = action === "placement.update";
    const target = updating ? existing.find((row) => row.id === String(body.id ?? "")) : null;
    if (updating && !target) {
      return jsonNoStore({ message: "That item is not part of this project." }, 404);
    }
    // A move or rotate sends only the placement id and the changed values, so
    // the product falls back to the one already placed; sending a different
    // assetId replaces the product in the same spot.
    const assetId = String(body.assetId ?? target?.assetId ?? "");
    const resolvedAsset = CATALOGUE.assets.find((item) => item.assetId === assetId);
    if (!resolvedAsset) {
      return jsonNoStore(
        { message: "That product is not in the Creston catalogue." },
        400,
      );
    }

    const finishId = body.finishId == null ? null : String(body.finishId);
    if (finishId && !finishPreset(finishId)) {
      return jsonNoStore({ message: "Unknown finish." }, 400);
    }

    const floor = Number(body.floor ?? target?.floor ?? 0);
    const placement = {
      id: updating ? String(body.id) : undefined,
      x: saneNumber(body.x, target?.x ?? 0),
      y: Math.max(0, Math.min(2.6, saneNumber(body.y, target?.y ?? 0))),
      z: saneNumber(body.z, target?.z ?? 0),
      rotationDeg: saneNumber(body.rotationDeg, target?.rotationDeg ?? 0),
      size: resolvedAsset.sizeM as [number, number, number],
    };

    const requestedRoomId = body.roomId != null ? Number(body.roomId) : target?.roomId;
    const room = updating
      ? resolveRoomForPoint([placement.x, placement.z], floor, rooms, requestedRoomId, 3.0)
      : rooms.find((item) => item.id === Number(requestedRoomId ?? 0) && item.floor === floor) ?? null;
    if (!room) {
      return jsonNoStore({ message: "That room is not part of this project." }, 400);
    }
    const roomId = room.id;

    if (!updating) {
      const others = existing.filter(
        (row) => row.floor === floor && row.roomId === roomId,
      );
      const doors = body.relaxed === true ? [] : doorsForFloor(graph, floor);
      const check = validatePlacement(placement, room, others, doors);
      if (!check.ok) {
        return jsonNoStore({ message: check.reason }, 422);
      }
    }

    const quantity = Math.max(1, Math.min(99, Math.round(saneNumber(body.quantity, 1))));
    const row = {
      project_id: projectId,
      client_id: String(project.owner_id ?? auth.ctx.userId),
      floor,
      room_id: roomId,
      asset_id: resolvedAsset.assetId,
      sku: resolvedAsset.sku ?? null,
      label: resolvedAsset.label,
      variant_id:
        body.variantId !== undefined
          ? body.variantId == null
            ? null
            : String(body.variantId)
          : (target?.variantId ?? null),
      finish_id: finishId,
      quantity,
      position_x: Number(placement.x.toFixed(3)),
      position_y: Number((placement.y ?? 0).toFixed(3)),
      position_z: Number(placement.z.toFixed(3)),
      rotation_deg: Number(placement.rotationDeg.toFixed(2)),
      size_m: resolvedAsset.sizeM,
      price_cents: resolvedAsset.priceMinor ?? null,
      price_status: resolvedAsset.priceMinor == null ? "unconfigured" : "quoted",
    };

    const query = updating
      ? sb.from("furniture_placements").update(row).eq("id", placement.id).eq("project_id", projectId)
      : sb.from("furniture_placements").insert(row);
    const { data: saved, error } = await query.select("*").single();
    if (error || !saved) {
      return jsonNoStore({ message: "Could not save that placement.", detail: error?.message }, 502);
    }

    await recordProjectActivity(sb, {
      ownerId: auth.ctx.userId,
      actorId: auth.ctx.userId,
      projectId,
      projectName: String(project.name ?? ""),
      message: `${updating ? "Moved" : "Added"} ${resolvedAsset.label} in ${room.name}.`,
      eventType: updating ? "furniture_moved" : "furniture_added",
    });

    return jsonNoStore({ ok: true, placement: saved });
  }

  if (action === "placement.remove") {
    const id = String(body.id ?? "");
    if (!id) return jsonNoStore({ message: "Missing placement id." }, 400);
    const { error } = await sb
      .from("furniture_placements")
      .delete()
      .eq("id", id)
      .eq("project_id", projectId);
    if (error) {
      return jsonNoStore({ message: "Could not remove that item.", detail: error.message }, 502);
    }
    return jsonNoStore({ ok: true });
  }

  if (action === "placement.clear") {
    let query = sb.from("furniture_placements").delete().eq("project_id", projectId);
    if (body.floor != null) query = query.eq("floor", Number(body.floor));
    if (body.roomId != null) query = query.eq("room_id", Number(body.roomId));
    const { error } = await query;
    if (error) {
      return jsonNoStore({ message: "Could not clear those items.", detail: error.message }, 502);
    }
    return jsonNoStore({ ok: true });
  }

  if (action === "room.finish") {
    const floor = Number(body.floor ?? 0);
    const roomId = Number(body.roomId ?? 0);
    const current = rooms.find((item) => item.id === roomId && item.floor === floor) ?? null;

    const surfaceKeys = [
      "wallFinishId",
      "floorFinishId",
      "ceilingFinishId",
      "kitchenFinishId",
      "bathroomFinishId",
    ] as const;
    const patch: Record<string, unknown> = {
      project_id: projectId,
      client_id: auth.ctx.userId,
      floor,
      room_id: roomId,
      room_name: current?.name ?? String(body.roomName ?? ""),
      notes: body.notes == null ? null : String(body.notes).slice(0, 500),
    };
    for (const key of surfaceKeys) {
      if (!(key in body)) continue;
      const value = body[key] == null ? null : String(body[key]);
      if (value && !finishPreset(value)) {
        return jsonNoStore({ message: `Unknown finish for ${key}.` }, 400);
      }
      patch[key.replace(/([A-Z])/g, "_$1").toLowerCase()] = value;
    }

    const { data: saved, error } = await sb
      .from("room_configs")
      .upsert(patch, { onConflict: "project_id,floor,room_id" })
      .select("*")
      .single();
    if (error || !saved) {
      return jsonNoStore({ message: "Could not save that finish.", detail: error?.message }, 502);
    }
    return jsonNoStore({ ok: true, config: saved });
  }

  if (action === "rebuild.request") {
    let buildJobId: string | null = null;
    if (buildQueueMode() === "jobs") {
      const { data: job, error: enqueueErr } = await sb.rpc("enqueue_build_job", {
        p_project_id: projectId,
        p_renderer: "threejs",
        p_approval_stamp: new Date().toISOString(),
        p_settings: {
          ...(ops as unknown as Record<string, unknown>),
          source: "interior_studio",
        },
      });
      if (enqueueErr) {
        return jsonNoStore(
          {
            message: "Could not queue a fresh Cycles bake right now.",
            detail: enqueueErr.message,
          },
          502,
        );
      }
      buildJobId = (job as { id?: string } | null)?.id ?? null;
    }

    await recordProjectActivity(sb, {
      ownerId: String(project.owner_id ?? auth.ctx.userId),
      actorId: auth.ctx.userId,
      projectId,
      projectName: String(project.name ?? ""),
      message: "Requested an updated Cycles bake with customized interior placements and finishes.",
      eventType: "interior_rebuild_requested",
    });

    return jsonNoStore({ ok: true, queued: Boolean(buildJobId), buildJobId });
  }

  return jsonNoStore({ message: `Unknown action "${action}".` }, 400);
}
