import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTimesheetText, parseAFD, normalizeOcr, mergeNightShifts } from '../js/parser.js';

test('normalizeOcr corrige confusões comuns do OCR', () => {
  assert.equal(normalizeOcr('O8:0O l2.00 13h00 17 : 48 02.03.2026 R$ 2.200,00'), '08:00 12:00 13:00 17:48 02.03.2026 R$ 2.200,00');
});

test('espelho com período, nome e datas completas', () => {
  const txt = `EMPRESA EXEMPLO LTDA
Funcionário: MARIA DA SILVA   CPF: 123.456.789-09
Período: 01/03/2026 a 31/03/2026
Data  Dia  Ent1  Sai1  Ent2  Sai2  Total
02/03/2026 Seg 07:58 12:01 13:00 17:50 08:53
03/03/2026 Ter O8:02 12:00 13:05 18:30 09:23
04/03/2026 Qua FOLGA
05/03/2026 Qui ATESTADO MÉDICO`;
  const r = parseTimesheetText(txt);
  assert.equal(r.funcionario.nome, 'MARIA DA SILVA');
  assert.equal(r.funcionario.cpf, '123.456.789-09');
  assert.deepEqual(r.periodo, { inicio: '2026-03-01', fim: '2026-03-31' });
  assert.equal(r.registros.length, 4);
  assert.deepEqual(r.registros[0].marcacoes, ['07:58', '12:01', '13:00', '17:50']); // total 08:53 descartado
  assert.deepEqual(r.registros[1].marcacoes, ['08:02', '12:00', '13:05', '18:30']);
  assert.equal(r.registros[2].ocorrencia, 'FOLGA');
  assert.equal(r.registros[3].ocorrencia, 'ATESTADO');
});

test('linhas só com o dia usam o período (inclusive período que vira o mês)', () => {
  const txt = `Período de 21/02/2026 a 20/03/2026
21 SAB 08:00 12:00
28 sab 08:00 12:00
02 seg 08:00 12:00 13:00 17:00`;
  const r = parseTimesheetText(txt);
  assert.equal(r.registros[0].date, '2026-02-21');
  assert.equal(r.registros[2].date, '2026-03-02');
});

test('mês/ano informados quando não há período; jornada noturna atravessa meia-noite', () => {
  const r = parseTimesheetText('10 22:00 02:00 03:00 06:00 07:00', { year: 2026, month: 5 });
  assert.equal(r.registros[0].date, '2026-05-10');
  assert.deepEqual(r.registros[0].marcacoes, ['22:00', '02:00', '03:00', '06:00']);
});

test('CSV separado por ponto e vírgula', () => {
  const r = parseTimesheetText('data;entrada;saida;entrada;saida\n02/03/2026;08:00;12:00;13:00;17:48');
  assert.deepEqual(r.registros[0].marcacoes, ['08:00', '12:00', '13:00', '17:48']);
});

test('limite de colunas de marcação', () => {
  const r = parseTimesheetText('02/03/2026 08:00 12:00 13:00 17:48 18:00 19:00', { maxMarcacoes: 4 });
  assert.equal(r.registros[0].marcacoes.length, 4);
});

test('AFD Portaria 1510 (PIS) e Portaria 671 (CPF)', () => {
  const afd1510 = [
    '0000000011' + '1'.repeat(10), // cabeçalho (ignorado)
    '000000002' + '3' + '02032026' + '0800' + '123456789012',
    '0000000033020320261200123456789012',
    '000000004' + '3' + '02032026' + '0800' + '987654321000',
  ].join('\n');
  const a = parseAFD(afd1510);
  assert.deepEqual(a['123456789012']['2026-03-02'], ['08:00', '12:00']);
  const afd671 = '0000000053' + '2026-03-02T07:55:00-0300' + '012345678901' + 'ABCD';
  const b = parseAFD(afd671);
  assert.deepEqual(b['012345678901']['2026-03-02'], ['07:55']);
});

