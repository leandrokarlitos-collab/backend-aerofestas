# API Privada do Muse — Sistema Operante (Aero Festas)

Integração dedicada em `/api/muse/*` para permitir ao Muse consultar a **agenda**, a **disponibilidade/estoque**, o **resumo financeiro**, **lançar/editar gastos com comprovante (inclusive atribuídos a um evento)** e **lançar pagamentos de monitores, folha de ponto de diaristas e recebimentos de clientes por evento em lote** e **escalar a equipe de um evento (monitor/motorista)**, sem expor credenciais de administrador, CPF/CNPJ, contratos ou dados bancários sensíveis.

---

## 1. Como ativar na Railway

1. Rode localmente (no terminal do projeto) para gerar um par **chave + hash SHA-256**:
   ```bash
   node scripts/gen-muse-key.js
   ```
   O script imprime na tela:
   - `MUSE_API_KEY_HASH` (o hash de 64 caracteres hexadecimais — **vai para a Railway**)
   - A chave `af_muse_...` (**vai apenas para a tela segura de credenciais do Muse**)

2. No painel da **Railway** → **Variables** do backend, adicione:
   - `MUSE_API_KEY_HASH=<hash_gerado>`
   - `MUSE_API_SCOPES=agenda:read,agenda:write,finance:read,finance:write`
     - Se quiser manter temporariamente somente leitura, remova `finance:write` e use `agenda:read,finance:read`.

3. Faça o deploy (ou reinicie o serviço) e cadastre a chave `af_muse_...` no cofre seguro do Muse.

### Como revogar ou rotacionar a chave
- **Revogação imediata:** apague `MUSE_API_KEY_HASH` na Railway (a API passa a retornar `503` imediatamente, bloqueando qualquer chamada).
- **Rotação:** rode `node scripts/gen-muse-key.js`, atualize `MUSE_API_KEY_HASH` na Railway e troque a chave no Muse.
- **Desligar só a escrita:** remova `finance:write` e/ou `agenda:write` de `MUSE_API_SCOPES` (passa a retornar `403` nos endpoints de escrita correspondentes, mantendo a leitura ativa).

---

## 2. Autenticação, Segurança e Regras Gerais

- **Cabeçalho obrigatório (HTTPS):**
  - `Authorization: Bearer <CHAVE_DO_MUSE>` **ou** `X-API-Key: <CHAVE_DO_MUSE>`
  - Chaves enviadas na URL (`?api_key=`, `?token=`, `?key=`) são **recusadas (`401`)**.
- **Métodos permitidos:**
  - `GET` (e `HEAD`) em todos os endpoints abaixo.
  - `POST` **somente** em `/api/muse/agenda/equipe`, `/api/muse/financeiro/comprovantes/analisar`, `/api/muse/financeiro/gastos`, `/api/muse/financeiro/pagamentos-monitores`, `/api/muse/financeiro/folha-ponto` e `/api/muse/financeiro/recebimentos-eventos`.
  - `PATCH` **somente** em `/api/muse/financeiro/gastos/:id` (edição de gasto existente).
  - Qualquer `PUT`, `DELETE`, `PATCH` em outras rotas ou `POST` em outras rotas retorna `405 Method Not Allowed`.
- **Rate limit:**
  - Geral `/api/muse/*`: `120` requisições a cada 15 minutos.
  - Escrita (`POST`/`PATCH /financeiro/*`): `30` requisições a cada 15 minutos.
- **Privacidade:**
  - Agenda omite `clientCpf`, `clientRg`, `clientDob`, `cnpj`, `repCpf`, `birthdayPersonDob`, redes sociais, `pixKey`, URLs/arquivos de contrato, termos assinados, IP/User-Agent de assinatura e dados pessoais de monitores.
  - Financeiro omite `agency`, `number` de contas bancárias, `receiptUrl`, `receiptAuthCode` e `attachments` de contas fixas.

---

## 3. Endpoints Disponíveis

