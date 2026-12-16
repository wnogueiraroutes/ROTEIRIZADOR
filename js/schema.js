/* =========================================================
   EVER Routing System - Data schema
   Defines the columns expected in every imported spreadsheet
   and the helper functions used to validate and convert them.
   Shared by the import screen (clientes.js) and the study
   detail screen (estudo.js).
   ========================================================= */

/* The 14 required columns of a store (PDV) base.
   filterType "select" = dropdown with the distinct values found in the
   study (used for columns with few repeated categories); "text" (the
   default) = free-text "contains" search. */
var STORE_COLUMNS = [
  { key: "CODIGO PDV", label: "Código PDV", type: "integer", filterType: "text" },
  { key: "UF", label: "UF", type: "text", filterType: "select" },
  { key: "CIDADE", label: "Cidade", type: "text", filterType: "select" },
  { key: "SETOR", label: "Setor", type: "text", filterType: "select" },
  { key: "CNPJ", label: "CNPJ", type: "integer", filterType: "text" },
  { key: "REDE", label: "Rede", type: "text", filterType: "select" },
  { key: "NOME PDV", label: "Nome PDV", type: "text", filterType: "text" },
  { key: "PRIORIZAÇÃO", label: "Priorização", type: "text", filterType: "select" },
  { key: "FREQUENCIA", label: "Frequência", type: "decimal", filterType: "text" },
  { key: "DESLOCAMENTO", label: "Deslocamento", type: "decimal", filterType: "text" },
  { key: "TEMPO VISITA", label: "Tempo Visita", type: "decimal", filterType: "text" },
  { key: "ENDEREÇO", label: "Endereço", type: "text", filterType: "text" },
  { key: "LATITUDE", label: "Latitude", type: "decimal", filterType: "text" },
  { key: "LONGITUDE", label: "Longitude", type: "decimal", filterType: "text" }
];

/* The 4 system columns, filled later by the sectorization step. */
var SYSTEM_COLUMNS = [
  { key: "SETOR SISTEMA", label: "Setor Sistema", type: "integer", filterType: "text" },
  { key: "TIPO DE CONTRAÇÃO", label: "Tipo de Contração", type: "text", filterType: "select" },
  { key: "MODAL", label: "Modal", type: "text", filterType: "select" },
  { key: "RAIO", label: "Raio", type: "decimal", filterType: "text" }
];

/* The columns of a collaborator (employee) base. */
var EMPLOYEE_COLUMNS = [
  { key: "CODIGO", label: "Código", type: "integer" },
  { key: "NOME COLABORADOR", label: "Nome Colaborador", type: "text" },
  { key: "UF", label: "UF", type: "text" },
  { key: "CIDADE", label: "Cidade", type: "text" },
  { key: "LOGRADOURO", label: "Logradouro", type: "text" },
  { key: "BAIRRO", label: "Bairro", type: "text" },
  { key: "CONTRATO", label: "Contrato", type: "text" },
  { key: "MODAL", label: "Modal", type: "text" },
  { key: "LATITUDE", label: "Latitude", type: "decimal" },
  { key: "LONGITUDE", label: "Longitude", type: "decimal" }
];

/**
 * Normalizes a header/column name so it can be compared without
 * worrying about accents, case or extra spaces
 * (e.g. "priorização " and "PRIORIZAÇÃO" become the same string).
 */
function normalizeHeader(text) {
  return String(text)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

/**
 * Turns a column key like "TEMPO VISITA" into a safe HTML id
 * fragment like "tempo-visita".
 */
function slugifyColumnKey(key) {
  return normalizeHeader(key)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
}

/**
 * Compares the columns found in an uploaded file against a schema
 * and returns the list of required columns that are missing.
 */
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

/**
 * Converts a raw value coming from the spreadsheet into the type
 * expected by the schema ("integer", "decimal" or "text").
 * Blank/invalid numeric values become null so it is possible to
 * tell an empty cell apart from a real zero.
 */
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

/**
 * Takes one raw row parsed from the spreadsheet (keys come exactly
 * as written in the file) and returns a new row with the schema's
 * keys, correctly typed.
 */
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
