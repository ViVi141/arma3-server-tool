import type { FastifyInstance } from "fastify";
import { envelope } from "./shared.js";

export function registerSecurityRoutes(app: FastifyInstance): void {
  /** 部署安全自检：只读配置结论，不含任何秘密。需要管理凭据。 */
  app.get("/security/posture", async () => envelope(true, { findings: app.securityPosture() }, null, ""));

  /** 最近的管理审计记录（新的在前）。 */
  app.get("/audit", async (req, reply) => {
    const query = req.query as { limit?: string };
    if (query.limit !== undefined && !/^\d{1,4}$/.test(query.limit)) {
      return reply.status(400).send(envelope(false, null, "INVALID_LIMIT", ""));
    }
    const limit = query.limit === undefined ? 100 : Number(query.limit);
    return envelope(true, { items: app.audit.tail(limit) }, null, "");
  });
}
