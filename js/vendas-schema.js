/* =========================================================
   EVER Routing System - Roteirização Vendas
   Column schemas for the 3 import tabs (Pontos de Venda,
   Rota, Colaborador) and the small generic parsing helpers
   they need. This module is self-contained on purpose — it
   does not reuse js/schema.js — so this whole feature stays
   independent from the operational tool.
   ========================================================= */

var VENDAS_MACRO_KEYS = ["MG CO", "N", "NE", "RJ ES", "SPC", "SPI", "SUL"];
var VENDAS_UNMAPPED_MACRO = "Não Mapeado";
var VENDAS_CLUSTER_KEYS = ["A+", "A", "B", "C", "D"];

/* Perfil da loja (não do colaborador — a vaga que atende aquela loja pode
   estar em aberto): Agentes são atendidas via VT (vale-transporte/
   transporte público), Hunter via KM (veículo próprio) — ver
   js/mobilidade.js, onde o modal VT/Motorizado do setor decide o cálculo de
   custo equivalente. */
var VENDAS_PERFIL_KEYS = ["Agentes", "Hunter"];

/* Default das 2 "escalas 5x2 (2 folgas)" pedidas pelo usuário: mesma carga
   (4 dias cheios + 1 dia curto), só alternando qual dia é a folga e qual é o
   dia curto, pra não concentrar todas as folgas no mesmo dia da semana.
   `percentual` é a fatia de setores (não-Magazine Luiza) que usa cada uma —
   editável depois pelo usuário, A+B sempre somando 100.

   `horaInicioRua`/`horaInicioOutros` são os horários de início de cada dia
   ativo, por Turno (Turno 1 = loja de rua, Turno 2 = todo o restante) —
   tirados literalmente das 2 imagens de referência do usuário, variante por
   variante: na Variante A (folga Terça), Turno 1 começa às 09:00 nos dias
   cheios e 10:00 no dia curto (Quarta); na Variante B (folga Quarta), Turno
   1 começa às 10:00 em TODOS os dias (cheios ou curto — nessa variante não
   há diferença). Turno 2 é igual nas 2 variantes: 11:00 nos dias cheios,
   12:00 no dia curto de cada uma. Não são valores derivados de uma fórmula
   — são exatamente os horários que o usuário forneceu. */
var VENDAS_DEFAULT_ESCALA_VARIANTES = {
  A: {
    percentual: 60,
    diasAtivos: { "Segunda": true, "Terça": false, "Quarta": true, "Quinta": true, "Sexta": true, "Sábado": true },
    horasPorDia: { "Segunda": 9, "Quarta": 6, "Quinta": 9, "Sexta": 9, "Sábado": 9 },
    horaInicioRua: { "Segunda": "09:00", "Quarta": "10:00", "Quinta": "09:00", "Sexta": "09:00", "Sábado": "09:00" },
    horaInicioOutros: { "Segunda": "11:00", "Quarta": "12:00", "Quinta": "11:00", "Sexta": "11:00", "Sábado": "11:00" }
  },
  B: {
    percentual: 40,
    diasAtivos: { "Segunda": true, "Terça": true, "Quarta": false, "Quinta": true, "Sexta": true, "Sábado": true },
    horasPorDia: { "Segunda": 9, "Terça": 6, "Quinta": 9, "Sexta": 9, "Sábado": 9 },
    horaInicioRua: { "Segunda": "10:00", "Terça": "10:00", "Quinta": "10:00", "Sexta": "10:00", "Sábado": "10:00" },
    horaInicioOutros: { "Segunda": "11:00", "Terça": "12:00", "Quinta": "11:00", "Sexta": "11:00", "Sábado": "11:00" }
  }
};

/* Bandeira com regra de folga fixa: Terça (Domingo já nunca é dia útil neste
   motor, então a folga de domingo pedida pelo usuário já é automática). */
var VENDAS_MAGAZINE_LUIZA_BANDEIRA = "MAGAZINE LUIZA";
var VENDAS_MAGAZINE_LUIZA_FOLGA_DAY = "Terça";

/* Standard weekly hours the sectorization targets per setor — split
   evenly across whichever days are flagged active (premissas.diasAtivos)
   by the Roteirização engine. Shared default, referenced by both the
   sectorization and routing modules (and their load order isn't fixed
   relative to each other), so it lives here in the schema module, which
   both already depend on. */
var VENDAS_DEFAULT_CARGA_HORARIA_SEMANAL = 42;

