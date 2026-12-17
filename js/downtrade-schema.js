/* =========================================================
   EVER Routing System - Downtrade (coleta de pedidos)
   Column schemas for the 2 import tabs (Pontos de Venda,
   Colaborador) and the small generic parsing helpers they
   need. Self-contained on purpose, same reasoning as
   js/vendas-schema.js — this whole feature stays independent
   from the operational tool and from Roteirização Vendas, so
   none of the 3 ever has to worry about breaking the others.
   ========================================================= */

/* 5 pre-applied cluster tiers — the spreadsheet already tags every store
   with one of these (this tool never computes the cluster itself), in
   descending priority order (Diamante = highest value, processed/placed
   first; Ferro = lowest). */
var DOWNTRADE_CLUSTER_KEYS = ["Diamante", "Ouro", "Prata", "Bronze", "Ferro"];

/* Relevance weight per cluster, same role as VENDAS_CLUSTER_WEIGHT:
   Diamante needs its visit time protected/prioritized most, Ferro least. */
var DOWNTRADE_CLUSTER_WEIGHT = { "Diamante": 1, "Ouro": 0.75, "Prata": 0.5, "Bronze": 0.25, "Ferro": 0 };

/* freqMin/freqMax are in the SAME "weekly-equivalent" unit the user
   described (0,25 = 1x/mês, 0,5 = 2x/mês, 1 = 4x/mês — i.e. monthly visit
   count = this value × 4); tempoMin/tempoMax are hours per visit. Defaults
   are a starting suggestion, fully editable in the Clusterização tab. */
var DOWNTRADE_DEFAULT_CLUSTER_CONFIG = {
  "Diamante": { freqMin: 1, freqMax: 2, tempoMin: 1, tempoMax: 1.5 },
  "Ouro": { freqMin: 0.5, freqMax: 1, tempoMin: 1, tempoMax: 1.5 },
  "Prata": { freqMin: 0.5, freqMax: 0.5, tempoMin: 0.75, tempoMax: 1 },
  "Bronze": { freqMin: 0.25, freqMax: 0.5, tempoMin: 0.5, tempoMax: 0.75 },
  "Ferro": { freqMin: 0.25, freqMax: 0.25, tempoMin: 0.5, tempoMax: 0.5 }
};

/* Segunda-Sexta ativo por padrão, Sábado fora — mesmo default dos outros
   motores; Domingo nunca entra na análise em nenhum deles. */
var DOWNTRADE_DEFAULT_DIAS_ATIVOS = {
  "Segunda": true, "Terça": true, "Quarta": true, "Quinta": true, "Sexta": true, "Sábado": false
};

/* Aba "Pontos de Venda" (obrigatória). */
var DOWNTRADE_PDV_COLUMNS = [
  { key: "Codigo PDV", label: "Codigo PDV", type: "text" },
  { key: "UF", label: "UF", type: "text" },
  { key: "Cidade", label: "Cidade", type: "text" },
  { key: "CNPJ", label: "CNPJ", type: "text" },
  { key: "Rede", label: "Rede", type: "text" },
  { key: "Nome PDV", label: "Nome PDV", type: "text" },
  { key: "Cluster", label: "Cluster", type: "text" },
  { key: "Endereço", label: "Endereço", type: "text" },
  { key: "Latitude", label: "Latitude", type: "decimal" },
  { key: "Longitude", label: "Longitude", type: "decimal" }
];

/* Colunas opcionais: quando as duas vêm preenchidas na mesma linha,
   substituem o cálculo de frequência/tempo vindo do Cluster para aquela
   loja — mesmo padrão de "Frequência"/"Tempo Total Semana" na Vendas.
   "Setor" é outro override independente: quando preenchida, a loja é
   colocada exatamente no setor informado (agrupada com toda loja que
   tiver o mesmo valor), sem passar pela clusterização geográfica — mesmo
   padrão da coluna "Setor" da Vendas (js/vendas-sectorization.js). */
var DOWNTRADE_PDV_OPTIONAL_COLUMNS = [
  { key: "Frequência", label: "Frequência", type: "decimal" },
  { key: "Tempo Total Mensal", label: "Tempo Total Mensal", type: "decimal" },
  { key: "Setor", label: "Setor", type: "text" }
];

/* Não existe um schema de Colaborador próprio do Downtrade — a tela de
   Alocação de equipe reaproveita colaboradores.html/js/colaboradores.js
   tal como está (EMPLOYEE_COLUMNS em js/schema.js: CODIGO, "NOME
   COLABORADOR", UF, CIDADE, LOGRADOURO, BAIRRO, CONTRATO, MODAL,
   LATITUDE, LONGITUDE), já que esse schema já é genérico o bastante —
   CONTRATO/MODAL simplesmente não são usados pela regra de elegibilidade
   do Downtrade (ver js/downtrade-alocacao.js). `js/downtrade-routing.js`
   e `js/downtrade-alocacao.js` leem `study.employees` com esses MESMOS
   nomes de campo (CODIGO/"NOME COLABORADOR"/LATITUDE/LONGITUDE), nunca um
   schema próprio. */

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
 * Parses the single-cell "Coordenadas" value into { lat, lon } — kept for
 * parity with the Vendas schema even though Downtrade's own PDV schema
 * already splits Latitude/Longitude into their own columns; harmless to
 * have available if a future import wants a combined column.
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

/** Normalizes a Cluster cell against the 5 known tiers. */
function normalizeDowntradeCluster(value) {
  if (!isFilled(value)) {
    return null;
  }
  var normalized = normalizeHeader(value);
  var match = DOWNTRADE_CLUSTER_KEYS.filter(function (key) {
    return normalizeHeader(key) === normalized;
  })[0];
  return match || null;
}

function isSimNao(value) {
  return isFilled(value) ? String(value).trim().toUpperCase() === "SIM" : false;
}
