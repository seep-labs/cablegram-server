import type { PGlite } from "@electric-sql/pglite";

/**
 * Whether this database records when households and users were last active. Only some editions add those columns;
 * Community has none, so there is nothing to reset there.
 */
export async function tracksLastActive(db: PGlite): Promise<boolean> {
  const r = await db.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM information_schema.columns
      WHERE table_schema = current_schema() AND column_name = 'last_active_at' AND table_name IN ('households', 'users')`,
  );
  return r.rows[0]?.n === 2;
}
