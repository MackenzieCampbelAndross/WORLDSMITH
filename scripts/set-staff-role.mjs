#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

const VALID_ROLES = new Set(["client", "staff", "founder", "admin"]);

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^"|"$/g, "");
    }
  }
}

async function main() {
  loadEnvLocal();
  const [, , emailArg, roleArg = "founder"] = process.argv;
  if (!emailArg || !VALID_ROLES.has(roleArg)) {
    console.error("Usage: node scripts/set-staff-role.mjs <email> [client|staff|founder|admin]");
    process.exit(1);
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.");
    process.exit(1);
  }

  const sb = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: listData, error: listErr } = await sb.auth.admin.listUsers({ perPage: 200 });
  if (listErr) {
    console.error("Failed to list users:", listErr.message);
    process.exit(1);
  }

  const target = listData.users.find(
    (u) => (u.email || "").toLowerCase() === emailArg.trim().toLowerCase(),
  );
  if (!target) {
    console.error(`No user found with email ${emailArg}`);
    process.exit(1);
  }

  const { error: updErr } = await sb.auth.admin.updateUserById(target.id, {
    app_metadata: { ...(target.app_metadata || {}), role: roleArg },
  });
  if (updErr) {
    console.error("Failed to update auth app_metadata:", updErr.message);
    process.exit(1);
  }

  // Also sync profiles.role when column is available
  const { error: profErr } = await sb
    .from("profiles")
    .update({ role: roleArg })
    .eq("id", target.id);
  if (profErr && !profErr.message.includes("column")) {
    console.warn("Warning syncing profiles.role:", profErr.message);
  }

  console.log(`Updated ${target.email} (${target.id}) to role '${roleArg}'.`);
}

void main();
