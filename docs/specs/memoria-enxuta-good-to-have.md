# Melhorias Enxutas de Memória Compartilhada (Good to Have)

> **Criado em:** 2026-12-03  
> **Prioridade:** Good to have (backlog futuro, sem urgência)  
> **Referência analisada:** `akitaonrails/ai-memory` (apenas conceitos leves aplicáveis ao uso individual multi-máquina do AI HUD + AI Workspace)

## 1. Objetivo
Incorporar **3 melhorias simples e de alto retorno** ao sistema atual de Memória & Dreaming do AI HUD (`src/core/memory.js`, `src/actions/memory/index.js`, `integrations/mcp/memory-server.js`), reduzindo consumo de tokens no contexto inicial, evitando repetir preferências pessoais em projetos novos e mantendo o estado do projeto atualizado sem depender de chamada de LLM.

## 2. Escopo (3 entregas independentes)

### Entrega 1 — Perfil Pessoal Transversal (*Cross-Project Profile*)
- [x] Criar arquivo único de perfil pessoal em `data/workspace/context/profile.md` (ex.: idioma PT-BR, estilo de commits, preferências de testes/UI, convenções gerais do usuário), editável pela área **Contexto Global** do AI Workspace.
- [x] Incluir leitura opcional desse arquivo em `src/collect/memory/index.js` e na ferramenta MCP `memory_read` / `memory_search` (`integrations/mcp/memory-server.js`).
- [x] Aplicar ordem explícita de precedência no bridge/contexto de sessão:
  1. Instrução atual da conversa
  2. Regras do repositório (`CLAUDE.md` / `AGENTS.md`)
  3. Memória específica do projeto (`pinned.md` / `MEMORY.md`)
  4. Perfil pessoal (`context/profile.md`) como fallback padrão
- [x] Manter limite rígido de tamanho (~40–60 linhas) para não inflar o prompt inicial.

### Entrega 2 — Contexto Inicial em Camadas (L0 / L1 / L2 — *Progressive Disclosure*)
- [x] Adicionar função pura `buildTieredMemoryBrief(...)` em `src/core/memory.js`:
  - **L0 (sempre incluído, compacto):** `pinned.md` (regras imutáveis) + perfil pessoal curto (se existir).
  - **L1 (índice de 1 linha por item):** resumo curto de `current-state.md` + títulos/últimos bullets de `decisions.md` e `pitfalls.md` dentro de um orçamento fixo de caracteres (ex.: ~2500–3500 chars), sem cortar arquivos inteiros no meio.
  - **L2 (sob demanda):** corpo completo dos arquivos e histórico em `sessions/` acessados apenas quando a IA chamar `memory_read` ou `memory_search` via MCP.
- [x] Usar `buildTieredMemoryBrief(...)` no snippet de bridge (`buildBridgeSnippet`) e no pacote de handoff (`src/core/handoff.js` / `src/actions/handoff.js`) para economizar tokens de entrada e reduzir *context rot*.

### Entrega 3 — Atualização de Estado "0-LLM" (Determinística, 0 tokens)
- [x] Criar função pura `buildZeroLlmCurrentState({ gitLog, recentSessions, existingState })` em `src/core/memory.js` para sintetizar `current-state.md` sem chamar nenhuma LLM:
  - Branch atual e últimos commits relevantes (`git log`).
  - Arquivos modificados nas sessões recentes do projeto.
  - Último resultado de testes (`testRun.ok` + comando) e tarefas abertas em `.ai-workspace/board.card.json`.
- [x] Executar essa atualização leve automaticamente (ou sob demanda) em `src/actions/memory/index.js` sem gastar cota — mantendo o **Dreaming com LLM** (Ollama do `PC-Desktop` ou CLI configurada) como passo opcional apenas para consolidação semântica profunda (`MEMORY.md`, `decisions.md`, `pitfalls.md`).
- [x] *(Opcional leve)* Adicionar filtro `filePath` em `memory_search` (`integrations/mcp/memory-server.js`) para localizar rapidamente decisões e armadilhas ligadas a um arquivo específico.

## 3. Fora de escopo (o que NÃO fazer)
- NÃO instalar nem rodar o daemon/binário externo `ai-memory` em paralelo ao AI HUD.
- NÃO adicionar banco vetorial, embeddings locais, grafos de entidades, DBSCAN, curvas matemáticas de decaimento ou rerankers.
- NÃO adicionar multi-usuário, SSO, RBAC, webhooks ou suporte a harnesses além de Claude Code, Codex, Gemini/Antigravity e Ollama.
- NÃO adicionar dependências npm externas no backend raiz `src/`.

## 4. Arquivos e impactos previstos
- `src/core/memory.js` — `buildTieredMemoryBrief`, `buildZeroLlmCurrentState` (regras puras, sem I/O).
- `src/collect/memory/index.js` — leitura de `context/profile.md`.
- `src/actions/memory/index.js` — execução da atualização 0-LLM de `current-state.md` e atualização do bridge.
- `src/core/handoff.js` / `src/actions/handoff.js` — uso do resumo em camadas L0/L1 no pacote de handoff.
- `integrations/mcp/memory-server.js` — leitura de `profile.md` e filtro opcional `filePath` em `memory_search`.
- `test/core/memory*.test.js` e `test/actions/memory*.test.js` — testes unitários para cada entrega.

## 5. Ordem sugerida quando for executar
1. **Entrega 1 (Perfil pessoal)** — menor esforço e utilidade imediata em projetos novos.
2. **Entrega 2 (L0/L1/L2)** — reduz consumo de tokens e melhora qualidade do handoff.
3. **Entrega 3 (Estado 0-LLM)** — elimina dependência de LLM/cota para manter `current-state.md` sempre fresco.

## 6. Critérios de aceite
- [x] `profile.md` é aplicado abaixo das regras do repositório/projeto e respeita o limite compacto de linhas.
- [x] O resumo L0/L1 nunca ultrapassa o orçamento de caracteres nem descarta silenciosamente `pinned.md`.
- [x] `current-state.md` pode ser atualizado com **0 chamadas de LLM** e **0 tokens**, preservando backups e redação de segredos.
- [x] `npm test` (incluindo `test/architecture.test.js`) passa 100% sem novas dependências externas.