test('OCR de foto: dia ilegível é inferido pelo dia da semana e pelas linhas vizinhas', () => {
  const ocr = `CARTAO PONTO - JUNHO/2026

Nome: JOSE ALVES   Matricula: 77

Dia |Sem Entrada Saida Entrada |Saida
FI Sego7:55 12:02 13:01 17:49
a Ter 08:10 12:00 13:00 18:30
3 Qua 67:59 11:58 12:40 17:50
a Qui FOLGA        |       o
e5 Sex 08:01 12:00 13:02 20:15,`;
  const r = parseTimesheetText(ocr, { year: 2025, month: 1 }); // mês do arquivo prevalece
  const by = Object.fromEntries(r.registros.map((x) => [x.date, x]));
  assert.deepEqual(by['2026-06-01'].marcacoes, ['07:55', '12:02', '13:01', '17:49']);
  assert.equal(by['2026-06-01'].confianca, 'baixa');
  assert.deepEqual(by['2026-06-02'].marcacoes, ['08:10', '12:00', '13:00', '18:30']);
  assert.deepEqual(by['2026-06-03'].marcacoes, ['07:59', '11:58', '12:40', '17:50']);
  assert.equal(by['2026-06-04'].ocorrencia, 'FOLGA');
  assert.deepEqual(by['2026-06-05'].marcacoes, ['08:01', '12:00', '13:02', '20:15']);
  assert.equal(r.funcionario.matricula, '77');
});

import { readFileSync } from 'node:fs';
import { parseExpediente, periodFromFilename } from '../js/parser.js';

const sistema = readFileSync(new URL('./fixtures/espelho-sistema.txt', import.meta.url), 'utf8');

test('espelho de sistema: marcações (E)/(S), sem colunas de totais, Falta e Recesso', () => {
  const r = parseTimesheetText(sistema);
  const by = Object.fromEntries(r.registros.map((x) => [x.date, x]));
  assert.equal(r.funcionario.nome, 'JOAO EXEMPLO DA SILVA');
  assert.equal(r.funcionario.cpf, '529.982.247-25');
  assert.equal(r.funcionario.admissao, '2026-05-01');
  assert.deepEqual(by['2026-11-03'].marcacoes, ['05:51', '11:06', '11:57', '14:39']);
  assert.deepEqual(by['2026-11-21'].marcacoes, []);
  assert.equal(by['2026-11-21'].ocorrencia, 'FALTA');
  assert.equal(by['2026-11-02'].ocorrencia, 'FERIADO');
  assert.ok(r.registros.every((x) => x.date >= '2026-11-01' && x.date <= '2026-11-25'), 'nada fora do período');
});

test('parseExpediente lê a jornada descrita no espelho (intervalo pré-assinalado)', () => {
  const e = parseExpediente(sistema);
  assert.deepEqual(e.dias[1], [['06:00', '12:30'], ['13:30', '14:36']]);
  assert.deepEqual(e.dias[5], [['06:00', '12:30'], ['13:30', '14:36']]);
  assert.deepEqual(e.dias[6], [['06:00', '10:00'], ['11:00', '13:00']]);
  assert.equal(e.dias[0], undefined);
  assert.equal(e.preAssinalado, true);
  assert.equal(parseExpediente('sem expediente aqui'), null);
});

test('periodFromFilename: ALICE_11-2026.pdf, ponto 2026-03, marco_2026', () => {
  assert.deepEqual(periodFromFilename('ALICE_11-2026.pdf'), { month: 11, year: 2026 });
  assert.deepEqual(periodFromFilename('ponto 2026-03.jpg'), { month: 3, year: 2026 });
  assert.deepEqual(periodFromFilename('cartao_marco_2026.png'), { month: 3, year: 2026 });
  assert.equal(periodFromFilename('foto.jpg'), null);
});

test('mergeNightShifts junta a saída da madrugada à jornada do dia anterior', () => {
  const r = mergeNightShifts({ '2026-03-02': ['22:00'], '2026-03-03': ['06:00', '22:01'], '2026-03-04': ['05:58'] });
  assert.deepEqual(r, { '2026-03-02': ['22:00', '06:00'], '2026-03-03': ['22:01', '05:58'] });
});
