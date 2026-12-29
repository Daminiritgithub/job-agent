type Actor = "damini" | "worker" | "github_actions";

export function audit(db: D1Database, actor: Actor, action: string, detail: object = {}) {
  return db
    .prepare("INSERT INTO audit_logs (actor, action, detail_json) VALUES (?, ?, ?)")
    .bind(actor, action, JSON.stringify(detail));
}