### `GET /api/muse/status`
Confirma conexão, modo ativo e escopos liberados.
- **Resposta `200`:**
  ```json
  {
    "ok": true,
    "mode": "read+finance-write",
    "scopes": ["agenda:read", "finance:read", "finance:write"],
    "timezone": "America/Sao_Paulo",
    "serverTime": "2026-12-17T20:30:00.000Z"
  }
  ```

---

### Agenda (`agenda:read`)

#### `GET /api/muse/agenda`
Lista eventos e reuniões no período e aponta alertas operacionais (eventos sem equipe, conflitos de monitor e conflitos de estoque).
- **Query params (opcionais):**
  - `inicio` (`YYYY-MM-DD`, padrão: hoje em `America/Sao_Paulo`)
  - `fim` (`YYYY-MM-DD`, padrão: `inicio + 7 dias`, máximo de `90` dias por consulta)
  - `incluirCancelados` (`true` | `1` | `false`, padrão `false`)
  - `tipo` (`event` | `meeting`)
- **Resposta `200`:** `{ periodo: { inicio, fim }, total, eventos: [...], alertas: { semEquipe, conflitosMonitor, conflitosEstoque } }`

#### `GET /api/muse/agenda/:id`
Detalha um evento pelo ID numérico ou código amigável (`1001` ou `%231001`).

#### `GET /api/muse/disponibilidade`
Verifica disponibilidade de data/horário e estoque livre por brinquedo.
- **Query params:**
  - `data` (**obrigatório**, `YYYY-MM-DD`)
  - `dataFim` (opcional, `YYYY-MM-DD`, máximo `60` dias)
  - `horaInicio` / `horaFim` (opcionais, `HH:MM`)
  - `brinquedos` (opcional, JSON `[{"toyId":1,"quantity":2}]` ou compacto `"1:2,5:1"`)
- **Resposta `200`:** `{ disponivel, motivo, datasConflito, periodo, eventosNoPeriodo, estoque, conflitosBrinquedos }`

#### `GET /api/muse/brinquedos`
Lista o catálogo de brinquedos e quantidade total de estoque.

---

### Agenda — Escala de equipe (`agenda:write`)

#### `POST /api/muse/agenda/equipe`
Escala um monitor na equipe de um evento, ou atualiza o papel/hora de uma escala existente. Escrita estreita: só toca `EventAssignment` — não apaga outras escalas nem altera outros campos do evento. Idempotente por evento+monitor+dia.
- **Body JSON:** `{ eventoCodigo: "#1217" }` ou `{ eventoId }`; monitor por `{ monitorId }` ou `{ nome }` exato do cadastro; `papel`: `monitor` (padrão) ou `motorista`; `dia` opcional (`YYYY-MM-DD`, para eventos multi-dia; omitido vale para o evento todo); `horaChegadaGalpao` opcional (`HH:MM`).
- Monitor desqualificado, nome ambíguo/inexistente, evento inexistente ou papel/dia/hora inválidos retornam `400`.
- **Resposta `201`** (escala criada) ou **`200`** (já existia; `atualizado: true` quando papel/hora mudaram): `{ jaExistia, atualizado, escala: { id, eventoId, eventoCodigo, monitorId, monitorNome, papel, dia, horaChegadaGalpao } }`

### Financeiro — Leitura (`finance:read`)

#### `GET /api/muse/financeiro/resumo`
Resumo mensal consolidado (mesma regra de rateio multi-dia, contas fixas, pagamentos de monitores e previsão de salários do painel financeiro).
- **Query params (opcionais):** `mes` (`1`–`12`), `ano` (`2000`–`2100`) — padrão: mês/ano atuais em `America/Sao_Paulo`.
- **Resposta `200`:** `{ periodo, receitas, despesasRealizadas, saldoRealizado, pendentes, saldoProjetado, recebimentosEventos, despesasPorCategoria }`

