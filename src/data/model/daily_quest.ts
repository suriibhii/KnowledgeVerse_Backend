import { boolean, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { user } from "./user.js";

/**
 * Per-user daily mission progress & claim state, partitioned cleanly by calendar date key (YYYY-MM-DD).
 */
export const daily_quest_progress = pgTable(
  "daily_quest_progress",
  {
    id: uuid().defaultRandom().primaryKey(),
    user_id: uuid()
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    quest_id: text().notNull(),
    reset_date_key: text().notNull(),
    progress: integer().default(0).notNull(),
    is_claimed: boolean().default(false).notNull(),
    claimed_at: timestamp({ withTimezone: true, mode: "string" }),
    updated_at: timestamp({ withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("daily_quest_user_quest_date_unique").on(
      table.user_id,
      table.quest_id,
      table.reset_date_key
    ),
  ]
);