/* Segunda-Sexta on by default, Sábado off — the day-flag premise that
   replaces the old fixed escala presets (6x1 integral/meio, 5x2, 4x3). */
var VENDAS_DEFAULT_DIAS_ATIVOS = {
  "Segunda": true, "Terça": true, "Quarta": true, "Quinta": true, "Sexta": true, "Sábado": false
};

/* Aba "Pontos de Venda" (obrigatória). */
var VENDAS_PDV_COLUMNS = [
  { key: "Codigo Mototalk", label: "Codigo Mototalk", type: "text" },
  { key: "Cluster", label: "Cluster", type: "text" },
  { key: "ID", label: "ID", type: "text" },
  { key: "Ponto de Venda", label: "Ponto de Venda", type: "text" },
  { key: "Endereço", label: "Endereço", type: "text" },
  { key: "Numero", label: "Numero", type: "text" },
  { key: "Complemento", label: "Complemento", type: "text" },
  { key: "Bairro", label: "Bairro", type: "text" },
  { key: "Cidade", label: "Cidade", type: "text" },
  { key: "Estado", label: "Estado", type: "text" },
  { key: "CEP", label: "CEP", type: "text" },
  { key: "Coordenadas", label: "Coordenadas", type: "text" },
  { key: "Regiao", label: "Regiao", type: "text" },
  { key: "Macro Regiao", label: "Macro Regiao", type: "text" },
  { key: "Codigo", label: "Codigo", type: "text" },
  { key: "Está Ativa?", label: "Está Ativa?", type: "text" },
  { key: "Registro", label: "Registro", type: "text" },
  { key: "ID Externo", label: "ID Externo", type: "text" },
  { key: "Canal", label: "Canal", type: "text" },
  { key: "Rede", label: "Rede", type: "text" },
  { key: "Bandeira", label: "Bandeira", type: "text" },
  { key: "Tipo de PDV", label: "Tipo de PDV", type: "text" },
  { key: "Centro Comercial", label: "Centro Comercial", type: "text" },
  { key: "QTDE Estoque Premium", label: "QTDE Estoque Premium", type: "integer" },
  { key: "QTDE Estoque Volume", label: "QTDE Estoque Volume", type: "integer" },
  { key: "Estoque total", label: "Estoque total", type: "integer" },
  { key: "Possui mesa?", label: "Possui mesa?", type: "text" }
];

/* Colunas opcionais na aba "Pontos de Venda": quando "Setor" vem
   preenchida numa linha, aquele setor é replicado como está (sem
   recalcular geograficamente) — só a roteirização (dias/horários) é
   aplicada. "Frequência" e "Tempo Total Semana", quando as duas vêm
   preenchidas na mesma linha, substituem o cálculo de frequência/carga
   horária vindo do Cluster para aquela loja. Linhas sem essas colunas
   preenchidas seguem o comportamento automático normal. Não entram em
   VENDAS_PDV_COLUMNS porque não são obrigatórias. */
var VENDAS_PDV_OPTIONAL_COLUMNS = [
  { key: "Setor", label: "Setor", type: "text" },
  { key: "Frequência", label: "Frequência", type: "integer" },
  { key: "Tempo Total Semana", label: "Tempo Total Semana", type: "decimal" },
  { key: "Perfil", label: "Perfil", type: "text" }
];

/* Aba "Rota" (opcional) - lookup Colaborador -> nome de rota exibido. */
var VENDAS_ROTA_COLUMNS = [
  { key: "Macro", label: "Macro", type: "text" },
  { key: "Rota", label: "Rota", type: "text" },
  { key: "Colaborador", label: "Colaborador", type: "text" }
];

/* Aba "Colaborador" (opcional) - dá nome/local real ao setor gerado. */
var VENDAS_COLABORADOR_COLUMNS = [
  { key: "Colaborador", label: "Colaborador", type: "text" },
  { key: "UF", label: "UF", type: "text" },
  { key: "Cidade", label: "Cidade", type: "text" },
  { key: "Bairro", label: "Bairro", type: "text" },
  { key: "Endereço", label: "Endereço", type: "text" },
  { key: "Numero", label: "Numero", type: "text" },
  { key: "Latitude", label: "Latitude", type: "decimal" },
  { key: "Longitude", label: "Longitude", type: "decimal" },
  { key: "Está ativo?", label: "Está ativo?", type: "text" },
  { key: "Horario de entrada", label: "Horario de entrada", type: "text" }
];

function isFilled(value) {
  return value !== null && value !== undefined && value !== "";
}

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

