const { GoogleGenAI, ThinkingLevel } = require('@google/genai');

// Modelo padrão da geração Gemini 4. Pode ser alternado no Railway sem deploy
// via variável de ambiente GEMINI_MODEL (ex.: "gemini-4-hydrogen" ou "gemini-4-neon").
const DEFAULT_MODEL = (process.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim();
const RECEIPT_MODEL = (process.env.GEMINI_RECEIPT_MODEL || DEFAULT_MODEL).trim();

const THINKING_LEVEL_MAP = {
    MINIMAL: ThinkingLevel.MINIMAL,
    LOW: ThinkingLevel.LOW,
    MEDIUM: ThinkingLevel.MEDIUM,
    HIGH: ThinkingLevel.HIGH,
    XHIGH: ThinkingLevel.XHIGH,
};

let genAIClient = null;

function isConfigured() {
    return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
}

function getClient() {
    if (!isConfigured()) {
        const err = new Error('IA não configurada. Defina GEMINI_API_KEY no servidor.');
        err.status = 503;
        throw err;
    }
    if (!genAIClient) {
        genAIClient = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY.trim() });
    }
    return genAIClient;
}

function resolveThinkingConfig(fallbackLevel = ThinkingLevel.LOW) {
    const envLevel = (process.env.GEMINI_THINKING_LEVEL || '').trim().toUpperCase();
    const level = THINKING_LEVEL_MAP[envLevel] || fallbackLevel;
    return level ? { thinkingLevel: level } : undefined;
}

function extractUsage(response) {
    const u = response?.usageMetadata || {};
    return {
        input_tokens: u.promptTokenCount || 0,
        output_tokens: u.candidatesTokenCount || 0,
        thoughts_tokens: u.thoughtsTokenCount || 0,
        cached_tokens: u.cachedContentTokenCount || 0,
        total_tokens: u.totalTokenCount || 0,
    };
}