#### `GET /api/muse/financeiro/lancamentos`
Lista receitas e despesas (`Transaction`) no período.
- **Query params (opcionais):** `inicio`, `fim` (padrão: mês atual; máx `90` dias), `tipo` (`REVENUE` | `EXPENSE` | `ALL`), `categoria`, `limite` (`1`–`200`, padrão `100`).

#### `GET /api/muse/financeiro/contas-fixas`
Lista contas fixas indicando quais estão ativas e já pagas no mês (`mes`, `ano`).

#### `GET /api/muse/financeiro/pagamentos-monitores`
Lista diárias/pagamentos de monitores (`inicio`, `fim`, `status`: `Executado` | `Pendente` | `todos`).

#### `GET /api/muse/financeiro/folha-ponto`
Lista a folha de ponto de diaristas lançada pela API (um `PagamentoMonitor` por dia, marcado com `descricao: "Folha de ponto diarista"`). Query params: `inicio`, `fim` (padrão: mês atual; máx `90` dias), `status` (`Executado` | `Pendente` | `todos`), `monitorId` ou `monitorNome` (busca parcial, sem acento). Resposta: `{ periodo, totalRegistros, totalMinutos, totalHoras, totalPago, totalPendente, lancamentos: [{ id, data, dataPagamento, monitorId, monitorNome, minutosTrabalhados, horasTrabalhadas, valorHora, valorHoras, adicional, total, statusPagamento, horaEntrada, horaSaida, eventoId, temComprovante, observacoes }] }`.

#### `GET /api/muse/financeiro/recebimentos-eventos`
Consulta recebimentos de clientes por evento: contratado, recebido, pendente, saldo sem parcela, sinal/status derivados, parcelas recebidas/pendentes e próxima previsão (data + forma prevista). Base do balanço de caixa semanal.
- **Query params:** `inicio`, `fim` (data do evento; padrão: mês atual; máx `90` dias) **ou** `eventoCodigo` (ex.: `1211` ou `%231211`) / `eventoId` para um evento só.
- **Resposta `200`:** `{ periodo, totalEventos, totais: { contratado, recebido, pendente, saldoSemParcela }, eventos: [{ eventoCodigo, eventoId, dataEvento, contratado, recebido, pendente, saldoSemParcela, sinal, sinalRecebido, statusPagamento, proximaPrevisao, formaPrevista, parcelasRecebidas: [{ id, status, valor, data, formaPagamento, conta, descricao, temComprovante }], parcelasPendentes: [{ id, status, valor, previsao, formaPrevista, contaPrevista, descricao, observacoes }] }] }`

#### `GET /api/muse/financeiro/opcoes`
Lista categorias de gasto, contas bancárias cadastradas (sem agência/número), monitores cadastrados (somente `id`/`nome`/`status`, sem dados pessoais), formas de pagamento e detalhes válidos para auxiliar o Muse ao lançar despesas e pagamentos de monitores.

---

### Financeiro — Lançamento de Gastos e Comprovantes (`finance:write`)

#### `POST /api/muse/financeiro/comprovantes/analisar`
Lê um comprovante (JPG, PNG, WebP, AVIF, HEIC ou PDF até 15 MB) via IA + checagem de duplicidade, **sem gravar** no banco nem subir para o Storage. Ideal quando o usuário quer revisar antes de confirmar o lançamento.
- **Entrada (`multipart/form-data` ou JSON):**
  - Multipart: arquivo no campo `comprovante` (ou `file`) + `descricao` opcional (dica de contexto).
  - JSON: `{ "comprovanteBase64": "...", "comprovanteMimeType": "image/jpeg", "comprovanteNomeArquivo": "nota.jpg", "descricao": "Abastecimento Hilux", "destino": "gasto" }` — `destino: "monitor"` orienta a leitura/duplicidade para pagamento de monitor (a dica em `descricao` pode trazer o nome do monitor).
- **Resposta `200`:** `{ dadosExtraidos: { descricao, valor, data, categoria, formaPagamento, contaSugeridaId, detalhe, codigoAutenticacao, observacoes }, duplicado }`

