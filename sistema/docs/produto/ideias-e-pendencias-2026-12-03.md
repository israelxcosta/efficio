# Ideias e pendências (consolidado em 03/12/2026; atualizado em 08/12/2026)

Situação: **Pronto** (programado e testado) · **Desenhado** (telas feitas, aguardando aprovação) ·
**Ideia** (conversado, sem tela) · **Arquivado** (pausado pelo dono).

## Na próxima atualização (v2026.12.6)
| Item | Situação |
|---|---|
| Nova tarefa fecha ao salvar (aviso com "Abrir") | Pronto |
| Atrasadas da mais antiga para a mais recente (lista e e-mail) | Pronto |
| E-mail diário de pendências em HTML (Atrasadas, Para hoje, Próximos 7 dias; cliente agrupado; 5 linhas por seção) | Pronto |
| Relatório de tarefas: "Concluídas", coluna "Em aberto", cor de "Em aberto" | Pronto |
| Grupos por regime: sem a lista "Removidas" na tela (fica no log); restaurar pelo "Incluir tarefa" | Pronto |

## Envio de documentos ao cliente
| Item | Situação |
|---|---|
| Link e e-mail no mesmo layout (assinatura de quem enviou no card, validade em itálico, ícones e-mail/Google/WhatsApp/Instagram) | Desenhado |
| Campos "Link de avaliação do Google" e "Instagram" no cadastro do escritório | Desenhado |
| Grupos de envio automático (ex.: Impostos e encargos da Folha), prazo de segurança de 1 dia útil, telas de conclusão | Desenhado |
| Alternativa: tarefa única "Fechamento da folha" com lista de itens por empresa | Ideia (aguarda decisão) |
| Ideias seguras: total em destaque, "Baixar tudo", "Adicionar ao calendário", assunto padrão, WhatsApp com mensagem pronta, situação enviado/aberto/baixado, comprovante de entrega em PDF | Ideia aprovada |
| Botão "Copiar código de barras / Copiar Pix" (precisa de 1 PDF real de DAS, DARF e FGTS) | Ideia aprovada |
| E-mail trimestral "Seu trimestre com a Efficio" com "Avaliar no Google" | Desenhado |
| Código do CNPJ para abrir links com holerites | Ideia (aguarda decisão) |
| Pedido automático de documentos ao cliente (link sem login, lembretes, aviso ao responsável) | Ideia (parte do portal) |
| "Já paguei", fila "A cobrar", destinatário por papel, ver PDF no link, "Tenho uma dúvida", resumo do mês | Ideia |
| Página do mês por cliente, aviso de variação, selo de pontualidade, indicação, agenda assinável, mapa de risco, Wallet | Ideia (ousadas) |
| **Painel de e-mails enviados** (Configurações › E-mails; limite de 500/dia do G Suite legado) | Pronto (v2026.12.9) |

## Feito em 08/12/2026 (próxima atualização)
| Item | Situação |
|---|---|
| Certificado digital: tarefa automática no Societário 10 dias antes do vencimento (prazo 3 dias antes), cobrança pela Tabela de serviços ao concluir | Pronto |
| Dia de vencimento dos honorários na vigência (saiu do cadastro do cliente) | Pronto |
| Vigência com datas editáveis (lápis) e encerramento antecipado ao cadastrar uma nova no meio do ano | Pronto |
| Confirmação ao fechar o cadastro de cliente com dados preenchidos | Pronto |

## Cadastros e telas
| Item | Situação |
|---|---|
| Tirar o nome fantasia: só razão social em todo o sistema (aguarda a resposta sobre a saudação dos e-mails ao cliente) | Ideia (aguarda decisão) |

## Obrigações e prazos
| Item | Situação |
|---|---|
| **Importar o calendário oficial de obrigações acessórias e impostos** — federal (Agenda Tributária da Receita) e dos estados onde houver clientes cadastrados (SEFAZ de cada UF), com os prazos de cada mês aplicados às recorrentes e ao calendário | Ideia (pedido do dono, 03/12) |
| Prazos legais corretos: N-ésimo dia útil + feriados estaduais e municipais pela cidade do cliente | Ideia (plano de oportunidades) |
| Catálogo 2026–2027: ISS/NFS-e, ICMS por UF, Caixa Postal/DTE-SN, parcelamentos, Reforma Tributária | Ideia (plano de oportunidades) |

Observação sobre o calendário oficial: a Receita publica a Agenda Tributária todo mês (página e PDF),
sem API oficial; cada SEFAZ publica o seu calendário em formato próprio. O caminho mais seguro é um
catálogo de obrigações por esfera (federal, estadual por UF, municipal) mantido no sistema e conferido
a cada mês contra as publicações oficiais, aplicado só às UFs dos clientes cadastrados — em vez de ler
os sites automaticamente, que mudam de formato sem aviso.

## Gestão do escritório (plano de oportunidades 02/12)
| Item | Situação |
|---|---|
| Horas por tarefa e custo-hora | Ideia |
| Serviços avulsos cobráveis: **Tabela de serviços** (preço por categoria de tarefa; gera o recebível ao concluir, com vencimento junto do honorário) | Pronto (08/12) |
| Rentabilidade por cliente e por colaborador | Ideia |
| Leitura de guias em PDF (CNPJ, competência, valor, vencimento) | Ideia |
| Cobrança com boleto/Pix e baixa automática (banco com API) | Adiado pelo dono (Pix) |
| **Cobrança com boleto Bradesco em lote** (remessa/retorno CNAB 400 pelo Net Empresa, baixa automática dos recebíveis, arquivo de teste `.TST`; migração 0046) | Pronto |

## Arquivados
| Item | Situação |
|---|---|
| Portal do cliente (projeto completo e 12 telas) | Arquivado |
| Fatura / boleto Pix dos honorários | Adiado até escolher o banco |
