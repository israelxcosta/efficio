import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ClientGroup } from '@effinance/shared';
import { appliesToItems, appliesToText } from '@/features/tasks/recurring-rules';
import { clientGroupPayload, groupRowText } from './group-logic';
import { ClientGroupsList } from './components/client-groups-tab';

const group: ClientGroup = { id: 'g1', name: 'Empresas com empregados', clientIds: ['a', 'b', 'c'], clientCount: 3, recurringCount: 2 };

describe('grupos de empresas (tela)', () => {
  it('recorrente mostra grupo e regime com a etiqueta depois do nome (dono, 14/12/2026)', () => {
    const r = { groups: [{ id: 'g1', name: 'Empresas com empregados' }], regimes: ['simples_nacional' as const], clientIds: [], excludedClientIds: [], clientCount: 7 };
    expect(appliesToItems(r)).toEqual([
      { label: 'Empresas com empregados', kind: 'grupo' },
      { label: 'Simples Nacional', kind: 'regime' },
    ]);
    expect(appliesToText(r)).toBe('Empresas com empregados (grupo) e Simples Nacional (regime) · 7 clientes');
  });

  it('só clientes específicos: sem etiquetas', () => {
    const r = { groups: [], regimes: [], clientIds: ['a', 'b'], excludedClientIds: [], clientCount: 2 };
    expect(appliesToItems(r)).toEqual([]);
    expect(appliesToText(r)).toBe('2 clientes específicos');
  });

  it('linha do grupo: empresas e recorrentes', () => {
    expect(groupRowText(group)).toBe('3 empresas · 2 recorrentes');
    expect(groupRowText({ ...group, clientCount: 1, recurringCount: 0 })).toBe('1 empresa');
  });

  it('salvar envia nome sem espaços nas pontas e as empresas', () => {
    expect(clientGroupPayload({ name: '  Folha ', clientIds: ['a', 'a', 'b'] })).toEqual({ name: 'Folha', clientIds: ['a', 'b'] });
  });

  it('lista mostra o nome e a contagem', () => {
    const html = renderToStaticMarkup(<ClientGroupsList groups={[group]} canManage onOpen={() => undefined} onDelete={() => undefined} />);
    expect(html).toContain('Empresas com empregados');
    expect(html).toContain('3 empresas · 2 recorrentes');
  });
});