#### `POST /api/muse/financeiro/gastos`
Lança uma despesa (`type: "EXPENSE"`) no financeiro, anexando opcionalmente o comprovante no Firebase Storage e registrando auditoria como `Muse (API)`.
- **Entrada (`multipart/form-data` ou JSON):**
  - Arquivo opcional: `comprovante` (ou `file`) via multipart, ou `comprovanteBase64` (+ `comprovanteMimeType`, `comprovanteNomeArquivo` opcionais) via JSON.
  - Campos:
    - `descricao` (obrigatória se não puder ser extraída do comprovante; se informada, é sempre preservada)
    - `valor` (obrigatório quando não há comprovante ou quando não deseja depender da IA; número > 0)
    - `data` (`YYYY-MM-DD`, opcional — padrão: data do comprovante ou hoje em `America/Sao_Paulo`)
    - `categoria` (opcional — faz correspondência com `expenseCategory` do banco; padrão `'Outros'`)
    - `formaPagamento` (opcional — ex.: `'PIX'`, `'Cartão de Crédito'`, `'Dinheiro'`)
    - `contaId` ou `contaNome` (opcional — valida existência em `bankAccount`)
    - `detalhe` (opcional — ex.: `'Diesel'`, `'Gasolina'`, `'Marmitex'`)
    - `declaradoPor` (opcional — padrão `'Muse'`)
    - `eventoId` (opcional — id interno do evento) ou `eventoCodigo` (opcional — código amigável, ex.: `1215` ou `"#1215"`); vincula o gasto ao evento, validando a existência
    - `codigoAutenticacao` (opcional — código E2E PIX / autenticação; também pode ser extraído pela IA)
    - `extrairComIA` (`true` | `false` — padrão `true` quando há comprovante sem `valor`)
    - `forcarDuplicado` (`true` | `false` — padrão `false`)
    - `chaveIdempotencia` (opcional — evita lançamento duplicado em reenvios de rede)
- **Proteção anti-duplicidade (`409 Conflict`):**
  - Se houver outro gasto/pagamento com o mesmo `codigoAutenticacao`, ou outro gasto com o mesmo valor em `±1` dia, a API **recusa com `409`** retornando `{ error, duplicado }` antes mesmo de subir o comprovante ou gravar no banco. Para confirmar mesmo assim, reenvie com `forcarDuplicado: true`.
- **Resposta `201` (ou `200` se `jaExistia: true` via idempotência):**
  ```json
  {
    "jaExistia": false,
    "comprovanteAnexado": true,
    "avisoStorage": null,
    "extraidoPorIA": true,
    "lancamento": {
      "id": "muse_1760000000000_a1b2c3",
      "data": "2026-12-17",
      "tipo": "EXPENSE",
      "descricao": "Combustível Hilux",
      "valor": 250.5,
      "categoria": "Combustível",
      "formaPagamento": "PIX",
      "detalhe": "Diesel",
      "declaradoPor": "Muse",
      "eventoId": null,
      "conta": { "nome": "Conta Principal", "banco": "Inter" },
      "temComprovante": true
    }
  }
  ```

#### `PATCH /api/muse/financeiro/gastos/:id`
Edita um gasto existente (`type: "EXPENSE"`) pelo id retornado no lançamento/listagem, registrando auditoria `UPDATE` como `Muse (API)` e marcando `updatedBy`. Não apaga lançamento, não altera o tipo (não vira receita), não troca comprovante nem `codigoAutenticacao`, e receitas não podem ser editadas por esta rota (`400`).
- **Entrada (JSON, ao menos um campo editável):**
  - `descricao`, `valor` (número > 0), `data` (`YYYY-MM-DD`), `categoria`, `formaPagamento`, `contaId` ou `contaNome`, `detalhe`, `eventoId` ou `eventoCodigo` — mesma validação da criação; `contaId`/`detalhe`/`formaPagamento` vazios limpam o campo e `eventoId: null` (ou `""`) remove a atribuição ao evento.
  - `forcarDuplicado` (`true` | `false` — padrão `false`): se a edição mudar `valor`/`data` para coincidir com outro gasto em `±1` dia, a API recusa com `409` (ignorando o próprio lançamento); reenvie com `true` apenas após confirmação.
