import crypto from "crypto";
import { getRuntimeStatus, loadGroup, persistRepair, saveGroup } from "./aws.js";

export function isValidMapping(givers, receivers, excludedSet) {
  for (let i = 0; i < givers.length; i++) {
    const g = givers[i];
    const r = receivers[i];
    if (g === r) return false;
    if (excludedSet.has(`${g}->${r}`)) return false;
  }
  return true;
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function generateSecretSanta(participants, exclusions = []) {
  if (!Array.isArray(participants) || participants.length < 2) {
    throw new Error("Add at least 2 participants to generate a draw.");
  }
  const ids = participants.map((p) => p.id);
  const excludedSet = new Set(exclusions.map(([a, b]) => `${a}->${b}`));

  for (let attempt = 0; attempt < 5000; attempt++) {
    const shuffled = shuffle(ids);
    if (isValidMapping(ids, shuffled, excludedSet)) {
      const assignments = {};
      for (let i = 0; i < ids.length; i++) {
        assignments[ids[i]] = {
          giverId: ids[i],
          receiverId: shuffled[i],
          token: crypto.randomBytes(6).toString("hex"),
        };
      }
      return assignments;
    }
  }
  throw new Error("No valid draw found with those exclusions. Remove a constraint.");
}

// Blind repair: only touches the giver whose receiver dropped out (or 1 safe swap neighbor).
export function repairDropout(assignments, droppedId, exclusions = []) {
  const excludedSet = new Set(exclusions.map(([a, b]) => `${a}->${b}`));
  const droppedAssignment = assignments[droppedId];
  if (!droppedAssignment) throw new Error("Participant not found in draw.");

  const orphanReceiver = droppedAssignment.receiverId;
  const affectedGiver = Object.values(assignments).find(
    (a) => a.receiverId === droppedId
  )?.giverId;

  if (!affectedGiver) throw new Error("Draw chain corrupted.");

  // Try direct splice first: affectedGiver -> orphanReceiver
  if (
    affectedGiver !== orphanReceiver &&
    !excludedSet.has(`${affectedGiver}->${orphanReceiver}`)
  ) {
    assignments[affectedGiver].receiverId = orphanReceiver;
    assignments[affectedGiver].token = crypto.randomBytes(6).toString("hex");
    delete assignments[droppedId];
    return {
      assignments,
      notifiedGivers: [affectedGiver],
      strategy: "direct-splice",
    };
  }

  // Fallback: swap with one safe existing giver
  for (const candidate of Object.values(assignments)) {
    if (candidate.giverId === droppedId || candidate.giverId === affectedGiver) continue;
    const cGiver = candidate.giverId;
    const cRecv = candidate.receiverId;

    const ok1 = affectedGiver !== cRecv && !excludedSet.has(`${affectedGiver}->${cRecv}`);
    const ok2 = cGiver !== orphanReceiver && !excludedSet.has(`${cGiver}->${orphanReceiver}`);
    if (ok1 && ok2) {
      assignments[affectedGiver].receiverId = cRecv;
      assignments[affectedGiver].token = crypto.randomBytes(6).toString("hex");
      assignments[cGiver].receiverId = orphanReceiver;
      assignments[cGiver].token = crypto.randomBytes(6).toString("hex");
      delete assignments[droppedId];
      return {
        assignments,
        notifiedGivers: [affectedGiver, cGiver],
        strategy: "safe-swap",
      };
    }
  }

  throw new Error("Could not safely repair dropout without violating exclusions.");
}

// Local policy mirror of policies.cedar (for full managed Cedar, connect AWS Verified Permissions).
export function isRevealAuthorized(principalToken, assignment) {
  return Boolean(
    principalToken &&
      assignment &&
      principalToken === assignment.token
  );
}

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

// AWS Lambda HTTP API handler (matches template.yaml Handler: src/core.handler)
export async function handler(event) {
  const method = event?.requestContext?.http?.method || event?.httpMethod || "GET";
  const path = event?.rawPath || event?.path || "/";

  try {
    if (method === "GET" && path === "/status") {
      return jsonResponse(200, await getRuntimeStatus());
    }

    if (method === "POST" && path === "/draw") {
      const payload = typeof event.body === "string" ? JSON.parse(event.body) : event.body || {};
      const groupId = payload.groupId || crypto.randomBytes(4).toString("hex");
      const participants = payload.participants || [];
      const exclusions = payload.exclusions || [];
      const budget = payload.budget || "₹500";
      const assignments = generateSecretSanta(participants, exclusions);
      const actions = await saveGroup(groupId, { participants, exclusions, assignments, budget });
      const status = await getRuntimeStatus();
      return jsonResponse(200, {
        groupId,
        assignments,
        mode: status.mode,
        actions,
      });
    }

    if (method === "GET" && path === "/reveal") {
      const params = event.queryStringParameters || {};
      const group = await loadGroup(params.groupId);
      if (!group) return jsonResponse(404, { error: "Group not found." });
      const assignment = group.assignments[params.giverId];
      if (!assignment) return jsonResponse(404, { error: "Participant not found." });
      if (!isRevealAuthorized(params.token, assignment)) {
        return jsonResponse(403, { error: "Denied by Cedar policy mirror: invalid token." });
      }
      const receiver = group.participants.find((p) => p.id === assignment.receiverId);
      return jsonResponse(200, {
        giverId: assignment.giverId,
        receiverId: assignment.receiverId,
        wish: receiver?.wish || "Surprise me!",
        policyMode: "local-cedar-mirror",
      });
    }

    if (method === "POST" && path === "/dropout") {
      const payload = typeof event.body === "string" ? JSON.parse(event.body) : event.body || {};
      const group = await loadGroup(payload.groupId);
      if (!group) return jsonResponse(404, { error: "Group not found." });
      const result = repairDropout(group.assignments, payload.droppedId, group.exclusions);
      const actions = await persistRepair(
        payload.groupId,
        group,
        payload.droppedId,
        result.notifiedGivers,
        result.strategy
      );
      const status = await getRuntimeStatus();
      return jsonResponse(200, {
        groupId: payload.groupId,
        ...result,
        mode: status.mode,
        actions,
      });
    }

    return jsonResponse(404, { error: `Route not found: ${method} ${path}` });
  } catch (err) {
    return jsonResponse(400, { error: err.message });
  }
}
