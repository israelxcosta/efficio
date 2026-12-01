# Efficio Ponto — Design

Sistema web de apuração de jornada, horas extras e adicionais, para escritório contábil
(Efficio Contabilidade) apurar cartões de ponto de clientes.

## Decisões

| Tema | Decisão | Motivo |
|---|---|---|
| Arquitetura | SPA estática (HTML + ES modules, sem build) em `ponto/` | Mesmo modelo de hospedagem da landing page (GitHub Pages/Netlify) |
| Persistência | `localStorage` + backup/restauração em JSON | Sem servidor; dados ficam no navegador do usuário (LGPD: não trafegam) |
| Leitura de arquivos | PDF com texto → pdf.js; PDF escaneado e imagens → OCR Tesseract.js (`por`); AFD (Portaria 671/2021 e 1510/2009) e CSV | Cobre REP, relógios cartográficos digitalizados e planilhas |
| Motor de cálculo | Módulo puro `engine.js`, testado com `node --test` | Correção legal é o núcleo; precisa de testes |

## Base legal aplicada (parametrizável)

- **Horas extras** — CF art. 7º XVI (mín. 50%); CLT art. 59; faixas da CCT (Tema 1.046 STF) por tipo de dia
  (útil, sábado, domingo, feriado, folga/DSR) e base de acumulação (diária, semanal ou mensal).
- **Tolerância** — CLT art. 58 §1º e Súmula 366 TST (5 min por marcação, máx. 10 min/dia; excedido, conta tudo).
- **Adicional noturno** — CLT art. 73: 22h–5h, 20%, hora reduzida 52'30"; prorrogação (Súmula 60 II e OJ 388 SDI-1).
- **Intervalo intrajornada** — CLT art. 71: >6h → 1h; >4h até 6h → 15 min; supressão paga só no tempo suprimido
  com 50% (§4º, Lei 13.467/17) ou hora integral (Súmula 437 I, contratos anteriores a 11/11/2017); redução por CCT (art. 611-A III, mín. 30 min).
- **Intervalo interjornada** — CLT art. 66 (11h) + OJ 355 SDI-1 (tempo suprimido pago como HE).
- **DSR** — Lei 605/49; reflexo de HE habituais no DSR (Súmula 172 TST); trabalho em DSR/feriado sem folga em dobro (Súmula 146 TST).
- **Abonos** — atestados (Lei 605/49 art. 6º §2º), declarações de horas, licenças (CLT art. 473).
- **Divisor** — 220/200/180 conforme jornada semanal (CLT art. 64; Súmula 431 TST).

## Módulos

Cadastros: empresa, funcionários, jornadas semanais, escalas cíclicas (12x36, 6x1, 5x2, 24x72, livre),
feriados (nacionais automáticos + estaduais/municipais), regras de cálculo (faixas HE, noturno, intervalos,
tolerância, banco de horas), atestados/ausências.
Operação: lançamento manual mensal, importação PDF/imagem/AFD/CSV com revisão antes de gravar.
Saída: apuração diária e mensal, valores em R$, espelho de ponto imprimível, CSV, e
**Análise de conformidade** com alertas legais e sugestões de melhoria.

## Regras de jornada prevista

Prioridade: ausência abonada → feriado → escala (se o funcionário tiver escala) → jornada semanal.
Dia sem jornada prevista (folga/DSR) trabalhado: todo o tempo é HE com a tabela "folga" (ou "domingo"/"feriado").
