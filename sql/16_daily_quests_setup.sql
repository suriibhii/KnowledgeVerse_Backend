-- ============================================================================
-- 16_DAILY_QUESTS_SETUP.SQL
-- KNOWLEDGEVERSE DAILY QUESTS PERSISTENCE TABLE & INDEXES
-- Safe to run multiple times (idempotent).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.daily_quest_progress (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE,
    quest_id text NOT NULL,
    reset_date_key text NOT NULL,
    progress integer NOT NULL DEFAULT 0 CHECK (progress >= 0),
    is_claimed boolean NOT NULL DEFAULT false,
    claimed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT daily_quest_user_quest_date_unique UNIQUE (user_id, quest_id, reset_date_key)
);

CREATE INDEX IF NOT EXISTS idx_daily_quest_progress_user_date
    ON public.daily_quest_progress (user_id, reset_date_key);

ALTER TABLE public.daily_quest_progress ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    CREATE POLICY "daily_quest_progress_service_all"
        ON public.daily_quest_progress
        FOR ALL
        USING (true)
        WITH CHECK (true);
EXCEPTION WHEN duplicate_object THEN null;
END $$;
