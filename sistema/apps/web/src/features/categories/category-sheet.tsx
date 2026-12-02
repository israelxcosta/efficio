import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { categoryInputSchema, categoryUpdateSchema, type Category, type CategoryType, type IconName } from '@effinance/shared';
import { Sheet } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { IconPicker } from '@/components/ui/icon-picker';
import { ColorPicker } from '@/components/ui/color-picker';
import { CategoryIcon } from '@/components/ui/category-icon';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Switch } from '@/components/ui/switch';
import { Select } from '@/components/ui/select';
import { ConfirmDialog } from '@/components/ui/dialog';
import { useCategories, useCreateCategory, useDeleteCategory, useUpdateCategory } from './api';
import { toastError } from '@/lib/notify';
import { WriteGate } from '@/features/auth/permissions';

export interface CategorySheetState {
  open: boolean;
  category?: Category | null;
  parent?: Category | null;
  type: CategoryType;
}

interface FormValues {
  name: string;
  type: CategoryType;
  icon: IconName;
  color: string;
  archived: boolean;
  /** Subcategories: the main category they belong to (owner, 02/12/2026: move to another one). */
  parentId: string;
}

export function CategorySheet({
  state,
  onOpenChange,
  onCreated,
}: {
  state: CategorySheetState;
  onOpenChange: (o: boolean) => void;
  /** Called with the new category after a successful create (e.g. to select it in a picker). */
  onCreated?: (category: Category) => void;
}) {
  const create = useCreateCategory();
  const update = useUpdateCategory();
  const remove = useDeleteCategory();
  const qc = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { category, parent } = state;
  const isSub = Boolean(category?.parentId);
  const mains = useCategories({ type: category?.type, includeArchived: false });
  const form = useForm<FormValues>();
  const { register, control, handleSubmit, reset, watch, setError, formState } = form;

  useEffect(() => {
    if (!state.open) return;
    reset({
      name: category?.name ?? '',
      type: category?.type ?? parent?.type ?? state.type,
      icon: category?.icon ?? parent?.icon ?? 'tag',
      color: category?.color ?? parent?.color ?? (state.type === 'income' ? '#12A150' : '#152B61'),
      archived: category?.archived ?? false,
      parentId: category?.parentId ?? '',
    });
  }, [state.open, category, parent, state.type, reset]);

  const icon = watch('icon');
  const color = watch('color');
  const name = watch('name');

  const onSubmit = handleSubmit(async (v) => {
    try {
      if (category) {
        const moved = isSub && v.parentId && v.parentId !== category.parentId;
        const parsed = categoryUpdateSchema.safeParse({ name: v.name, icon: v.icon, color: v.color, archived: v.archived, ...(moved ? { parentId: v.parentId } : {}) });
        if (!parsed.success) {
          for (const i of parsed.error.issues) setError(String(i.path[0]) as keyof FormValues, { message: i.message });
          return;
        }
        await update.mutateAsync({ id: category.id, input: parsed.data });
        // The entries of a moved subcategory changed main category: every financial view refreshes.
        if (moved) await qc.invalidateQueries();
        toast.success(moved ? 'Subcategoria movida' : 'Categoria atualizada');
      } else {
        const parsed = categoryInputSchema.safeParse({ name: v.name, type: v.type, icon: v.icon, color: v.color, parentId: parent?.id ?? null });
        if (!parsed.success) {
          for (const i of parsed.error.issues) setError(String(i.path[0]) as keyof FormValues, { message: i.message });
          return;
        }
        const created = await create.mutateAsync(parsed.data);
        toast.success(parent ? 'Subcategoria criada' : 'Categoria criada');
        onCreated?.(created);
      }
      onOpenChange(false);
    } catch (error) {
      toastError(error);
    }
  });

  const title = category ? (category.parentId ? 'Editar subcategoria' : 'Editar categoria') : parent ? 'Nova subcategoria' : 'Nova categoria';

  return (
    <Sheet
      open={state.open}
      onOpenChange={onOpenChange}
      title={title}
      description={parent ? `Dentro de ${parent.name}` : 'Organize receitas e despesas com ícones e cores'}
      footer={
        <>
          {isSub ? (
            <WriteGate>
              <Button variant="ghost" className="mr-auto text-danger" onClick={() => setConfirmDelete(true)}>
                <Trash2 /> Excluir
              </Button>
            </WriteGate>
          ) : null}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <WriteGate>
            <Button onClick={onSubmit} loading={create.isPending || update.isPending} className="min-w-[110px]">Salvar</Button>
          </WriteGate>
        </>
      }
    >
      <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); void onSubmit(); }} noValidate>
        <div className="flex items-center gap-3 rounded-lg bg-surface-muted p-4">
          <CategoryIcon tinted icon={icon} color={color} size="lg" />
          <div>
            <p className="text-body-sm font-semibold">{name || 'Nome da categoria'}</p>
            <p className="text-mini text-muted">Pré-visualização</p>
          </div>
        </div>
        {!category && !parent ? (
          <Controller
            control={control}
            name="type"
            render={({ field }) => (
              <SegmentedControl
                fullWidth
                ariaLabel="Tipo"
                value={field.value}
                onChange={field.onChange}
                options={[
                  { value: 'expense', label: 'Despesa', activeClassName: 'bg-danger text-white shadow-sm' },
                  { value: 'income', label: 'Receita', activeClassName: 'bg-success text-white shadow-sm' },
                ]}
              />
            )}
          />
        ) : null}
        <Field label="Nome" error={formState.errors.name?.message}>
          <Input placeholder="Ex: Material de escritório" maxLength={60} {...register('name')} />
        </Field>
        {isSub ? (
          <Field label="Categoria principal">
            <Select {...register('parentId')}>
              {(mains.data ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Cor">
          <Controller control={control} name="color" render={({ field }) => <ColorPicker value={field.value ?? '#152B61'} onChange={field.onChange} />} />
        </Field>
        <Field label="Ícone">
          <Controller control={control} name="icon" render={({ field }) => <IconPicker value={field.value} onChange={field.onChange} color={color} />} />
        </Field>
        {category ? (
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-border p-4">
            <span>
              <span className="block text-body-sm font-semibold">Arquivada</span>
              <span className="block text-mini text-muted">Some dos formulários, mas mantém o histórico.</span>
            </span>
            <Controller control={control} name="archived" render={({ field }) => <Switch checked={Boolean(field.value)} onCheckedChange={field.onChange} />} />
          </label>
        ) : null}
        <button type="submit" hidden />
      </form>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Excluir "${category?.name ?? ''}"?`}
        description="Os lançamentos desta subcategoria continuam na categoria principal."
        confirmLabel="Excluir"
        loading={remove.isPending}
        onConfirm={async () => {
          if (!category) return;
          try {
            await remove.mutateAsync(category.id);
            await qc.invalidateQueries();
            setConfirmDelete(false);
            onOpenChange(false);
            toast.success('Subcategoria excluída');
          } catch (error) {
            toastError(error);
          }
        }}
      />
    </Sheet>
  );
}
