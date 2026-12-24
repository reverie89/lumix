import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Last successful availability observation per provider title. Freshness for
 * re-probing uses availabilityRefresh; visibility/cleanup uses retention. */
export const streamAvailability = sqliteTable(
  "stream_availability",
  {
    provider: text("provider").notNull(),
    externalId: text("external_id").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.externalId] }),
  ],
);

/** Exact label snapshot from the title's latest successful observation
 * (empty snapshot records a valid streamless scrape). */
export const streamAvailabilityLabel = sqliteTable(
  "stream_availability_label",
  {
    provider: text("provider").notNull(),
    externalId: text("external_id").notNull(),
    label: text("label").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    primaryKey({
      columns: [table.provider, table.externalId, table.label],
    }),
  ],
);

export type StreamAvailabilityRow = typeof streamAvailability.$inferSelect;
export type StreamAvailabilityInsert = typeof streamAvailability.$inferInsert;
export type StreamAvailabilityLabelRow =
  typeof streamAvailabilityLabel.$inferSelect;
export type StreamAvailabilityLabelInsert =
  typeof streamAvailabilityLabel.$inferInsert;
