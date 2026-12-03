---
name: otimizacao-sistema
description: Use quando o dono pedir para otimizar o Efficio (desempenho, velocidade, peso no servidor, qualidade do código, dívida técnica) ou antes de uma versão grande. Roteiro para medir, rodar os agentes de otimização em paralelo e só aplicar o que tiver ganho provado.
---

# Otimização do Efficio

Objetivo: o sistema mais rápido e mais leve no VPS KVM 1 (1 vCPU, 4 GB), com o mesmo comportamento e a
mesma segurança. Otimização sem número antes e depois não entra.

## 1. Linha de base (sempre, antes dos agentes)

| Medida | Como |
|---|---|
| Bundle do web | `npx vite build --outDir <temporário>` em `apps/web`; tamanho gzip de cada chunk |
| Tempo das rotas principais | banco de teste com volume realista; `app.inject` em laço (p50/p95) |
| Consultas por requisição | log do Drizzle numa rota de lista |
| Suítes | `pnpm -s typecheck`; API e web verdes (o tempo da suíte também é medida) |

Guarde as saídas para o relatório.

## 2. Agentes em paralelo (um domínio por agente, na mesma resposta)

| Domínio | Agente | Banco de teste |
|---|---|---|
| API, banco, jobs, memória | `otimizacao-backend-postgres` | `efficio_opt_api` |
| Navegador, bundle, consultas da tela | `otimizacao-frontend-react` | — (demo) |
| Dívida técnica, duplicação, código morto, testes | `arquiteto-qualidade-codigo` | `efficio_opt_qa` |

Se o tipo não estiver disponível como subagente, dispare um `general-purpose` com o arquivo do agente
(`.claude/agents/<nome>.md`) como papel. Na primeira rodada os agentes **só medem e propõem**; não
alteram código de produção.

Skills de apoio já no projeto: `react-best-practices`, `composition-patterns` (React) e a
`find-skills` para procurar outras (recomende só fontes confiáveis, com muitas instalações; instalar
depende de autorização do dono).

## 3. Priorização

Junte as propostas, elimine duplicadas e ordene por **ganho medido ÷ (esforço × risco)**. Apresente ao
dono as melhores com o número de cada uma e espere a escolha antes de mexer.

## 4. Aplicação e verificação

1. Um item por vez, com teste que garanta o mesmo resultado.
2. Depois de cada item: typecheck e suítes verdes; refaça a medida e registre antes → depois.
3. Nada de afrouxar segurança: filtro por `workspace_id`, RLS, cifra por campo e CSP ficam.
4. Relatório em `docs/otimizacao-AAAA-MM-DD.md` com a linha de base, o que mudou, os números e o que
   ficou para medir no servidor real.
