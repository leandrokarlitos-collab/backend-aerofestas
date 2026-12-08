# -*- coding: utf-8 -*-
"""
Gera o catálogo de produtos (brinquedos) da Aero Festas para o ChatGPT Product Feed
nos formatos Apache Parquet (produtos-aerofestas.parquet) e CSV (produtos-aerofestas.csv).
"""
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

BASE_URL = "https://aerofestaseeventos.com.br"

PRODUCTS = [
    {
        "item_id": "aero-01-multipark-castelo-medieval",
        "title": "Locação Multipark Castelo Medieval - Aero Festas",
        "description": "Parque inflável completo com torres medievais, obstáculos internos, escalada e escorregador integrado. Ideal para festas infantis, condomínios, escolas e eventos. Inclui montagem técnica e monitoria treinada.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/04-multipark-castelo-medieval-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "1800.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-02-touro-mecanico",
        "title": "Locação Touro Mecânico com Colchão Inflável - Aero Festas",
        "description": "Touro mecânico com colchão inflável amortecedor e níveis de velocidade ajustáveis pelo operador dedicado para crianças, jovens e adultos.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/01-touro-mecanico-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "1200.00 BRL",
        "category": "Radicais e Mecânicos"
    },
    {
        "item_id": "aero-03-toboga-toboshark",
        "title": "Locação Tobogã Inflável Toboshark - Aero Festas",
        "description": "Tobogã gigante com design cenográfico de tubarão que chama atenção de longe e garante descidas emocionantes em eventos escolares, condomínios e festas.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/02-toboga-toboshark-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "1400.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-04-high-jump-4-estacoes",
        "title": "Locação High Jump 4 Estações Simultâneas - Aero Festas",
        "description": "Estrutura de saltos acrobáticos com elásticos de segurança, cintos certificados e camas elásticas individuais para até 4 participantes simultâneos.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/03-high-jump-4-estacoes-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "2500.00 BRL",
        "category": "Radicais e Mecânicos"
    },
    {
        "item_id": "aero-05-multiplay-jardim-encantado",
        "title": "Locação Multiplay Jardim Encantado - Aero Festas",
        "description": "Circuito lúdico inflável com escorregador, túnel e obstáculos temáticos, perfeito para encantar o público infantil em aniversários, escolas e condomínios.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/05-multiplay-jardim-encantado-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "850.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-06-multipark-liga-da-justica",
        "title": "Locação Multipark Liga da Justiça - Aero Festas",
        "description": "Complexo inflável temático de super-heróis com ampla área de pulo, obstáculos, escalada e tobogãs duplos para festas e eventos de alto fluxo.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/01-multipark-liga-justica-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "1800.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-07-multipark-safari",
        "title": "Locação Multipark Safari - Aero Festas",
        "description": "Aventura na selva com animais cenográficos em 3D, escalada, escorregador e circuito interativo para várias crianças simultaneamente.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/02-multipark-safari-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "1600.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-08-multipark-castelo-park",
        "title": "Locação Multipark Castelo Park - Aero Festas",
        "description": "Estação de diversão completa em formato de castelo com múltiplos obstáculos, área de salto e tobogã inflável.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/03-multipark-castelo-park-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "1600.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-09-giro-radical",
        "title": "Locação Giro Radical Mecânico - Aero Festas",
        "description": "Desafio de reflexo e equilíbrio com hastes giratórias acolchoadas onde os participantes precisam pular ou abaixar no tempo certo.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/11-giro-radical-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "1400.00 BRL",
        "category": "Radicais e Mecânicos"
    },
    {
        "item_id": "aero-10-disco-play",
        "title": "Locação Disco Play Inflável Mecânico - Aero Festas",
        "description": "Atração mecânica coletiva com base 100% inflável onde a turma tenta se manter equilibrada enquanto o disco gira e balança com segurança.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/08-disco-play-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "1500.00 BRL",
        "category": "Radicais e Mecânicos"
    },
    {
        "item_id": "aero-11-futebol-de-sabao-10x5m",
        "title": "Locação Futebol de Sabão Quadra Inflável 10x5m - Aero Festas",
        "description": "Quadra inflável de alta resistência de 10 x 5 metros que pode ser operada a seco (Futebol Inflável) ou com água e espuma especial.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/09-futebol-sabao-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "950.00 BRL",
        "category": "Radicais e Esportivos"
    },
    {
        "item_id": "aero-12-alpinismo-inflavel",
        "title": "Locação Alpinismo Inflável 360° - Aero Festas",
        "description": "Montanha de escalada inflável com base amortecedora integrada para desafios esportivos e recreação segura em festas e escolas.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/04-alpinismo-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "850.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-13-muro-de-escalada",
        "title": "Locação Muro de Escalada Inflável - Aero Festas",
        "description": "Parede de escalada inflável com agarras anatômicas e colchão de proteção para disputas saudáveis em escolas, condomínios e eventos.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/10-muro-escalada-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "1200.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-14-toboga-splash",
        "title": "Locação Tobogã Toboágua Splash com Piscina - Aero Festas",
        "description": "Descida radical com chegada refrescante em piscina inflável, excelente para dias de calor, festas na piscina, chácaras e colônias de férias.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/19-toboga-splash-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "950.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-15-toboga-pool-party",
        "title": "Locação Tobogã Pool Party Tropical - Aero Festas",
        "description": "Tobogã inflável vibrante com temática tropical, ideal para festas solares, clubes, condomínios e aniversários ao ar livre.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/18-toboga-pool-party-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "750.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-16-combo-3-em-1-girafa",
        "title": "Locação Combo 3 em 1 Girafa Inflável - Aero Festas",
        "description": "Reúne pula-pula, escalada e escorregador em um único brinquedo super carismático com girafa cenográfica para festas infantis.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/06-combo-3-em-1-girafa-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "600.00 BRL",
        "category": "Combos e Infantis"
    },
    {
        "item_id": "aero-17-combo-3-em-1-super-baloes",
        "title": "Locação Combo 3 em 1 Super Balões - Aero Festas",
        "description": "Cores vibrantes que combinam com qualquer tema de aniversário, unindo área de pulo, obstáculos e escorregador em espaço otimizado.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/07-combo-3-em-1-super-baloes-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "600.00 BRL",
        "category": "Combos e Infantis"
    },
    {
        "item_id": "aero-18-combo-3-em-1-dino",
        "title": "Locação Combo 3 em 1 Dino Jurássico - Aero Festas",
        "description": "Aventura jurássica com dinossauro em destaque, área de salto protegida por redes laterais e escorregador integrado.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/06-combo-dino-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "600.00 BRL",
        "category": "Combos e Infantis"
    },
    {
        "item_id": "aero-19-pula-pula-bolinhas-foguetinho",
        "title": "Locação Pula-Pula com Bolinhas Foguetinho - Aero Festas",
        "description": "Combinação perfeita de castelinho inflável com piscina de bolinhas higienizadas integrada, ideal para crianças de 1 a 7 anos e espaços compactos.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/13-pula-pula-bolinhas-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "450.00 BRL",
        "category": "Combos e Infantis"
    },
    {
        "item_id": "aero-20-cama-elastica",
        "title": "Locação Cama Elástica Profissional - Aero Festas",
        "description": "Camas elásticas individuais, duplas ou de 4 módulos com proteção de molas reforçada, rede multicolorida e escadinha de acesso seguro.",
        "image_url": f"{BASE_URL}/propostas/maple-bear/img/toys/09-cama-dupla-2-unidades-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "350.00 BRL",
        "category": "Combos e Infantis"
    },
    {
        "item_id": "aero-21-guerra-de-cotonetes",
        "title": "Locação Guerra de Cotonetes Inflável - Aero Festas",
        "description": "Arena inflável com pedestais centrais, capacetes e hastes espumadas para duelos divertidos de equilíbrio entre amigos em festas e gincanas.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/16-guerra-cotonetes-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "550.00 BRL",
        "category": "Radicais e Esportivos"
    },
    {
        "item_id": "aero-22-tombo-legal",
        "title": "Locação Tombo Legal com Piscina de Bolinhas - Aero Festas",
        "description": "Acerte o alvo com a bolinha para desarmar o assento e derrubar o participante em uma piscina de bolinhas. Sucesso em quermesses e aniversários.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/17-tombo-legal-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "500.00 BRL",
        "category": "Radicais e Esportivos"
    },
    {
        "item_id": "aero-23-chute-ao-gol",
        "title": "Locação Chute ao Gol Inflável - Aero Festas",
        "description": "Trave inflável com alvos de pontuação para testar a mira de crianças e adultos em festas temáticas, escolas e eventos esportivos.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/11-chute-ao-gol-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "450.00 BRL",
        "category": "Radicais e Esportivos"
    },
    {
        "item_id": "aero-24-toboga-tradicional",
        "title": "Locação Tobogã Inflável Tradicional - Aero Festas",
        "description": "O clássico tobogã inflável colorido de grande altura, com degraus espumados e abas laterais de proteção para alta rotatividade de crianças.",
        "image_url": f"{BASE_URL}/propostas/disponiveis-20-06-2026/img/toys/05-toboga-tradicional-1200.webp",
        "url": f"{BASE_URL}/#brinquedos",
        "price": "650.00 BRL",
        "category": "Multiparks e Grandes Infláveis"
    },
    {
        "item_id": "aero-25-aero-jump",
        "title": "Locação Aero Jump Estrutura Modular 12x6m - Aero Festas",
        "description": "Circuito modular de dois níveis (12 x 6 x 4,5 metros) com saltos, passagens, rampas e descidas contínuas para até 25 crianças simultâneas.",
        "image_url": f"{BASE_URL}/propostas/mega-operacoes/img/toys/aero-jump-1200.webp",
        "url": f"{BASE_URL}/p/mega-operacoes",
        "price": "33280.00 BRL",
        "category": "Mega Operações"
    },
    {
        "item_id": "aero-26-megapark-jurassic-play",
        "title": "Locação MegaPark Jurassic Play (+40 mil bolinhas) - Aero Festas",
        "description": "Aventura jurássica imersiva de grande porte com mar de mais de 40 mil bolinhas, circuito de exploração, escorregadores e cenografia para shoppings e prefeituras.",
        "image_url": f"{BASE_URL}/propostas/mega-operacoes/img/toys/jurassic-play-v2-1200.webp",
        "url": f"{BASE_URL}/p/mega-operacoes",
        "price": "36580.00 BRL",
        "category": "Mega Operações"
    },
    {
        "item_id": "aero-27-megapark-girafa-gigi",
        "title": "Locação MegaPark Aventuras de Girafa Gigi (+40 mil bolinhas) - Aero Festas",
        "description": "Universo lúdico gigante com piscina de mais de 40 mil bolinhas, inflável central, escorregadores e cenografia exclusiva para grandes eventos.",
        "image_url": f"{BASE_URL}/propostas/mega-operacoes/img/toys/aventuras-girafa-gigi-1200.webp",
        "url": f"{BASE_URL}/p/mega-operacoes",
        "price": "37800.00 BRL",
        "category": "Mega Operações"
    },
    {
        "item_id": "aero-28-megapark-parque-do-lobinho",
        "title": "Locação MegaPark Parque do Lobinho - Aero Festas",
        "description": "Floresta de aventuras de grande porte com circuito elevado, torres, escorregadores e mar de bolinhas projetado sob medida para mais de 50 crianças simultâneas.",
        "image_url": f"{BASE_URL}/propostas/mega-operacoes/img/toys/parque-do-lobinho-v2-1200.webp",
        "url": f"{BASE_URL}/p/mega-operacoes",
        "price": "31850.00 BRL",
        "category": "Mega Operações"
    },
    {
        "item_id": "aero-29-pista-patinacao-no-gelo",
        "title": "Locação Pista de Patinação no Gelo para Temporadas - Aero Festas",
        "description": "Atração âncora completa para temporadas de Natal, prefeituras e shopping centers em todo o Brasil, com barreiras translúcidas, iluminação cênica, patins, kits de proteção e instrutores.",
        "image_url": f"{BASE_URL}/propostas/mega-operacoes/img/toys/patinacao-gelo-1200.webp",
        "url": f"{BASE_URL}/p/mega-operacoes",
        "price": "298200.00 BRL",
        "category": "Mega Operações"
    }
]