- **Resposta `200`:** `{ atualizado: true, lancamento: { ... } }` (mesmo formato do `POST`). `404` se o id não existir.

#### `POST /api/muse/financeiro/pagamentos-monitores`
Lança um pagamento de monitor no mesmo modelo do sistema web (`PagamentoMonitor` — **não** é um gasto/`Transaction`), com comprovante opcional no Firebase Storage e auditoria `CREATE` como `Muse (API)`. Escopo `finance:write`.
- **Entrada (`multipart/form-data` ou JSON):**
  - Arquivo opcional: `comprovante` (ou `file`) via multipart, ou `comprovanteBase64` (+ `comprovanteMimeType`, `comprovanteNomeArquivo` opcionais) via JSON.
  - Monitor: `monitorId` (cadastrado — veja `monitores` em `financeiro/opcoes`; o nome gravado é o do cadastro) **ou** `nome` (monitor avulso).
  - Valores: `valor` (total) **ou** componentes `valorBase` + `adicional` (motorista) + `horasExtras` + `indicacoes` × R$ 20. Se total e componentes forem enviados, precisam bater (senão `400`). Total gravado em `pagamento`, como no sistema web.
  - `data` (`YYYY-MM-DD`, dia do evento/trabalho — padrão: data do evento vinculado, senão hoje em `America/Sao_Paulo`), `dataPagamento` (padrão: hoje quando `Executado`; `null` quando `Pendente`), `statusPagamento` (`Executado` | `Pendente`, padrão `Executado`).
  - `tipo` (`diaria` | `diverso`, padrão `diaria`; `diverso` exige `descricao`), `descricao`, `observacoes`.
  - Evento: `eventoId` (id interno) ou `eventoCodigo` (ex.: `"#1215"`), validando a existência; gravado como texto em `eventoId`, igual ao sistema web.
  - Jornada: `foiMotorista` (bool), `numEventos`, `horaEntrada`/`horaSaida` (`HH:MM`), `horasDiaria` (padrão `11`).
  - `contaId`/`contaNome` e `formaPagamento` (opcionais): o modelo `PagamentoMonitor` não tem essas colunas, então a conta é validada e conta/forma são anotadas no início de `observacoes` (ex.: `"Conta: Neon · Forma: PIX · Lançado via Muse"`), sem criar gasto paralelo.
  - `codigoAutenticacao` (opcional — E2E PIX/autenticação), `forcarDuplicado` (padrão `false`), `chaveIdempotencia` (opcional).
- **Proteção anti-duplicidade (`409 Conflict`):** mesmo `codigoAutenticacao` já lançado (em gastos ou monitores), ou mesmo monitor + mesma `data` + mesmo total. Reenvie com `forcarDuplicado: true` apenas após confirmação.
- **Resposta `201` (ou `200` se `jaExistia: true` via idempotência):** `{ jaExistia, comprovanteAnexado, avisoStorage, pagamento: { id, data, dataPagamento, monitorId, monitorNome, tipo, descricao, valorBase, adicional, horasExtras, horasDiaria, indicacoes, total, statusPagamento, foiMotorista, numEventos, horaEntrada, horaSaida, eventoId, temComprovante, observacoes } }`

