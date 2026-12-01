# Efficio Ponto — apuração de cartão ponto e horas extras

Sistema web para apurar jornadas de trabalho conforme a CLT: importa espelhos de ponto (PDF, imagens/fotos, AFD do relógio, CSV),
preenche os horários automaticamente, calcula horas extras por faixas, adicional noturno, intervalos suprimidos e DSR,
e aponta riscos de conformidade com sugestões de melhoria.

Aplicação estática (HTML + JavaScript, sem build e sem servidor). Os dados ficam no navegador (`localStorage`), com backup em JSON.

## Como abrir

Os módulos JavaScript exigem que a pasta seja servida por HTTP (não abra o `index.html` com duplo clique):

```bash
cd efficio && python3 -m http.server 8080
```

Acesse `http://localhost:8080/ponto/`. Em produção, publique o repositório em qualquer hospedagem estática (GitHub Pages, Netlify, Vercel…) — o sistema fica em `/ponto/`.

## Versão publicada no Claude

O sistema também roda como página privada do Claude (artifact). Nessa versão as bibliotecas de PDF/OCR vão junto da página
(`window.EFFICIO_VENDOR = "vendor/"`), a leitura com IA usa a conta Claude de quem está usando (sem chave de API) e os
arquivos (CSV, backup, espelho para impressão) são salvos pela capacidade de downloads. Os dados ficam no navegador de cada pessoa.

## Funcionalidades

| Módulo | O que faz |
|---|---|
| Importar | PDF gerado por sistema (pdf.js, leitura exata), PDF escaneado e imagens impressas (OCR Tesseract em português), AFD (Portaria 671/2021 e 1510/2009), CSV/TXT. Identifica funcionário por CPF/PIS/matrícula, período/competência (também pelo nome do arquivo, ex.: `MARIA_11-2026.pdf`), ocorrências (ATESTADO, FOLGA, FÉRIAS, FALTA, RECESSO…), a jornada descrita no espelho (cria a jornada com um clique) e permite corrigir com a imagem ao lado antes de gravar. Só o período coberto pelo arquivo é apurado |
| Leitura com IA (opcional) | Cartões **manuscritos**, de **relógio mecânico** e fotos, que o OCR gratuito não lê, são transcritos pelo Claude (visão) com a chave de API da própria empresa, configurada em "Empresa e backup". A chave fica só no navegador; a imagem é enviada à API da Anthropic (avalie a LGPD) |
| Cartão de ponto | Lançamento/edição manual com recálculo instantâneo, ocorrências do dia pelo botão +, preenchimento com a jornada prevista, trilha de alterações |
| Jornadas semanais | Horários por dia da semana (até 3 períodos), folga/DSR, divisor |
| Escalas | Ciclos com data base: 12x36 diurna/noturna, 6x1, 5x2, 5x1, 4x2, 24x72 ou livre; feriados compensados (art. 59-A) |
| Feriados | Nacionais automáticos (inclui Páscoa móvel e 20/11), estaduais, municipais, facultativos, recorrentes |
| Ocorrências | Botão **+** em cada dia do cartão: folga, atestado médico, abono (dia ou horas), falta injustificada, férias, licenças do art. 473 da CLT |
| Regras de cálculo | Faixas de HE por tipo de dia (útil, sábado, domingo, feriado, folga) com acumulação diária/semanal/mensal; adicional noturno (horário, %, hora reduzida, prorrogação); intrajornada (mínimos, modo suprimido/integral, tolerância); interjornada (Súm. 110); tolerância (art. 58 §1º); banco de horas |
| Apuração | Espelho de ponto imprimível (PDF), resumo de horas, valores em R$ (HE por faixa, noturno, OJ 97, intervalos, DSR), CSV |
| Conformidade | Alertas legais (intervalos, 11h, 7º dia sem folga, >2h extras, >10h, ponto britânico, feriado trabalhado…) e sugestões de melhoria com estimativa de custo |

## Base legal (resumo)

Detalhes em `docs/ponto/design.md` e na tela "Base legal e ajuda". O motor segue a CLT após a Lei 13.467/2017, aplicando pela **data do fato**
as regras de intervalo (TST Pleno, Tema 23), a tolerância de 5 min no intervalo só para reduções eventuais (IRR Tema 14), a perda do DSR
por falta injustificada (Lei 605/49 art. 6º) e a dobra do 7º dia (OJ 410). Pontos controvertidos são parâmetros nas regras de cálculo.

## Testes

```bash
cd ponto && npm test
```

O motor de cálculo (`js/engine.js`), o leitor de arquivos (`js/parser.js`) e a análise (`js/analysis.js`) são funções puras cobertas por testes `node --test`.

## Estrutura

```
ponto/
  index.html, css/app.css
  js/engine.js      motor de apuração (CLT)
  js/parser.js      leitura de texto OCR/PDF/CSV e AFD
  js/analysis.js    alertas legais e sugestões
  js/ocr.js         pdf.js + Tesseract.js (carregados por CDN)
  js/holidays.js    feriados nacionais
  js/store.js       persistência, dados iniciais e exemplos
  js/views/         telas
  tests/            testes automatizados
```

## Aviso

Ferramenta de apoio. Os resultados devem ser conferidos com a convenção coletiva aplicável e validados por profissional habilitado antes de uso em folha ou em processo.
