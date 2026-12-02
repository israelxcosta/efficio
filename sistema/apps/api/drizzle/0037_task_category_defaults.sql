-- Standard task categories of an accounting office (owner, 02/12/2026) for the offices that existed before
-- (new ones get them when created). Per workspace, with app.workspace_id set: the tables FORCE row level
-- security, so even the owner role only writes inside a workspace. A name already taken is kept.
DO $$
DECLARE ws uuid;
BEGIN
  FOR ws IN SELECT id FROM workspaces WHERE kind = 'business' LOOP
    PERFORM set_config('app.workspace_id', ws::text, true);
    INSERT INTO task_categories (workspace_id, name, icon, color, is_rework)
    SELECT ws, d.name, d.icon, d.color, d.is_rework FROM (VALUES
      ('Apuração de impostos', 'receipt', '#3F64BE', false),
      ('Obrigações acessórias', 'flag', '#0EA5E9', false),
      ('Folha de pagamento', 'banknote', '#12A150', false),
      ('Admissão', 'briefcase', '#14B8A6', false),
      ('Rescisão', 'scissors', '#F97316', false),
      ('Férias', 'umbrella', '#EAB308', false),
      ('Abertura de empresa', 'building-2', '#152B61', false),
      ('Alteração contratual', 'book-open', '#7C3AED', false),
      ('Baixa de empresa', 'store', '#64748B', false),
      ('Certidões', 'shield', '#0F766E', false),
      ('Parcelamentos', 'coins', '#F59E0B', false),
      ('Fechamento contábil', 'landmark', '#1D4ED8', false),
      ('Conciliação bancária', 'wallet', '#0369A1', false),
      ('Imposto de Renda (IRPF)', 'hand-coins', '#A855F7', false),
      ('Atendimento ao cliente', 'smartphone', '#EC4899', false),
      ('Retrabalho', 'wrench', '#DC2626', true)
    ) AS d(name, icon, color, is_rework)
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.workspace_id', '', true);
END $$;