function haversineDistanceKm(lat1, lon1, lat2, lon2) {
  var earthRadiusKm = 6371;
  var dLat = toRadians(lat2 - lat1);
  var dLon = toRadians(lon2 - lon1);
  var a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
}

function escapeHtml(value) {
  /* Escapa também aspas: o valor é usado dentro de atributos (value="...", title="..."). */
  var div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/`/g, "&#96;");
}

function normalizeHeader(text) {
  return String(text)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

function findMissingColumns(fileColumns, schema) {
  var normalizedFileColumns = fileColumns.map(normalizeHeader);
  return schema
    .filter(function (column) {
      return normalizedFileColumns.indexOf(normalizeHeader(column.key)) === -1;
    })
    .map(function (column) {
      return column.key;
    });
}

function parseValueByType(value, type) {
  if (value === undefined || value === null) {
    return type === "integer" || type === "decimal" ? null : "";
  }

  var stringValue = String(value).trim();

  if (stringValue === "") {
    return type === "integer" || type === "decimal" ? null : "";
  }

  if (type === "integer") {
    var intValue = parseInt(stringValue.replace(/[^\d-]/g, ""), 10);
    return isNaN(intValue) ? null : intValue;
  }

  if (type === "decimal") {
    var normalized = stringValue.replace(",", ".").replace(/[^\d.-]/g, "");
    var floatValue = parseFloat(normalized);
    return isNaN(floatValue) ? null : floatValue;
  }

  return stringValue;
}

function mapRowToSchema(rawRow, schema) {
  var lookup = {};
  Object.keys(rawRow).forEach(function (key) {
    lookup[normalizeHeader(key)] = key;
  });

  var mappedRow = {};
  schema.forEach(function (column) {
    var sourceKey = lookup[normalizeHeader(column.key)];
    var rawValue = sourceKey !== undefined ? rawRow[sourceKey] : "";
    mappedRow[column.key] = parseValueByType(rawValue, column.type);
  });

  return mappedRow;
}

/**
 * Parses the single-cell "Coordenadas" value into { lat, lon }.
 * Accepts "lat,lon", "lat;lon" or "lat lon" (comma-as-decimal in either
 * number is tolerated as long as the pair is still separated by ";" or
 * whitespace in that case). Returns null when it can't confidently
 * extract two numbers.
 */
function parseCoordenadas(rawValue) {
  if (!isFilled(rawValue)) {
    return null;
  }

  var text = String(rawValue).trim();
  var parts = null;

  if (text.indexOf(";") !== -1) {
    parts = text.split(";");
  } else if (/^-?\d+[.,]\d+\s*,\s*-?\d+[.,]\d+$/.test(text)) {
    parts = text.split(",");
  } else if (text.indexOf(",") !== -1 && text.split(",").length === 2) {
    parts = text.split(",");
  } else {
    parts = text.split(/\s+/);
  }

  if (!parts || parts.length !== 2) {
    return null;
  }

  var lat = parseFloat(String(parts[0]).trim().replace(",", "."));
  var lon = parseFloat(String(parts[1]).trim().replace(",", "."));

  if (isNaN(lat) || isNaN(lon)) {
    return null;
  }

  return { lat: lat, lon: lon };
}

/** Normalizes a Cluster cell against the 5 known keys (A+, A, B, C, D). */
function normalizeCluster(value) {
  if (!isFilled(value)) {
    return null;
  }
  var normalized = String(value).trim().toUpperCase();
  var match = VENDAS_CLUSTER_KEYS.filter(function (key) {
    return key.toUpperCase() === normalized;
  })[0];
  return match || null;
}

/** Normalizes a Perfil cell against the 2 known keys (Agentes, Hunter). */
function normalizeVendasPerfil(value) {
  if (!isFilled(value)) {
    return null;
  }
  var normalized = String(value).trim().toUpperCase();
  var match = VENDAS_PERFIL_KEYS.filter(function (key) {
    return key.toUpperCase() === normalized;
  })[0];
  return match || null;
}

/** Normalizes a Macro Regiao cell against the 7 official keys. */
function normalizeMacroRegiao(value) {
  if (!isFilled(value)) {
    return VENDAS_UNMAPPED_MACRO;
  }
  var normalized = String(value).trim().toUpperCase().replace(/\s+/g, " ");
  var match = VENDAS_MACRO_KEYS.filter(function (key) {
    return key.toUpperCase() === normalized;
  })[0];
  return match || VENDAS_UNMAPPED_MACRO;
}

function isSimNao(value) {
  return isFilled(value) ? String(value).trim().toUpperCase() === "SIM" : false;
}
