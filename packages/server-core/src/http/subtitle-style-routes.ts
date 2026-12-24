import type { FastifyInstance } from "fastify";
import type { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import { requireAuth } from "./authorize.ts";

/**
 * How subtitles look for one profile, on every TV. The phone and the TV itself may change it; the "profiles" live
 * hint tells the household's TVs to read it again. Clients treat an unknown value as that field's default.
 */
export const subtitleStyleSchema = z.object({
  size: z.enum(["small", "medium", "large", "x_large"]),
  color: z.enum(["white", "yellow", "cyan", "green"]),
  background: z.enum(["none", "translucent", "solid"]),
  edge: z.enum(["none", "outline", "shadow"]),
  bold: z.boolean(),
}).strict();

export type SubtitleStyle = z.infer<typeof subtitleStyleSchema>;

export function registerSubtitleStyleRoutes(app: FastifyInstance, db: PGlite) {
  app.patch("/api/profiles/:profileId/subtitle-style", async req => {
    // Both the phone and the household's TVs may change it.
    const auth = await requireAuth(req);
    const { profileId } = z.object({ profileId: z.string().uuid() }).parse(req.params);
    // null goes back to the defaults.
    const body = z.object({ subtitle_style: subtitleStyleSchema.nullable() }).strict().parse(req.body);
    const result = await db.query(
      `UPDATE profiles SET subtitle_style = $1 WHERE id = $2 AND household_id = $3 RETURNING id`,
      [body.subtitle_style ? JSON.stringify(body.subtitle_style) : null, profileId, auth.household_id],
    );
    if (!result.rows.length) throw Object.assign(new Error("profile_not_found"), { statusCode: 404 });
    return body;
  });
}