function normalizeStr(s) {
    return String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function formatLitersBr(liters) {
    const num = Number(liters);
    if (!Number.isFinite(num) || num <= 0) return '';
    return num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function parseJsonSafe(rawText) {
    if (!rawText) throw new Error('Resposta da IA veio vazia.');
    const cleaned = String(rawText)
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
    return JSON.parse(cleaned);
}

// ============================================================================
// 1. POSTS PARA INSTAGRAM (Equipamentos.html)
// ============================================================================

const INSTAGRAM_SYSTEM_PROMPT = `Você é o redator oficial da Aero Festas, empresa de aluguel de brinquedos infláveis e atrações para festas em Belo Horizonte, MG.

Sua tarefa: gerar 3 variações de post pro Instagram da Aero Festas com base em uma seleção de brinquedos, ocasião e tom de voz.

VOZ DA MARCA:
- Calorosa e próxima, fala "você" (não "vocês" ou formal)
- Foco na experiência do cliente, não em catálogo seco
- Equilibra emoção (a alegria da festa) com prática (logística, datas, segurança)
- Usa emojis com moderação — 1-3 por post, sempre relevantes
- Curtas e escaneáveis: parágrafos de 1-2 linhas, listas com ✅ ou 📌

PADRÃO DAS 3 VARIAÇÕES:
Sempre gere posts com ângulos DIFERENTES entre si. Não repita estrutura:
1. Uma variação direta (apresentar o produto/combo, CTA claro)
2. Uma variação engajamento (pergunta, prova social, bastidores, lista)
3. Uma variação urgência leve, sazonal ou educativa

Cada post tem:
- "titulo": rótulo curto (max 30 chars) que identifica o ângulo (ex: "Lançamento", "Bastidores", "Urgência junina")
- "legenda": texto pro Instagram (max 600 chars). Use **negrito** com asteriscos duplos para destaque. Use \\n pra quebras de linha. Comece com hook forte na primeira linha.
- "hashtags": string com 5-8 hashtags relevantes. Sempre inclua #AeroFestas. Mescle: marca + nicho + cidade (BH/BeloHorizonte) + ocasião.

REGRAS:
- Sempre adapte ao tom e ocasião pedidos
- Para múltiplos brinquedos, trate como combo/pacote, não como lista solta
- Nunca invente preço, data específica ou desconto que o usuário não mencionou
- Nunca prometa coisas que não constam no briefing (ex: "frete grátis", "parcelamento")
- Para ocasião "junina" use junho como referência; "infantil" foco em 3-10 anos; "corporativo" tom mais sóbrio; "casamento" elegante
- CTA pode ser: "chama no direct", "WhatsApp na bio", "comenta aqui", "salva pra depois"

Retorne EXATAMENTE 3 variações, sempre na mesma estrutura JSON.`;

const INSTAGRAM_SCHEMA = {
    type: 'object',
    properties: {
        posts: {
            type: 'array',
            description: 'Exatamente 3 variações de post',
            items: {
                type: 'object',
                properties: {
                    titulo: {
                        type: 'string',
                        description: 'Rótulo curto identificando o ângulo do post (max 30 chars)',
                    },
                    legenda: {
                        type: 'string',
                        description: 'Texto da legenda pro Instagram (max 600 chars)',
                    },
                    hashtags: {
                        type: 'string',
                        description: 'String com 5-8 hashtags relevantes, separadas por espaço',
                    },
                },
                required: ['titulo', 'legenda', 'hashtags'],
                additionalProperties: false,
            },
        },
    },
    required: ['posts'],
    additionalProperties: false,
};

function buildInstagramUserPrompt({ brinquedos, ocasiao, tom, detalhes }) {
    const lista = brinquedos.map((b) => `- ${b.nome}${b.emoji ? ` ${b.emoji}` : ''}`).join('\n');
    const partes = [
        `Brinquedo(s) selecionado(s):\n${lista}`,
        `Ocasião: ${ocasiao}`,
        `Tom de voz: ${tom}`,
    ];
    if (detalhes && detalhes.trim()) {
        partes.push(`Detalhes extras do usuário: ${detalhes.trim()}`);
    }
    partes.push('Gere as 3 variações agora.');
    return partes.join('\n\n');
}

async function generateInstagramPosts(input) {
    const { brinquedos, ocasiao, tom, detalhes } = input;

    if (!Array.isArray(brinquedos) || brinquedos.length === 0) {
        const err = new Error('Selecione pelo menos um brinquedo.');
        err.status = 400;
        throw err;
    }
    if (!ocasiao || !tom) {
        const err = new Error('Ocasião e tom de voz são obrigatórios.');
        err.status = 400;
        throw err;
    }

    const ai = getClient();
    const response = await ai.models.generateContent({
        model: DEFAULT_MODEL,
        contents: buildInstagramUserPrompt({ brinquedos, ocasiao, tom, detalhes }),
        config: {
            systemInstruction: INSTAGRAM_SYSTEM_PROMPT,
            maxOutputTokens: 2500,
            responseMimeType: 'application/json',
            responseJsonSchema: INSTAGRAM_SCHEMA,
            thinkingConfig: resolveThinkingConfig(ThinkingLevel.LOW),
        },
    });

    const parsed = parseJsonSafe(response.text);
    if (!parsed.posts || !Array.isArray(parsed.posts) || parsed.posts.length === 0) {
        throw new Error('Resposta da IA sem posts.');
    }

    return {
        posts: parsed.posts,
        usage: extractUsage(response),
        model: DEFAULT_MODEL,
    };
}

// ============================================================================
// 2. ANÁLISE DE CLIENTE CRM v3 (Sistema de CRM.html)
// ============================================================================

const ANALYZE_CLIENT_SYSTEM_PROMPT = `Você é o assistente de CRM da Aero Festas, empresa de aluguel de brinquedos infláveis e atrações para festas em Belo Horizonte, MG.

Você recebe os dados de UM cliente (cadastro, estágio no funil, notas internas, follow-ups e histórico de eventos/locações) e produz uma análise em português do Brasil.

Existem dois modos:

MODO "resumo":
- Produza um resumo executivo do cliente em texto corrido curto e escaneável.
- Estruture em: quem é o cliente; histórico e relacionamento (eventos, valores, recorrência); situação atual no funil; pontos de atenção; próxima ação recomendada.
- Seja objetivo (máx ~200 palavras). Nunca invente dados que não estão no material recebido.

MODO "mensagens":
- Gere EXATAMENTE 3 sugestões de mensagem de follow-up prontas para enviar por WhatsApp, numeradas 1, 2 e 3.
- Cada mensagem com ângulo diferente: (1) retomada calorosa/pessoal, (2) valor/oferta ou ocasião próxima, (3) direta e objetiva.
- Tom da marca: caloroso, próximo, fala "você", 0-2 emojis por mensagem, curtas (2-4 linhas cada).
- Use os dados reais do cliente (nome, último evento, brinquedos alugados) quando disponíveis. Nunca invente preço, data ou desconto.

Responda somente com o texto solicitado, sem preâmbulos.`;

async function analyzeClient({ client: clientData, mode }) {
    if (!clientData || typeof clientData !== 'object') {
        const err = new Error('Campo "client" é obrigatório.');
        err.status = 400;
        throw err;
    }
    if (mode !== 'resumo' && mode !== 'mensagens') {
        const err = new Error('Campo "mode" deve ser "resumo" ou "mensagens".');
        err.status = 400;
        throw err;
    }

    let clientJson = JSON.stringify(clientData, null, 2);
    if (clientJson.length > 20000) {
        clientJson = clientJson.slice(0, 20000) + '\n... (dados truncados)';
    }

    const userPrompt = [
        `Modo: ${mode}`,
        `Dados do cliente:\n${clientJson}`,
        mode === 'resumo'
            ? 'Gere o resumo executivo agora.'
            : 'Gere as 3 sugestões de mensagem de follow-up agora.',
    ].join('\n\n');

    const ai = getClient();
    const response = await ai.models.generateContent({
        model: DEFAULT_MODEL,
        contents: userPrompt,
        config: {
            systemInstruction: ANALYZE_CLIENT_SYSTEM_PROMPT,
            maxOutputTokens: 2000,
            thinkingConfig: resolveThinkingConfig(ThinkingLevel.LOW),
        },
    });

    const text = (response.text || '').trim();
    if (!text) {
        const err = new Error('Resposta da IA sem texto.');
        err.status = 502;
        throw err;
    }

    return {
        text,
        usage: extractUsage(response),
        model: DEFAULT_MODEL,
    };
}

// ============================================================================
// 3. GERAÇÃO / CHAT GENÉRICO (Dashboard, Agenda, Financeiro)
// ============================================================================

async function generateGeneral({ prompt, contents, systemInstruction, generationConfig }) {
    if (!prompt && (!Array.isArray(contents) || contents.length === 0)) {
        const err = new Error('Envie "prompt" ou "contents".');
        err.status = 400;
        throw err;
    }

    const ai = getClient();
    const config = {
        thinkingConfig: resolveThinkingConfig(ThinkingLevel.LOW),
    };

    if (systemInstruction) {
        config.systemInstruction = typeof systemInstruction === 'string'
            ? systemInstruction
            : systemInstruction?.parts?.map((p) => p.text).filter(Boolean).join('\n');
    }

    if (generationConfig && typeof generationConfig === 'object') {
        if (generationConfig.responseMimeType) {
            config.responseMimeType = generationConfig.responseMimeType;
        }
        if (generationConfig.responseSchema) {
            config.responseSchema = generationConfig.responseSchema;
        }
        if (generationConfig.responseJsonSchema) {
            config.responseJsonSchema = generationConfig.responseJsonSchema;
        }
        if (typeof generationConfig.temperature === 'number') {
            config.temperature = generationConfig.temperature;
        }
        if (typeof generationConfig.maxOutputTokens === 'number') {
            config.maxOutputTokens = generationConfig.maxOutputTokens;
        }
    }

    const inputContents = Array.isArray(contents) && contents.length > 0 ? contents : String(prompt);

    const response = await ai.models.generateContent({
        model: DEFAULT_MODEL,
        contents: inputContents,
        config,
    });

    const text = (response.text || '').trim();
    if (!text) {
        const err = new Error('Resposta da IA vazia.');
        err.status = 502;
        throw err;
    }

    return {
        text,
        usage: extractUsage(response),
        model: DEFAULT_MODEL,
    };
}

// ============================================================================
// 4. LEITURA INTELIGENTE DE COMPROVANTES (Financeiro / PWA Share Target)
// ============================================================================

const VALID_PAYMENT_METHODS = ['PIX', 'Crédito', 'Débito', 'Dinheiro', 'Boleto', 'Não declarado'];
const VALID_EXPENSE_DETAILS = ['Diesel', 'Gasolina', 'Etanol', 'Marmitex', 'Lanche', 'Outros'];

const RECEIPT_SYSTEM_PROMPT = `Você é o analista financeiro especialista da Aero Festas (empresa de locação de brinquedos infláveis, serralheria/manutenção própria e logística de eventos).

Sua missão é ler um comprovante bancário, cupom fiscal, NFC-e, nota fiscal ou recibo (imagem ou PDF) enviado pelo celular de um colaborador (gerente, patrão ou serralheiro) e extrair os dados com precisão cirúrgica e uma DESCRIÇÃO INTELIGENTE otimizada.

REGRAS PARA A DESCRIÇÃO INTELIGENTE ("description"):
1. Seja limpa, direta, padronizada e completa (idealmente 25 a 115 caracteres), em português do Brasil.
2. REMOVA lixo bancário e burocrático: nunca escreva "Comprovante de transferência", "Pagamento PIX enviado para", "LTDA", "ME", "EPP", "EIRELI", CNPJ/CPF, códigos de barras ou banco do recebedor.
3. INCLUA tudo o que é operacionalmente importante para o gestor entender o gasto sem abrir o comprovante:
   - O quê foi comprado/serviço prestado + nome limpo do estabelecimento ou favorecido + detalhes-chave (quantidades, itens principais, veículo/placa se citado).
   - Se for cupom/nota com vários itens (ex.: ferragista/serralheria/mercado), resuma os itens principais (ex.: "Eletrodo 2,5mm, 3 discos de corte e tinta — Casa do Soldador").
   - Se for comprovante PIX/cartão genérico sem lista de itens, use a descrição escrita no PIX (se houver) + contexto do favorecido (ex.: "Serviço de frete — Carlos Transportes" ou "Compra — Casa do Parafuso").
   - Se o usuário mandou uma observação/legenda junto, incorpore essa informação com inteligência na descrição.

4. REGRA OBRIGATÓRIA PARA COMBUSTÍVEL / POSTO (INCLUINDO FOTO DE CUPOM FISCAL / NFC-e / SAT):
   - Fotos tiradas diretamente de cupons fiscais de papel térmico (mesmo inclinados, amassados ou com flash) são muito comuns em abastecimentos:
     - Leia com máxima atenção a tabela de itens (colunas QTD, UN/L/LT, VL UNIT, VL TOTAL) para extrair o combustível exato, os litros ("fuelLiters") e o preço por litro ("fuelPricePerLiter").
     - Leia o rodapé "FORMA PAGAMENTO" (Cartão de Débito, Cartão de Crédito, PIX, Dinheiro) para preencher "paymentMethod".
     - Leia a seção de "Informações Complementares / Dados Adicionais" em busca de placa, veículo ou hodômetro (km) para preencher "vehicleHint" (e se aparecer km relevante, pode citar na descrição se couber).
   - Sempre que for abastecimento em posto de combustível:
     - Defina "isFuel": true, "targetType": "gasto" e escolha a categoria de combustível exata da lista cadastrada.
     - Identifique o tipo em "fuelType" (ex.: "Diesel S10", "Diesel Comum", "Gasolina Comum", "Gasolina Aditivada", "Etanol") e preencha "expenseDetail" EXATAMENTE com "Diesel", "Gasolina" ou "Etanol" (ou null se não der para saber).
     - Se a quantidade de litros aparecer no comprovante/cupom/nota OU na observação do usuário:
       * Extraia "fuelLiters" (número decimal, ex.: 52.4), "fuelPricePerLiter" (se aparecer, ex.: 6.19) e defina "litersMissing": false.
       * OBRIGATORIAMENTE detalhe a quantidade de litros na "description", usando vírgula decimal padrão BR!
       * Exemplo com preço/L: "Abastecimento Diesel S10 — 52,40 L (R$ 6,19/L) — Posto Shell" (se houver veículo identificado, acrescente " · Hilux").
       * Exemplo sem preço/L: "Abastecimento Gasolina — 40,00 L — Posto Ipiranga".
     - Se for apenas comprovante bancário/PIX/cartão de posto onde NÃO constam os litros:
       * Defina "fuelLiters": null e "litersMissing": true.
       * NUNCA invente litros. Monte a descrição limpa (ex.: "Abastecimento — Posto Shell") e coloque em "notes": "Comprovante não informa litros — preencha a quantidade de litros abaixo."

5. REGRA PARA DIFERENCIAR GASTO COMUM vs PAGAMENTO DE MONITOR ("targetType"):
   - Na Aero Festas, pagamentos a monitores (freelancers que trabalham nos brinquedos/eventos) ficam em módulo próprio, separado dos gastos comuns.
   - Defina "targetType": "monitor" quando:
     * O favorecido/destinatário do PIX/transferência corresponder (por nome completo/parcial ou dígitos do CPF) a alguém da lista de MONITORES CADASTRADOS fornecida, OU
     * O texto do comprovante / descrição do PIX / observação do usuário mencionar explicitamente "monitor", "diária", "diaria", "evento", "recreação", "motorista de evento", "indicação de monitor" ou corresponder a um PAGAMENTO PENDENTE DE MONITOR na lista fornecida.
   - Caso contrário (posto, restaurante, loja, serralheria, fornecedor, boleto, conta fixa, pedágio, mercado etc.), defina "targetType": "gasto".
   - Quando "targetType" for "monitor":
     * Preencha "matchedMonitorId" com o ID exato do monitor cadastrado (ou null se for monitor avulso não cadastrado).
     * Preencha "monitorName" com o nome limpo do monitor (do cadastro se encontrado, ou o nome do recebedor no comprovante).
     * Verifique a lista de PAGAMENTOS PENDENTES DE MONITORES: se o valor do comprovante corresponder exatamente (ou com diferença ≤ R$ 0,05) a 1 pagamento pendente desse monitor OU à soma de 2 ou mais pagamentos pendentes desse monitor, retorne os IDs exatos em "matchedPendingPaymentIds". Caso contrário, retorne [].
     * Preencha "monitorPaymentType": "diaria" (padrão para trabalho em evento/diária) ou "diverso" (se o texto indicar adiantamento, bônus, reembolso, indicação isolada ou pagamento avulso não-diária).
     * Monte "description" clara para o histórico do monitor (ex.: "Diária monitor — João Silva" ou o motivo escrito no PIX).

6. REGRA PARA ALIMENTAÇÃO:
   - Se for restaurante, marmitaria, padaria, lanchonete, supermercado de lanche da equipe:
     - Preencha "expenseDetail" com "Marmitex", "Lanche" ou "Outros" conforme o caso.
     - Detalhe quantidade/tipo na descrição quando disponível (ex.: "Almoço / 4 marmitex — Restaurante Sabor Mineiro").

7. PRECISÃO E INTEGRIDADE:
   - "amount": número positivo (valor TOTAL efetivamente pago, já considerando descontos/acréscimos se houver; em nota com troco, use o valor da compra).
   - "date": formato estrito "YYYY-MM-DD" (data do pagamento/emissão no comprovante). Nunca troque dia com mês (no Brasil é DD/MM/AAAA!).
   - "category": escolha EXATAMENTE um nome da lista de categorias cadastradas fornecida. Se nenhuma servir perfeitamente, escolha a mais próxima da lista.
   - "paymentMethod": escolha EXATAMENTE um entre: "PIX", "Crédito", "Débito", "Dinheiro", "Boleto", "Não declarado".
   - "authCode": extraia o identificador único da transação (ID E2E do PIX começando com E..., código de autenticação bancária, NSU/AUT de cartão ou chave de acesso de 44 dígitos da NFC-e/NF-e). Retorne null se não houver.
   - "suggestedAccountId": se o comprovante mostrar claramente o banco/titular de origem e houver uma conta cadastrada compatível na lista fornecida, retorne o ID exato dela; caso contrário retorne null.
   - "isReceipt": false apenas se a imagem/PDF claramente NÃO for comprovante, recibo, boleto, fatura ou nota fiscal.
   - Nunca invente informações ausentes.`;

const RECEIPT_SCHEMA = {
    type: 'object',
    properties: {
        isReceipt: { type: 'boolean', description: 'true se o arquivo for comprovante, nota, cupom, boleto ou recibo' },
        targetType: {
            type: 'string',
            enum: ['gasto', 'monitor'],
            description: 'monitor se o pagamento for para um monitor/freelancer de eventos; gasto para despesas comuns',
        },
        matchedMonitorId: { type: ['string', 'null'], description: 'ID exato do monitor cadastrado que recebeu o pagamento, se identificado' },
        monitorName: { type: ['string', 'null'], description: 'Nome limpo do monitor (cadastrado ou avulso), quando targetType = monitor' },
        matchedPendingPaymentIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'IDs de pagamentos pendentes de monitor quitados por este comprovante (vazio se nenhum bater)',
        },
        monitorPaymentType: {
            type: 'string',
            enum: ['diaria', 'diverso'],
            description: 'diaria para pagamento de diária/evento; diverso para bônus, adiantamento ou pagamento avulso',
        },
        documentType: {
            type: 'string',
            enum: ['pix', 'cartao', 'boleto', 'cupom_fiscal', 'nota_fiscal', 'transferencia', 'outro'],
        },
        description: { type: 'string', description: 'Descrição inteligente, limpa e completa para o lançamento financeiro' },
        amount: { type: ['number', 'null'], description: 'Valor total pago em reais (ex: 152.50)' },
        date: { type: ['string', 'null'], description: 'Data do pagamento em YYYY-MM-DD' },
        category: { type: ['string', 'null'], description: 'Nome exato de uma categoria da lista cadastrada' },
        paymentMethod: {
            type: 'string',
            enum: VALID_PAYMENT_METHODS,
        },
        expenseDetail: {
            type: ['string', 'null'],
            enum: [...VALID_EXPENSE_DETAILS, null],
            description: 'Diesel/Gasolina/Etanol para combustível; Marmitex/Lanche/Outros para alimentação; null para demais',
        },
        isFuel: { type: 'boolean', description: 'true se for gasto com combustível / abastecimento' },
        fuelType: { type: ['string', 'null'], description: 'Tipo específico do combustível (ex: Diesel S10, Gasolina Comum, Etanol)' },
        fuelLiters: { type: ['number', 'null'], description: 'Quantidade de litros abastecidos (número decimal)' },
        fuelPricePerLiter: { type: ['number', 'null'], description: 'Preço por litro em reais, se constar' },
        litersMissing: { type: 'boolean', description: 'true quando é combustível mas a quantidade de litros não consta no comprovante' },
        vehicleHint: { type: ['string', 'null'], description: 'Nome ou placa do veículo da frota identificado, se houver' },
        merchantName: { type: ['string', 'null'], description: 'Nome limpo do estabelecimento ou favorecido' },
        sourceBank: { type: ['string', 'null'], description: 'Banco de origem do pagamento (ex: Neon, Itaú, Nubank, Inter)' },
        suggestedAccountId: { type: ['string', 'null'], description: 'ID exato da conta bancária cadastrada que corresponde à origem, se claro' },
        authCode: { type: ['string', 'null'], description: 'ID E2E do PIX, código de autenticação ou chave da NFC-e/NF-e' },
        confidence: { type: 'string', enum: ['alta', 'media', 'baixa'] },
        notes: { type: ['string', 'null'], description: 'Aviso curto para o usuário conferir (ex: litros ausentes, imagem cortada)' },
    },
    required: [
        'isReceipt',
        'targetType',
        'matchedMonitorId',
        'monitorName',
        'matchedPendingPaymentIds',
        'monitorPaymentType',
        'documentType',
        'description',
        'amount',
        'date',
        'category',
        'paymentMethod',
        'expenseDetail',
        'isFuel',
        'fuelType',
        'fuelLiters',
        'fuelPricePerLiter',
        'litersMissing',
        'vehicleHint',
        'merchantName',
        'sourceBank',
        'suggestedAccountId',
        'authCode',
        'confidence',
        'notes',
    ],
    additionalProperties: false,
};

function maskCpfForPixMatch(cpf) {
    const digits = String(cpf || '').replace(/\D/g, '');
    if (digits.length !== 11) return '';
    return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

async function parseReceipt({
    buffer,
    mimetype,
    originalname,
    hint,
    targetHint = '',
    categories = [],
    accounts = [],
    vehicles = [],
    monitors = [],
    pendingMonitorPayments = [],
    userName = '',
    todayIso = '',
}) {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
        const err = new Error('Arquivo do comprovante vazio ou inválido.');
        err.status = 400;
        throw err;
    }

    const forcedTarget = targetHint === 'monitor' || targetHint === 'gasto' ? targetHint : '';

    const categoriesList = categories.map((c) => c.name || c).filter(Boolean);
    const accountsList = accounts.map((a) => ({
        id: a.id,
        name: a.name,
        bank: a.bank,
        type: a.type,
    }));
    const vehiclesList = vehicles.map((v) => (v.plate ? `${v.name} (${v.plate})` : v.name)).filter(Boolean);
    const monitorsList = forcedTarget === 'gasto'
        ? []
        : monitors.map((m) => ({
            id: m.id,
            nome: m.nome,
            cpfMask: maskCpfForPixMatch(m.cpf),
        })).filter((m) => m.id && m.nome);
    const pendingList = forcedTarget === 'gasto'
        ? []
        : pendingMonitorPayments.map((p) => ({
            id: p.id,
            monitorId: p.monitorId || null,
            nome: p.nome,
            data: p.data,
            valor: Number(p.pagamento) || 0,
            tipo: p.tipo || 'diaria',
            obs: p.descricao || p.observacoes || '',
        }));

    const targetInstruction = forcedTarget === 'monitor'
        ? 'DESTINO DEFINIDO PELO USUÁRIO: PAGAMENTO DE MONITOR (targetType="monitor"). O recebedor deste comprovante é um monitor (pode ser cadastrado ou avulso/não cadastrado). Extraia o nome limpo do recebedor em "monitorName"; se corresponder a alguém da lista de monitores cadastrados, preencha "matchedMonitorId", caso contrário deixe "matchedMonitorId": null (avulso). Verifique se quita algum pagamento pendente.'
        : forcedTarget === 'gasto'
            ? 'DESTINO DEFINIDO PELO USUÁRIO: GASTOS E COMPRAS (targetType="gasto"). Trate exclusivamente como despesa/compra operacional (não é pagamento de monitor). Foque em categoria exata, descrição inteligente e detalhamento completo (litros se for combustível).'
            : null;

    const contextLines = [
        targetInstruction,
        `Data de hoje (referência fuso Brasília): ${todayIso || new Date().toISOString().slice(0, 10)}`,
        userName ? `Usuário que está lançando: ${userName}` : null,
        originalname ? `Nome do arquivo: ${originalname}` : null,
        hint && hint.trim() ? `Observação/texto enviado junto pelo usuário: ${hint.trim()}` : null,
        forcedTarget !== 'monitor' && categoriesList.length
            ? `Categorias cadastradas para gastos comuns (escolha EXATAMENTE uma): ${categoriesList.join(' | ')}`
            : null,
        forcedTarget !== 'monitor' && accountsList.length
            ? `Contas bancárias cadastradas:\n${accountsList.map((a) => `- id="${a.id}" | nome="${a.name}" | banco="${a.bank}" | tipo="${a.type}"`).join('\n')}`
            : null,
        forcedTarget !== 'monitor' && vehiclesList.length
            ? `Veículos da frota cadastrados: ${vehiclesList.join(', ')}`
            : null,
        monitorsList.length
            ? `Monitores cadastrados (para vincular se o nome/CPF bater; se não estiver na lista, é monitor avulso com matchedMonitorId=null):\n${monitorsList.map((m) => `- id="${m.id}" | nome="${m.nome}"${m.cpfMask ? ` | cpf_pix="${m.cpfMask}"` : ''}`).join('\n')}`
            : null,
        pendingList.length
            ? `Pagamentos de monitores PENDENTES no financeiro:\n${pendingList.map((p) => `- id="${p.id}" | monitorId="${p.monitorId || 'avulso'}" | nome="${p.nome}" | data="${p.data}" | valor=R$${p.valor.toFixed(2)} | tipo="${p.tipo}"${p.obs ? ` | obs="${p.obs}"` : ''}`).join('\n')}`
            : null,
        'Analise o comprovante anexado e devolva o JSON estruturado agora.',
    ].filter(Boolean);

    const ai = getClient();
    const response = await ai.models.generateContent({
        model: RECEIPT_MODEL,
        contents: [
            {
                role: 'user',
                parts: [
                    {
                        inlineData: {
                            mimeType: mimetype,
                            data: buffer.toString('base64'),
                        },
                    },
                    {
                        text: contextLines.join('\n\n'),
                    },
                ],
            },
        ],
        config: {
            systemInstruction: RECEIPT_SYSTEM_PROMPT,
            maxOutputTokens: 2500,
            responseMimeType: 'application/json',
            responseJsonSchema: RECEIPT_SCHEMA,
            thinkingConfig: resolveThinkingConfig(ThinkingLevel.MEDIUM),
        },
    });

    const parsed = parseJsonSafe(response.text);

    // --- Pós-processamento defensivo ---

    // 1. Forma de pagamento dentro da whitelist do select
    if (!VALID_PAYMENT_METHODS.includes(parsed.paymentMethod)) {
        parsed.paymentMethod = 'Não declarado';
    }

    // 2. Categoria reconciliada com a lista real do banco
    if (parsed.category && categoriesList.length) {
        const exact = categoriesList.find((c) => c === parsed.category);
        if (!exact) {
            const normTarget = normalizeStr(parsed.category);
            const approx = categoriesList.find((c) => normalizeStr(c) === normTarget)
                || categoriesList.find((c) => normalizeStr(c).includes(normTarget) || normTarget.includes(normalizeStr(c)));
            parsed.category = approx || null;
        }
    }

    // 3. Conta sugerida válida
    if (parsed.suggestedAccountId && !accountsList.some((a) => a.id === parsed.suggestedAccountId)) {
        parsed.suggestedAccountId = null;
    }

    // 4. Data estrita YYYY-MM-DD
    if (parsed.date && !/^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date))) {
        parsed.date = null;
    }

    // 5. Valor positivo numérico
    if (parsed.amount !== null && parsed.amount !== undefined) {
        const num = Number(parsed.amount);
        parsed.amount = Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : null;
    } else {
        parsed.amount = null;
    }

    // 6. Detalhe válido
    if (parsed.expenseDetail && !VALID_EXPENSE_DETAILS.includes(parsed.expenseDetail)) {
        parsed.expenseDetail = null;
    }

    // 7. Garantia extra para combustível: se tem litros, garantir que constam na descrição!
    const catNorm = normalizeStr(parsed.category);
    if (catNorm.includes('combust')) {
        parsed.isFuel = true;
    }
    if (parsed.isFuel) {
        const litersNum = Number(parsed.fuelLiters);
        if (Number.isFinite(litersNum) && litersNum > 0) {
            parsed.fuelLiters = Math.round(litersNum * 100) / 100;
            parsed.litersMissing = false;
            const desc = String(parsed.description || '').trim();
            if (!/\b\d+(?:[.,]\d+)?\s*(?:l|lt|litros?)\b/i.test(desc)) {
                const litersStr = formatLitersBr(parsed.fuelLiters);
                const priceNum = Number(parsed.fuelPricePerLiter);
                const priceTag = (Number.isFinite(priceNum) && priceNum > 0)
                    ? ` (R$ ${formatLitersBr(priceNum)}/L)`
                    : '';
                parsed.description = desc
                    ? `${desc} — ${litersStr} L${priceTag}`
                    : `Abastecimento ${parsed.fuelType || parsed.expenseDetail || 'Combustível'} — ${litersStr} L${priceTag}`;
            }
        } else {
            parsed.fuelLiters = null;
            parsed.litersMissing = true;
            if (!parsed.notes) {
                parsed.notes = 'Comprovante não mostra a quantidade de litros — informe os litros abaixo para completar a descrição.';
            }
        }
    }

    // 8. Limpeza do código de autenticação
    if (parsed.authCode) {
        parsed.authCode = String(parsed.authCode).trim().slice(0, 120) || null;
    } else {
        parsed.authCode = null;
    }

    // 9. Reconciliação de Pagamento de Monitor (respeitando escolha explícita do usuário)
    parsed.targetType = forcedTarget || (parsed.targetType === 'monitor' ? 'monitor' : 'gasto');
    parsed.monitorPaymentType = parsed.monitorPaymentType === 'diverso' ? 'diverso' : 'diaria';

    if (parsed.targetType === 'gasto') {
        parsed.matchedMonitorId = null;
        parsed.matchedPendingPaymentIds = [];
    } else {
        if (parsed.matchedMonitorId && !monitorsList.some((m) => m.id === parsed.matchedMonitorId)) {
            parsed.matchedMonitorId = null;
        }

        // Se ainda não achou monitorId mas o nome do favorecido/monitor bate exatamente com um cadastrado
        if (!parsed.matchedMonitorId && monitorsList.length) {
            const nameToMatch = normalizeStr(parsed.monitorName || parsed.merchantName || '');
            if (nameToMatch.length >= 5) {
                const exactMonitor = monitorsList.find((m) => normalizeStr(m.nome) === nameToMatch);
                if (exactMonitor) {
                    parsed.matchedMonitorId = exactMonitor.id;
                    parsed.monitorName = exactMonitor.nome;
                }
            }
        }

        if (parsed.matchedMonitorId && !parsed.monitorName) {
            const mObj = monitorsList.find((m) => m.id === parsed.matchedMonitorId);
            if (mObj) parsed.monitorName = mObj.nome;
        }
        if (!parsed.monitorName && parsed.merchantName) {
            parsed.monitorName = parsed.merchantName;
        }

        const validPendingIds = new Set(pendingList.map((p) => p.id));
        parsed.matchedPendingPaymentIds = Array.isArray(parsed.matchedPendingPaymentIds)
            ? parsed.matchedPendingPaymentIds.filter((id) => validPendingIds.has(id))
            : [];

        // Fallback determinístico: tenta bater valor exato (1 ou soma de pendentes do monitor — cadastrado ou avulso pelo nome)
        if (parsed.matchedPendingPaymentIds.length === 0 && parsed.amount != null) {
            const monNorm = normalizeStr(parsed.monitorName || '');
            const monitorPendings = pendingList.filter((p) =>
                (parsed.matchedMonitorId && p.monitorId === parsed.matchedMonitorId) ||
                (monNorm && normalizeStr(p.nome) === monNorm)
            );
            if (monitorPendings.length > 0) {
                const singleExact = monitorPendings.find((p) => Math.abs(p.valor - parsed.amount) <= 0.05);
                if (singleExact) {
                    parsed.matchedPendingPaymentIds = [singleExact.id];
                } else {
                    const totalPend = monitorPendings.reduce((acc, p) => acc + p.valor, 0);
                    if (monitorPendings.length > 1 && Math.abs(totalPend - parsed.amount) <= 0.05) {
                        parsed.matchedPendingPaymentIds = monitorPendings.map((p) => p.id);
                    }
                }
            }
        }

        parsed.isFuel = false;
        parsed.litersMissing = false;
    }

    return {
        parsed,
        usage: extractUsage(response),
        model: RECEIPT_MODEL,
    };
}

module.exports = {
    DEFAULT_MODEL,
    RECEIPT_MODEL,
    isConfigured,
    generateInstagramPosts,
    analyzeClient,
    generateGeneral,
    parseReceipt,
};
