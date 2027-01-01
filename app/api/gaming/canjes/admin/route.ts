import { NextResponse } from "next/server";

import { getSupabaseCredentials, requirePlatformAuthorityHttp } from "@/lib/gaming/predictions/httpAuth";
import { createVenue } from "@/lib/gaming/predictions/adminCatalog";
import { readMemberEmails } from "@/lib/gaming/predictions/winnerContacts";
import { NO_STORE, buildCanjeDeps, canjeFailure, readBody, unconfigured } from "@/lib/gaming/canjes/http";
import { addVenueToMatch, adminOverview, grantAccess, removeAccess, removeVenueFromMatch, setDefaults, setMatchPrizes } from "@/lib/gaming/canjes/service";
import { CanjeError } from "@/lib/gaming/canjes/types";

export const dynamic = "force-dynamic";

/** The «Canjes» tab of the Admin Portal: businesses, who may work for them, their usual prizes and their matches. OPERATIONAL only. */
export async function GET(request: Request) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return unconfigured();
  const admin = await requirePlatformAuthorityHttp(request, credentials, "OPERATIONAL");
  if ("errorResponse" in admin) return admin.errorResponse;
  try {
    const overview = await adminOverview(buildCanjeDeps(credentials), (ids) => readMemberEmails(credentials, ids));
    return NextResponse.json(overview, { headers: NO_STORE });
  } catch (err) {
    return canjeFailure("CANJE_ADMIN_READ", err);
  }
}

export async function POST(request: Request) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return unconfigured();
  const admin = await requirePlatformAuthorityHttp(request, credentials, "OPERATIONAL");
  if ("errorResponse" in admin) return admin.errorResponse;
  try {
    const body = await readBody(request);
    const deps = buildCanjeDeps(credentials);
    const actor = admin.gamingMemberId;
    switch (body.action) {
      case "create_venue": {
        const { name, latitude, longitude, radiusMeters } = body;
        if (typeof name !== "string" || !name.trim() || name.length > 80 || typeof latitude !== "number" || typeof longitude !== "number" ||
            typeof radiusMeters !== "number" || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || radiusMeters <= 0) {
          throw new CanjeError(400, "Escribí el nombre, la ubicación y el radio del comercio.");
        }
        await createVenue(deps.predictions, { name, latitude, longitude, radiusMeters });
        break;
      }
      case "grant":
        await grantAccess(deps, actor, body.venueId, body.email);
        break;
      case "revoke":
        await removeAccess(deps, actor, body.venueId, body.staffId);
        break;
      case "defaults":
        await setDefaults(deps, body.venueId, body.labels);
        break;
      case "add_match":
        await addVenueToMatch(deps, actor, body.venueId, body.matchId);
        break;
      case "remove_match":
        await removeVenueFromMatch(deps, body.venueActivationId);
        break;
      case "set_prizes":
        await setMatchPrizes(deps, actor, { venueActivationId: body.venueActivationId, labels: body.labels });
        break;
      default:
        throw new CanjeError(400, "Acción desconocida.");
    }
    return NextResponse.json({ saved: true }, { headers: NO_STORE });
  } catch (err) {
    return canjeFailure("CANJE_ADMIN_WRITE", err);
  }
}
