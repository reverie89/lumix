import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** CinemaOS stream language/quality values observed in scrape payloads.
 * Kept separate from expiring stream rows so the config page can list
 * options without hardcoding them. */
export const streamOption = sqliteTable(
  "stream_option",
  {
    provider: text("provider").notNull(),
    kind: text("kind", { enum: ["language", "quality"] }).notNull(),
    value: text("value").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.kind, table.value] }),
  ],
);

export type StreamOptionKind = typeof streamOption.$inferSelect["kind"];