#### `POST /api/muse/financeiro/folha-ponto`
Lança folha de ponto de diarista(s) em lote: um `PagamentoMonitor` por dia trabalhado (`tipo: "diaria"`, `descricao: "Folha de ponto diarista"`, `valorBase` = valor das horas, `adicional` separado, `horasExtras: 0`), com auditoria `CREATE` como `Muse (API)`. Escopo `finance:write`. **Sem migração de banco:** minutos trabalhados e valor-hora ficam estruturados em `observacoes` (`[folha-ponto] minutos=479; horas=7h59; valorHora=14.444444; valorHoras=115.31; adicional=0.00`) e são devolvidos parseados na leitura.
- **Entrada (JSON):** `{ ...padrões do lote, "itens": [ { ...dia } ] }` (máx. 62 itens) ou um único dia no corpo. Campos no nível do lote valem como padrão e podem ser sobrescritos por item.
  - Monitor: `monitorId` (cadastrado) **ou** `nome`/`monitorNome` (avulso).
  - `data` (**obrigatória**, `YYYY-MM-DD`, dia trabalhado).
  - Horas: `minutosTrabalhados` (inteiro) **ou** `horasTrabalhadas` (`"7h59"`, `"7:59"` ou horas decimais); se os dois vierem, precisam concordar.
  - Valores: `valorHoras` (valor das horas do dia, como na folha) **ou** `valorHora` (cálculo automático `minutos/60 × valorHora`, arredondado em centavos); se os dois vierem, a divergência máxima é R$ 0,10. `adicional` (padrão `0`) soma ao total; `valor`/`total` opcional precisa bater com `valorHoras + adicional` (senão o item retorna erro).
  - `statusPagamento` (`Executado` | `Pendente`, **padrão `Pendente`** — folha normalmente fecha antes de pagar), `dataPagamento` (padrão: hoje quando `Executado`; `null` quando `Pendente`).
  - Opcionais: `eventoId`/`eventoCodigo`, `horaEntrada`/`horaSaida` (`HH:MM`), `numEventos`, `foiMotorista`, `observacoes`, `contaId`/`contaNome` e `formaPagamento` (validados e anotados em `observacoes`, como em pagamentos de monitores), `chaveIdempotencia` (por item ou do lote), `forcarDuplicado` (padrão `false`).
  - **Comprovante consolidado do lote:** `comprovanteBase64` (+ `comprovanteMimeType`/`comprovanteNomeArquivo`) ou arquivo multipart `comprovante`, com `codigoAutenticacao` do Pix. O arquivo sobe uma única vez e o mesmo comprovante/código é anexado a todos os dias criados — o mesmo código entre itens da folha **não** é tratado como duplicidade (é o pagamento consolidado). Se o código já existir fora desta folha (gasto ou outro pagamento), a chamada retorna `409`.
- **Resultado por item (sem tudo-ou-nada):** cada item retorna `criado`, `jaExistia`, `conflito` ou `erro`, sem derrubar os demais. Reenvio do mesmo monitor + `data` com os mesmos valores é idempotente (`jaExistia`, sem duplicar); mesmo monitor + `data` com valores diferentes vira `conflito` e **não sobrescreve** o lançamento existente (reenvie com `forcarDuplicado: true` apenas após confirmação, para um segundo lançamento no mesmo dia).
- **Resposta `201`** (se ao menos um item foi criado; senão `200`): `{ totalItens, criados, jaExistiam, conflitos, erros, totalLancado, resultados: [{ indice, status, jaExistia, lancamento?, erro? }] }`.
- Exemplo (diarista com adicional de evento entregue):
  ```json
  {
    "monitorNome": "Samuel Souza De Araujo",
    "statusPagamento": "Pendente",
    "itens": [
      { "data": "2026-12-16", "horasTrabalhadas": "7h59", "valorHoras": 115.31 },
      { "data": "2026-12-17", "horasTrabalhadas": "10h02", "valorHoras": 144.93, "adicional": 20 }
    ]
  }
  ```

