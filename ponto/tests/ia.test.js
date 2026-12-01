import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromClaude, SCHEMA, buildPrompt } from '../js/ia.js';

test('fromClaude converte a transcrição da IA (manuscrito/relógio mecânico)', () => {
  const r = fromClaude({
    funcionario: { nome: 'Maria Teste', cpf: '', pis: '', matricula: '' },
    competencia: { mes: 11, ano: 2026 },
    registros: [
      { dia: 16, mes: 0, ano: 0, marcacoes: ['09:58', '16:34'], ocorrencia: '', confianca: 'alta', observacao: '' },
      { dia: 20, mes: 0, ano: 0, marcacoes: [], ocorrencia: 'FOLGA', confianca: 'alta', observacao: '' },
      { dia: 25, mes: 0, ano: 0, marcacoes: ['9:58', '17:25'], ocorrencia: '', confianca: 'baixa', observacao: 'entrada rasurada' },
      { dia: 31, mes: 11, ano: 2026, marcacoes: ['08:00'], ocorrencia: '', confianca: 'alta', observacao: '' },
      { dia: 3, mes: 0, ano: 0, marcacoes: ['08:00', '25:61'], ocorrencia: '', confianca: 'alta', observacao: '' },
    ],
    observacoes: 'Cartão preenchido à mão.',
  }, { year: 2025, month: 1 });
  const by = Object.fromEntries(r.registros.map((x) => [x.date, x]));
  assert.deepEqual(r.funcionario, { nome: 'Maria Teste' });
  assert.deepEqual(by['2026-11-16'].marcacoes, ['09:58', '16:34']);
  assert.equal(by['2026-11-16'].confianca, 'alta');
  assert.equal(by['2026-11-20'].ocorrencia, 'FOLGA');
  assert.deepEqual(by['2026-11-25'].marcacoes, ['09:58', '17:25']);
  assert.equal(by['2026-11-25'].confianca, 'baixa');
  assert.equal(by['2026-11-31'], undefined); // novembro tem 30 dias
  assert.equal(by['2026-11-03'].confianca, 'baixa'); // horário inválido descartado
  assert.ok(r.avisos.some((a) => a.includes('Cartão preenchido à mão')));
});

test('schema estrito e prompt com mês de referência', () => {
  assert.equal(SCHEMA.additionalProperties, false);
  assert.deepEqual(SCHEMA.required, ['funcionario', 'competencia', 'registros', 'observacoes']);
  assert.ok(buildPrompt({ year: 2026, month: 11 }).includes('mes 11 e ano 2026'));
});
