-- 0049 (owner, 19/12/2026): "Anexo obrigatório para concluir" of a recurring task. While on, an occurrence goes to
-- `done` only with at least one attachment (modules/tasks/service.ts); only the owner changes it. Off for every
-- existing recurring task. Re-runnable; PGlite too.
ALTER TABLE "recurring_tasks" ADD COLUMN IF NOT EXISTS "require_attachment" boolean DEFAULT false NOT NULL;
