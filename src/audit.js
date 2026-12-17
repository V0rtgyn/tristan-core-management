import { run, now } from "./db.js";

export function audit(ctx, action, entity, entityId, detail) {
  try {
    run(
      "INSERT INTO audit_log (user_id, username, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?, ?)",
      [
        ctx?.user?.id ?? null,
        ctx?.user?.username ?? "system",
        action,
        entity,
        entityId === null || entityId === undefined ? null : String(entityId),
        detail === undefined ? null : JSON.stringify(detail),
      ],
    );
  } catch (e) {
    console.error("audit failed", e);
  }
}

export function event(level, category, message, entity, entityId) {
  try {
    run(
      "INSERT INTO events (level, category, message, entity, entity_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [level, category, message, entity ?? null, entityId == null ? null : String(entityId), now()],
    );
  } catch (e) {
    console.error("event failed", e);
  }
}
