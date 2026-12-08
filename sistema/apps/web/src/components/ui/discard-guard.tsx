import { useState, type ReactNode } from 'react';
import { ConfirmDialog } from './dialog';

/**
 * Closing a form with typed data (click outside, Esc, X or "Cancelar") asks first (owner, 08/12/2026:
 * the client form used to close and lose everything). `requestClose` closes at once when nothing changed.
 */
export function useDiscardGuard(dirty: boolean, close: () => void): { requestClose: () => void; dialog: ReactNode } {
  const [asking, setAsking] = useState(false);
  const requestClose = () => (dirty ? setAsking(true) : close());
  const dialog = (
    <ConfirmDialog
      open={asking}
      onOpenChange={setAsking}
      title="Descartar o que foi preenchido?"
      description="Os dados deste formulário serão perdidos."
      cancelLabel="Continuar editando"
      confirmLabel="Descartar"
      onConfirm={() => {
        setAsking(false);
        close();
      }}
    />
  );
  return { requestClose, dialog };
}
