// The owner changes or removes the photo of a member (owner, 02/12/2026): the avatar of the members list
// opens a menu; the new image goes through the same crop as the person's own photo (256×256 WebP).

import { useState } from 'react';
import { Camera, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { Member } from '@effinance/shared';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { MemberAvatar } from '@/components/ui/member-avatar';
import { PhotoCropDialog } from '@/features/profile/photo-crop-dialog';
import { useMemberPhoto } from '@/features/workspaces/api';
import { checkImageFile, pickImage, readAsDataUrl } from '@/lib/image';
import { toastError } from '@/lib/notify';

const MAX_PICK_BYTES = 5 * 1024 * 1024;

export function MemberPhotoMenu({ member }: { member: Member }) {
  const photo = useMemberPhoto();
  const [source, setSource] = useState<string | null>(null);

  async function choose() {
    const file = await pickImage();
    if (!file) return;
    const check = checkImageFile(file, MAX_PICK_BYTES, 'A imagem passa de 5 MB.');
    if (!check.ok) {
      toast.error(check.error);
      return;
    }
    setSource(await readAsDataUrl(file));
  }

  async function save(dataUrl: string | null) {
    try {
      await photo.mutateAsync({ userId: member.userId, photo: dataUrl });
      setSource(null);
      toast.success(dataUrl ? 'Foto atualizada.' : 'Foto removida.');
    } catch (error) {
      toastError(error);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="rounded-full focus-visible:ring-[3px] focus-visible:ring-brand-500/25 focus-visible:outline-none" aria-label={`Foto de ${member.name}`}>
            <MemberAvatar size="lg" name={member.name} userId={member.userId} photoVersion={member.photoUpdatedAt} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem icon={<Camera />} onSelect={() => void choose()}>
            {member.photoUpdatedAt ? 'Trocar foto' : 'Enviar foto'}
          </DropdownMenuItem>
          {member.photoUpdatedAt ? (
            <DropdownMenuItem icon={<Trash2 />} tone="danger" onSelect={() => void save(null)}>
              Remover foto
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <PhotoCropDialog source={source} saving={photo.isPending} onCancel={() => setSource(null)} onSave={(p) => void save(p)} />
    </>
  );
}
