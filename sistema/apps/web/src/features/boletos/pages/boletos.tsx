import { useState } from 'react';
import { PageHeader } from '@/components/ui/misc';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { BoletosTab } from '../components/boletos-tab';
import { FilesTab } from '../components/files-tab';
import { GenerateTab } from '../components/generate-tab';

type Tab = 'gerar' | 'boletos' | 'arquivos';

/** Financeiro › Boletos (Bradesco, CNAB 400): generate the remessa, follow the boletos, keep the files. */
export default function BoletosPage() {
  const [tab, setTab] = useState<Tab>('gerar');
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Boletos" />
      <SegmentedControl
        variant="solid"
        ariaLabel="Seções dos boletos"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'gerar' as const, label: 'Gerar' },
          { value: 'boletos' as const, label: 'Boletos' },
          { value: 'arquivos' as const, label: 'Arquivos' },
        ]}
      />
      {tab === 'gerar' ? <GenerateTab /> : null}
      {tab === 'boletos' ? <BoletosTab /> : null}
      {tab === 'arquivos' ? <FilesTab /> : null}
    </div>
  );
}