rows = []
for p in PRODUCTS:
    rows.append({
        "item_id": p["item_id"],
        "id": p["item_id"],
        "title": p["title"],
        "description": p["description"],
        "url": p["url"],
        "link": p["url"],
        "image_url": p["image_url"],
        "image_link": p["image_url"],
        "brand": "Aero Festas",
        "seller_name": "Aero Festas e Eventos",
        "availability": "in_stock",
        "condition": "new",
        "price": p["price"],
        "product_type": p["category"]
    })

df = pd.DataFrame(rows)

# 1. Salva o CSV (UTF-8) para fácil conferência visual e upload como texto
df.to_csv("produtos-aerofestas.csv", index=False, encoding="utf-8")

# 2. Salva o Parquet oficial com schema de strings explícito
schema = pa.schema([
    ("item_id", pa.string()),
    ("id", pa.string()),
    ("title", pa.string()),
    ("description", pa.string()),
    ("url", pa.string()),
    ("link", pa.string()),
    ("image_url", pa.string()),
    ("image_link", pa.string()),
    ("brand", pa.string()),
    ("seller_name", pa.string()),
    ("availability", pa.string()),
    ("condition", pa.string()),
    ("price", pa.string()),
    ("product_type", pa.string()),
])
table = pa.Table.from_pandas(df, schema=schema, preserve_index=False)
pq.write_table(table, "produtos-aerofestas.parquet", compression="SNAPPY")

print(f"Gerados com sucesso: {len(rows)} produtos em produtos-aerofestas.parquet e produtos-aerofestas.csv")