#### `POST /api/muse/financeiro/recebimentos-eventos`
Lança recebimentos de clientes por evento, em lote (máx. 20 eventos, 24 parcelas por evento), com auditoria `CREATE` como `Muse (API)`. Escopo `finance:write`.
- **Modelo:** parcela **recebida** vira `Transaction` `REVENUE` vinculada ao evento, categoria `"Recebimento de evento"` e marcador `[recebimento-evento]` na descrição. Como os resumos já somam o preço contratado do evento, esse recebimento é **excluído da receita manual** nos resumos (Muse, `routes/finance.js` e Dashboard) para não duplicar; ele aparece à parte como `recebimentosEventosRealizados` no resumo do Muse. Parcela **pendente** vai para a tabela própria `EventReceivable` (previsão + forma prevista), fora da receita realizada — previsão nunca contamina relatório de receita por data.
- **Entrada (JSON):** `{ "eventos": [ { "eventoCodigo": "#1211", "parcelas": [ ... ] } ] }`, ou um evento só no corpo, ou `recebidos`/`pendentes` separados por evento. Campos do lote valem como padrão.
  - Parcela recebida: `{ "status": "recebido", "valor": 300, "data": "2026-12-10", "formaPagamento": "PIX", "contaNome": "Neon (Conta de Pagamentos)", "tipoParcela": "sinal", "codigoAutenticacao": "E2E...", "chaveIdempotencia": "..." }` — `formaPagamento` é obrigatória e validada (`PIX`, `Cartão de Crédito`, `Cartão de Débito`, `Dinheiro`, `Boleto`, `Transferência`); `data` padrão hoje; conta opcional validada.
  - Parcela pendente: `{ "status": "pendente", "valor": 700, "previsao": "2027-01-15", "formaPrevista": "Boleto", "contaPrevista": "...", "observacoes": "..." }` — `previsao` (`YYYY-MM-DD`) é obrigatória; forma/conta previstas opcionais e validadas.
  - Comprovante opcional do lote (`comprovanteBase64` ou multipart `comprovante`, até 15 MB) é anexado às parcelas recebidas criadas.
- **Validações:** evento precisa existir; valores > 0; recebido + pendente (existente + novo) não pode passar do contratado sem `"permitirAcimaContratado": true` explícito.
- **Anti-duplicidade/idempotência:** mesmo `codigoAutenticacao` ou `chaveIdempotencia` reenviado com os mesmos valores retorna `jaExistia` sem duplicar; com valores diferentes retorna `conflito` e não sobrescreve. Mesma parcela (evento + valor + data/previsão + forma) também é idempotente. `forcarDuplicado: true` só após confirmação.
- **Baixa de pendente:** parcela recebida nova com o mesmo valor de uma pendente existente baixa essa pendente (`EventReceivable.status = "Recebido"`) automaticamente, para o mesmo dinheiro não contar duas vezes.
- **Status derivado do evento:** após lançar, `signalReceived` e `paymentStatus` são atualizados de forma coerente (`Aguardando Sinal` / `Sinal Recebido` / `Pago Parcial` / `Quitado`), sem apagar `paymentDetails` manual e sem reabrir evento cancelado.
- **Resposta `201`** (se ao menos uma parcela foi criada; senão `200`): `{ totalEventos, parcelasCriadas, eventos: [{ indice, status, eventoCodigo, contratado, recebido, pendente, saldoSemParcela, sinal, sinalRecebido, statusPagamento, eventoAtualizado, resultados: [{ status, jaExistia, parcela?, erro? }] }] }` — erro de um evento não derruba os demais.
---

## 4. Códigos de Erro Comuns

- `400`: parâmetros inválidos, data/valor inválidos ou formato de arquivo não suportado.
- `401`: chave ausente, inválida ou enviada na URL.
- `403`: chave válida, mas sem o escopo exigido pela rota (`agenda:read`, `agenda:write`, `finance:read` ou `finance:write`).
- `404`: evento ou gasto não encontrado.
- `405`: método HTTP não permitido nesta rota.
- `409`: possível comprovante/gasto/pagamento de monitor/recebimento duplicado (use `forcarDuplicado: true` apenas após confirmação).
- `429`: limite de requisições excedido.
- `503`: `MUSE_API_KEY_HASH` não configurada na Railway (ou `GEMINI_API_KEY` ausente quando necessária).
