/* =========================================================
   EVER Routing System - Roteirização Vendas page logic
   One screen, two states: import/history (no ?id=) and the
   analysis view (map + premises sidebar + resumo/roteiros),
   the same way mapa.html toggles between "not found" and the
   loaded study.
   ========================================================= */

var VENDAS_UNASSIGNED_COLOR = "#515151";
var VENDAS_EXCLUDED_COLOR = "#9aa0ad";

var VENDAS_DEFAULT_CLUSTER_CONFIG = {
  "A+": { freqMin: 4, freqMax: 6, tempoMin: 1, tempoMax: 1.5 },
  "A": { freqMin: 3, freqMax: 4, tempoMin: 1, tempoMax: 1.5 },
  "B": { freqMin: 2, freqMax: 3, tempoMin: 0.75, tempoMax: 1 },
  "C": { freqMin: 1, freqMax: 2, tempoMin: 0.5, tempoMax: 0.75 },
  "D": { freqMin: 1, freqMax: 1, tempoMin: 0.5, tempoMax: 0.5 }
};

var vendasCurrentStudy = null;
var vendasParsedImport = null; // { fileName, pdvRows, rotaRows, colaboradorRows }
var vendasMapInstance = null;
var vendasMarkerLayer = null;
var vendasSectorHighlightLayer = null;
var vendasResumoReportHandle = null;
var vendasRoutingControl = null;

var vendasIsDrawMode = false;
var vendasIsDrawing = false;
var vendasDrawPoints = [];
var vendasDrawPolygon = null;
var vendasLastSelectedRows = [];

var vendasIsMeasureMode = false;
var vendasMeasurePointA = null;
var vendasMeasureLayer = null;

document.addEventListener("DOMContentLoaded", function () {
  var studyId = getVendasStudyIdFromUrl();

  if (studyId) {
    document.getElementById("vendas-import").hidden = true;
    document.getElementById("vendas-layout").hidden = false;
    loadVendasStudy(studyId);
  } else {
    document.getElementById("vendas-import").hidden = false;
    document.getElementById("vendas-layout").hidden = true;
    initVendasImportForm();
    loadVendasHistory();
  }
});

function getVendasStudyIdFromUrl() {
  var params = new URLSearchParams(window.location.search);
  var id = Number(params.get("id"));
  return isNaN(id) ? null : id;
}

/* ============================================================
   IMPORT VIEW
   ============================================================ */

function initVendasImportForm() {
  document.getElementById("modelo-vendas-btn").addEventListener("click", baixarModeloVendas);
  document.getElementById("vendas-study-file").addEventListener("change", handleVendasFileSelected);
  document.getElementById("vendas-study-name").addEventListener("input", validateVendasForm);
  document.getElementById("vendas-save-study-btn").addEventListener("click", saveVendasStudy);
}

function handleVendasFileSelected(event) {
  var file = event.target.files[0];
  vendasParsedImport = null;
  hideVendasFilePreview();
  showVendasFormMessage("");

  if (!file) {
    validateVendasForm();
    return;
  }

  var reader = new FileReader();

  reader.onload = function (e) {
    try {
      var workbook = XLSX.read(e.target.result, { type: "array" });
      var pdvSheet = findVendasSheet(workbook, ["PONTOS DE VENDA", "PDV", "PONTOS DE VENDAS"], 0);
      var rotaSheet = findVendasSheet(workbook, ["ROTA", "ROTAS"], 1);
      var colaboradorSheet = findVendasSheet(workbook, ["COLABORADOR", "COLABORADORES"], 2);

      if (!pdvSheet) {
        showVendasFormMessage("Não foi possível encontrar a aba de Pontos de Venda na planilha.", "error");
        validateVendasForm();
        return;
      }

      var pdvRawRows = XLSX.utils.sheet_to_json(pdvSheet, { defval: "" });
      if (pdvRawRows.length === 0) {
        showVendasFormMessage("A aba de Pontos de Venda não tem linhas de dados.", "error");
        validateVendasForm();
        return;
      }

      var missingColumns = findMissingColumns(Object.keys(pdvRawRows[0]), VENDAS_PDV_COLUMNS);
      if (missingColumns.length > 0) {
        showVendasFormMessage("Faltam colunas obrigatórias na aba de Pontos de Venda: " + missingColumns.join(", ") + ".", "error");
        validateVendasForm();
        return;
      }

      var pdvRows = pdvRawRows.map(function (rawRow) {
        return mapRowToSchema(rawRow, VENDAS_PDV_COLUMNS.concat(VENDAS_PDV_OPTIONAL_COLUMNS));
      });

      // Diagnóstico explícito das colunas opcionais: distingue "coluna não
      // existe na planilha" (cabeçalho não bate com o esperado) de "coluna
      // existe mas está em branco nessa linha" — sem isso, as duas situações
      // pareciam idênticas (valor vazio) e escondiam um simples desencontro
      // de nome de cabeçalho.
      var fileColumnsNormalized = Object.keys(pdvRawRows[0]).map(normalizeHeader);
      function vendasColumnFoundInFile(key) {
        return fileColumnsNormalized.indexOf(normalizeHeader(key)) !== -1;
      }
      var vendasOptionalColumnDiagnostics = VENDAS_PDV_OPTIONAL_COLUMNS.map(function (col) {
        return {
          label: col.key,
          foundInFile: vendasColumnFoundInFile(col.key),
          filledCount: pdvRows.filter(function (row) { return isFilled(row[col.key]); }).length
        };
      });

      var invalidClusterCount = pdvRows.filter(function (row) {
        return !normalizeCluster(row["Cluster"]);
      }).length;

      if (invalidClusterCount > 0) {
        showVendasFormMessage(
          invalidClusterCount + " linha(s) têm a coluna Cluster vazia ou fora de A+/A/B/C/D. Corrija a planilha antes de importar.",
          "error"
        );
        validateVendasForm();
        return;
      }

      var semCoordCount = pdvRows.filter(function (row) {
        return !parseCoordenadas(row["Coordenadas"]);
      }).length;

      var rotaRows = rotaSheet
        ? XLSX.utils.sheet_to_json(rotaSheet, { defval: "" }).map(function (r) { return mapRowToSchema(r, VENDAS_ROTA_COLUMNS); })
        : [];
      var colaboradorRows = colaboradorSheet
        ? XLSX.utils.sheet_to_json(colaboradorSheet, { defval: "" }).map(function (r) { return mapRowToSchema(r, VENDAS_COLABORADOR_COLUMNS); })
        : [];

      vendasParsedImport = {
        fileName: file.name,
        pdvRows: pdvRows,
        rotaRows: rotaRows,
        colaboradorRows: colaboradorRows
      };

      var summary = pdvRows.length + " loja(s) na aba de Pontos de Venda.";
      if (semCoordCount > 0) {
        summary += " " + semCoordCount + " sem coordenadas válidas (entrarão no estudo sem posição geográfica).";
      }

      summary += " | Colunas opcionais: ";
      summary += vendasOptionalColumnDiagnostics.map(function (diag) {
        if (!diag.foundInFile) {
          return diag.label + ": coluna NÃO encontrada na planilha (confira o nome exato do cabeçalho)";
        }
        return diag.label + ": " + diag.filledCount + " de " + pdvRows.length + " loja(s) preenchidas";
      }).join(" · ");

      summary += rotaRows.length > 0 ? " Aba Rota importada (" + rotaRows.length + " linha(s))." : " Aba Rota não informada.";
      summary += colaboradorRows.length > 0 ? " Aba Colaborador importada (" + colaboradorRows.length + " linha(s))." : " Aba Colaborador não informada.";

      showVendasFilePreview(summary);
      validateVendasForm();
    } catch (error) {
      console.error("Error reading spreadsheet:", error);
      showVendasFormMessage("Não foi possível ler esse arquivo. Verifique se é um Excel/XLSB válido.", "error");
      validateVendasForm();
    }
  };

  reader.onerror = function () {
    showVendasFormMessage("Não foi possível ler esse arquivo.", "error");
    validateVendasForm();
  };

  reader.readAsArrayBuffer(file);
}

function findVendasSheet(workbook, nameCandidates, fallbackIndex) {
  var matchName = workbook.SheetNames.filter(function (name) {
    return nameCandidates.indexOf(normalizeHeader(name)) !== -1;
  })[0];
  if (matchName) {
    return workbook.Sheets[matchName];
  }
  var fallbackName = workbook.SheetNames[fallbackIndex];
  return fallbackName ? workbook.Sheets[fallbackName] : null;
}

function showVendasFilePreview(summaryText) {
  document.getElementById("vendas-preview-summary").textContent = summaryText;
  document.getElementById("vendas-file-preview").hidden = false;
}

function hideVendasFilePreview() {
  document.getElementById("vendas-file-preview").hidden = true;
}

function validateVendasForm() {
  var name = document.getElementById("vendas-study-name").value.trim();
  var isValid = Boolean(name && vendasParsedImport);
  document.getElementById("vendas-save-study-btn").disabled = !isValid;
  return isValid;
}

function saveVendasStudy() {
  if (!validateVendasForm()) {
    return;
  }

  var study = {
    nome: document.getElementById("vendas-study-name").value.trim(),
    fileName: vendasParsedImport.fileName,
    createdAt: new Date().toISOString(),
    pdvRows: vendasParsedImport.pdvRows,
    rotaRows: vendasParsedImport.rotaRows,
    colaboradorRows: vendasParsedImport.colaboradorRows,
    premissas: {
      hcPorMacro: buildDefaultHcPorMacro(),
      clusters: JSON.parse(JSON.stringify(VENDAS_DEFAULT_CLUSTER_CONFIG)),
      cargaHorariaMaxSetor: VENDAS_DEFAULT_CARGA_HORARIA_SEMANAL,
      raioMaximoAtendimento: 50,
      ignorarEstoqueZero: false,
      diasAtivos: JSON.parse(JSON.stringify(VENDAS_DEFAULT_DIAS_ATIVOS)),
      horasPorDia: {},
      escalaVariantes: JSON.parse(JSON.stringify(VENDAS_DEFAULT_ESCALA_VARIANTES)),
      considerarAlmoco: false
    },
    setores: [],
    roteirizado: false
  };

  addVendasStudy(study)
    .then(function (id) {
      window.location.href = "roteirizacao-vendas.html?id=" + id;
    })
    .catch(function (error) {
      console.error("Error saving vendas study:", error);
      showVendasFormMessage("Não foi possível salvar o estudo. Tente novamente.", "error");
    });
}

function buildDefaultHcPorMacro() {
  var map = {};
  VENDAS_MACRO_KEYS.forEach(function (macro) {
    map[macro] = 0;
  });
  return map;
}

function showVendasFormMessage(text, type) {
  var box = document.getElementById("vendas-form-message");
  if (!text) {
    box.hidden = true;
    box.textContent = "";
    return;
  }
  box.hidden = false;
  box.textContent = text;
  box.className = "alert " + (type === "error" ? "alert-error" : "alert-success");
}

function loadVendasHistory() {
  getAllVendasStudies().then(function (studies) {
    renderVendasHistory(studies);
  });
}

function renderVendasHistory(studies) {
  var container = document.getElementById("vendas-history");

  if (studies.length === 0) {
    container.innerHTML = '<div class="empty-state">Nenhum estudo de vendas cadastrado ainda.</div>';
    return;
  }

  var rowsHtml = studies.map(function (study) {
    return (
      "<tr>" +
      "<td>" + escapeHtml(study.nome) + "</td>" +
      "<td>" + escapeHtml(study.fileName) + "</td>" +
      "<td>" + study.pdvRows.length + "</td>" +
      "<td>" + (study.setores && study.setores.length > 0 ? study.setores.length : "—") + "</td>" +
      "<td>" + formatVendasDate(study.createdAt) + "</td>" +
      '<td><a class="link-open" href="roteirizacao-vendas.html?id=' + study.id + '">Abrir</a></td>' +
      '<td><button class="link-danger" data-id="' + study.id + '">Excluir</button></td>' +
      "</tr>"
    );
  }).join("");

  container.innerHTML =
    '<div class="table-wrap"><table class="data-table">' +
    "<thead><tr><th>Nome do estudo</th><th>Arquivo</th><th>Lojas</th><th>Setores</th><th>Criado em</th><th></th><th></th></tr></thead>" +
    "<tbody>" + rowsHtml + "</tbody>" +
    "</table></div>";

  container.querySelectorAll(".link-danger").forEach(function (button) {
    button.addEventListener("click", function () {
      var id = Number(button.dataset.id);
      if (window.confirm("Excluir este estudo de vendas? Essa ação não pode ser desfeita.")) {
        deleteVendasStudy(id).then(loadVendasHistory);
      }
    });
  });
}

function formatVendasDate(isoString) {
  var date = new Date(isoString);
  return date.toLocaleDateString("pt-BR") + " " + date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/* ============================================================
   ANALYSIS VIEW (map + premises sidebar + resumo/roteiros)
   ============================================================ */

function loadVendasStudy(id) {
  getVendasStudyById(id).then(function (study) {
    if (!study) {
      window.location.href = "roteirizacao-vendas.html";
      return;
    }
    vendasCurrentStudy = study;
    if (!vendasCurrentStudy.premissas.diasAtivos) {
      // Estudos salvos antes da premissa "dias ativos" existir não têm esse
      // campo — preenche com o padrão (Segunda-Sexta) em vez de quebrar.
      vendasCurrentStudy.premissas.diasAtivos = JSON.parse(JSON.stringify(VENDAS_DEFAULT_DIAS_ATIVOS));
    }
    if (!vendasCurrentStudy.premissas.horasPorDia) {
      // Idem para a premissa "horas por dia" (campo editável por dia) —
      // ausente nos estudos salvos antes dela existir.
      vendasCurrentStudy.premissas.horasPorDia = {};
    }
    if (!vendasCurrentStudy.premissas.escalaVariantes) {
      // Idem para as "variantes de escala" (folga Terça/Quarta 60%/40%) —
      // ausente nos estudos salvos antes dessa premissa existir.
      vendasCurrentStudy.premissas.escalaVariantes = JSON.parse(JSON.stringify(VENDAS_DEFAULT_ESCALA_VARIANTES));
    }

    document.title = "EVER | Roteirização Vendas - " + study.nome;
    document.getElementById("vendas-study-title").textContent = study.nome;

    initVendasSidebar();
    initVendasMap();
    initVendasFiltroRegiao();
    initVendasDrawTool();
    initVendasMeasureTool();
    initVendasDividirTool();
    initVendasAtribuirTool();
    initVendasExportTool();
    renderVendasMapPins();
  });
}

function initVendasSidebar() {
  document.getElementById("vendas-sidebar-toggle").addEventListener("click", function () {
    document.getElementById("vendas-sidebar").classList.toggle("is-collapsed");
    window.setTimeout(function () {
      if (vendasMapInstance) {
        vendasMapInstance.invalidateSize();
      }
    }, 250);
  });

  document.getElementById("vendas-open-resumo").addEventListener("click", toggleVendasResumoPanel);
  document.getElementById("vendas-resumo-close").addEventListener("click", closeVendasResumoPanel);
  document.getElementById("vendas-open-roteiros").addEventListener("click", toggleVendasRoteirosPanel);
  document.getElementById("vendas-roteiros-close").addEventListener("click", closeVendasRoteirosPanel);
  document.getElementById("vendas-btn-inverter-ordem").addEventListener("click", runVendasInverterOrdemClick);
  document.getElementById("vendas-btn-ver-rota").addEventListener("click", runVendasVerRotaClick);
  document.getElementById("vendas-route-summary-close").addEventListener("click", hideVendasRouteSummary);

  renderMacroHcGrid();
  renderClusterGrid();
  renderDiasAtivosGrid();
  renderEscalaVariantesGrid();

  document.getElementById("vendas-carga-max").value = vendasCurrentStudy.premissas.cargaHorariaMaxSetor;
  document.getElementById("vendas-raio-max").value = vendasCurrentStudy.premissas.raioMaximoAtendimento || 50;
  document.getElementById("vendas-ignorar-estoque").checked = Boolean(vendasCurrentStudy.premissas.ignorarEstoqueZero);
  document.getElementById("vendas-considerar-almoco").checked = Boolean(vendasCurrentStudy.premissas.considerarAlmoco);

  // Keeps premissas.cargaHorariaMaxSetor (and the "Dias ativos" grid's
  // per-day default hours, which are derived from it) live-synced as the
  // field is typed — Setorizar/Roteirizar also sync it themselves right
  // before running, but without this, the grid's PREVIEW would keep
  // showing stale per-day defaults until one of those buttons was clicked.
  document.getElementById("vendas-carga-max").addEventListener("input", function (event) {
    vendasCurrentStudy.premissas.cargaHorariaMaxSetor = Number(event.target.value) || 0;
    renderDiasAtivosGrid();
  });

  document.getElementById("vendas-btn-setorizar").addEventListener("click", runVendasSetorizarClick);
  document.getElementById("vendas-btn-replicar-setor").addEventListener("click", runVendasReplicarSetorClick);
  document.getElementById("vendas-btn-roteirizar").addEventListener("click", runVendasRoteirizarClick);
}

/**
 * One checkbox + editable "horas" field per day of VENDAS_WEEK_DAYS
 * (Segunda-Sábado — Domingo never appears, it's never part of the
 * analysis). Replaces the old fixed escala preset picker: the standard
 * weekly hours (Carga horária máxima dos setores, above) get split
 * evenly across whichever days stay checked here, BUT the number field
 * next to a day lets that one day's target be typed in directly,
 * overriding the even split so different days can run different
 * lengths — e.g. a short Sábado and longer weekdays — instead of one
 * uniform shift. Unedited days keep following the even split live (so
 * raising Carga horária máxima still redistributes those), while an
 * edited day sticks to its typed value until changed again.
 */
function renderDiasAtivosGrid() {
  var container = document.getElementById("vendas-dias-ativos-grid");
  var premissas = vendasCurrentStudy.premissas;
  var flags = premissas.diasAtivos;
  if (!premissas.horasPorDia) {
    premissas.horasPorDia = {};
  }

  var activeDays = getVendasActiveDays(premissas);
  var dayHoursMap = getVendasDayHoursMap(premissas, activeDays);

  container.innerHTML = VENDAS_WEEK_DAYS.map(function (day) {
    var checked = flags[day] !== false;
    var hoursValue = checked ? Math.round(dayHoursMap[day] * 100) / 100 : "";
    return (
      '<div class="dia-ativo-row">' +
      '<label class="view-toggle-field" style="margin-top:0;">' +
      '<input type="checkbox" class="vendas-dia-ativo-input" data-dia="' + escapeHtml(day) + '"' + (checked ? " checked" : "") + " />" +
      escapeHtml(day) +
      "</label>" +
      '<input type="number" class="text-input dia-horas-input" data-dia="' + escapeHtml(day) + '" min="0" step="0.5" value="' + hoursValue + '"' + (checked ? "" : " disabled") + " />" +
      "</div>"
    );
  }).join("");

  container.querySelectorAll(".vendas-dia-ativo-input").forEach(function (input) {
    input.addEventListener("change", function () {
      premissas.diasAtivos[input.dataset.dia] = input.checked;
      renderDiasAtivosGrid();
    });
  });

  container.querySelectorAll(".dia-horas-input").forEach(function (input) {
    input.addEventListener("change", function () {
      var value = Number(input.value);
      premissas.horasPorDia[input.dataset.dia] = isFinite(value) && value > 0 ? value : 0;
    });
  });
}

/**
 * Renders both escala "variantes" (A/B) that the 60/40 split in
 * resolveVendasVariantBySector (js/vendas-routing.js) picks between for
 * every sector that isn't Magazine Luiza (that bandeira always forces its
 * own fixed Terça folga instead, regardless of these variantes). Each
 * variante is its own independent checkbox+horas grid, exactly like
 * renderDiasAtivosGrid above, writing into
 * premissas.escalaVariantes.A/B instead of the study-wide
 * diasAtivos/horasPorDia. The 2 percentual fields always sum to 100 —
 * editing one recomputes the other instead of letting them drift apart.
 */
function renderEscalaVariantesGrid() {
  var premissas = vendasCurrentStudy.premissas;
  var variantes = premissas.escalaVariantes;

  var percentualInputA = document.getElementById("vendas-escala-pct-a");
  var percentualInputB = document.getElementById("vendas-escala-pct-b");
  percentualInputA.value = variantes.A.percentual;
  percentualInputB.value = variantes.B.percentual;

  percentualInputA.oninput = function () {
    var value = Math.max(0, Math.min(100, Number(percentualInputA.value) || 0));
    variantes.A.percentual = value;
    variantes.B.percentual = 100 - value;
    percentualInputB.value = variantes.B.percentual;
  };
  percentualInputB.oninput = function () {
    var value = Math.max(0, Math.min(100, Number(percentualInputB.value) || 0));
    variantes.B.percentual = value;
    variantes.A.percentual = 100 - value;
    percentualInputA.value = variantes.A.percentual;
  };

  ["A", "B"].forEach(function (key) {
    renderEscalaVarianteGrid(key, variantes[key]);
  });
}

function renderEscalaVarianteGrid(key, variant) {
  var container = document.getElementById("vendas-escala-variante-" + key.toLowerCase() + "-grid");
  if (!variant.horasPorDia) {
    variant.horasPorDia = {};
  }

  var activeDays = VENDAS_WEEK_DAYS.filter(function (day) { return variant.diasAtivos[day] !== false; });
  var dayHoursMap = getVendasDayHoursMap({ cargaHorariaMaxSetor: vendasCurrentStudy.premissas.cargaHorariaMaxSetor, horasPorDia: variant.horasPorDia }, activeDays);

  container.innerHTML = VENDAS_WEEK_DAYS.map(function (day) {
    var checked = variant.diasAtivos[day] !== false;
    var hoursValue = checked ? Math.round((dayHoursMap[day] || 0) * 100) / 100 : "";
    return (
      '<div class="dia-ativo-row">' +
      '<label class="view-toggle-field" style="margin-top:0;">' +
      '<input type="checkbox" class="vendas-escala-dia-input" data-variante="' + key + '" data-dia="' + escapeHtml(day) + '"' + (checked ? " checked" : "") + " />" +
      escapeHtml(day) +
      "</label>" +
      '<input type="number" class="text-input vendas-escala-horas-input" data-variante="' + key + '" data-dia="' + escapeHtml(day) + '" min="0" step="0.5" value="' + hoursValue + '"' + (checked ? "" : " disabled") + " />" +
      "</div>"
    );
  }).join("");

  container.querySelectorAll(".vendas-escala-dia-input").forEach(function (input) {
    input.addEventListener("change", function () {
      variant.diasAtivos[input.dataset.dia] = input.checked;
      renderEscalaVarianteGrid(key, variant);
    });
  });

  container.querySelectorAll(".vendas-escala-horas-input").forEach(function (input) {
    input.addEventListener("change", function () {
      var value = Number(input.value);
      variant.horasPorDia[input.dataset.dia] = isFinite(value) && value > 0 ? value : 0;
    });
  });
}

function renderMacroHcGrid() {
  var container = document.getElementById("vendas-macro-hc-grid");
  container.innerHTML = VENDAS_MACRO_KEYS.map(function (macro) {
    var value = vendasCurrentStudy.premissas.hcPorMacro[macro] || 0;
    return (
      '<div class="form-field" style="display:flex;align-items:center;gap:8px;">' +
      '<label style="flex:1;margin:0;">' + escapeHtml(macro) + "</label>" +
      '<input type="number" class="text-input vendas-hc-input" style="max-width:90px;" min="0" step="1" data-macro="' + escapeHtml(macro) + '" value="' + value + '" />' +
      "</div>"
    );
  }).join("");

  container.querySelectorAll(".vendas-hc-input").forEach(function (input) {
    input.addEventListener("input", function () {
      vendasCurrentStudy.premissas.hcPorMacro[input.dataset.macro] = Number(input.value) || 0;
      updateVendasHcTotal();
    });
  });

  updateVendasHcTotal();
}

function updateVendasHcTotal() {
  var total = VENDAS_MACRO_KEYS.reduce(function (sum, macro) {
    return sum + (vendasCurrentStudy.premissas.hcPorMacro[macro] || 0);
  }, 0);
  document.getElementById("vendas-hc-total").value = total;
}

function renderClusterGrid() {
  var table = document.getElementById("vendas-cluster-grid");
  var fields = [
    { key: "freqMin", label: "Freq. mínima" },
    { key: "freqMax", label: "Freq. máxima" },
    { key: "tempoMin", label: "Tempo mínimo" },
    { key: "tempoMax", label: "Tempo máximo" }
  ];

  var thead = "<thead><tr><th>Cluster</th>" + fields.map(function (f) { return "<th>" + f.label + "</th>"; }).join("") + "</tr></thead>";

  var tbody = "<tbody>" + VENDAS_CLUSTER_KEYS.map(function (cluster) {
    var cfg = vendasCurrentStudy.premissas.clusters[cluster];
    var cells = fields.map(function (f) {
      return (
        '<td><input type="number" class="text-input vendas-cluster-input" style="padding:4px 6px;" min="0" step="0.1" ' +
        'data-cluster="' + escapeHtml(cluster) + '" data-field="' + f.key + '" value="' + cfg[f.key] + '" /></td>'
      );
    }).join("");
    return "<tr><td><strong>" + escapeHtml(cluster) + "</strong></td>" + cells + "</tr>";
  }).join("") + "</tbody>";

  table.innerHTML = thead + tbody;

  table.querySelectorAll(".vendas-cluster-input").forEach(function (input) {
    input.addEventListener("input", function () {
      var cluster = input.dataset.cluster;
      var field = input.dataset.field;
      vendasCurrentStudy.premissas.clusters[cluster][field] = Number(input.value) || 0;
    });
  });
}

function runVendasSetorizarClick() {
  vendasCurrentStudy.premissas.cargaHorariaMaxSetor = Number(document.getElementById("vendas-carga-max").value) || 0;
  vendasCurrentStudy.premissas.raioMaximoAtendimento = Number(document.getElementById("vendas-raio-max").value) || 0;
  vendasCurrentStudy.premissas.ignorarEstoqueZero = document.getElementById("vendas-ignorar-estoque").checked;

  var result = runVendasSectorization(
    vendasCurrentStudy.pdvRows,
    vendasCurrentStudy.colaboradorRows,
    vendasCurrentStudy.rotaRows,
    vendasCurrentStudy.premissas
  );

  vendasCurrentStudy.setores = result.sectors;
  vendasCurrentStudy.roteirizado = false;

  updateVendasStudy(vendasCurrentStudy).catch(function (error) {
    console.error("Error saving vendas sectorization:", error);
  });

  renderVendasMapPins();
  if (isVendasResumoPanelOpen()) {
    renderVendasResumoContent();
  }

  var message = "Setorização concluída: " + result.sectors.length + " setor(es) criado(s).";
  if (result.excludedStockCount > 0) {
    message += " " + result.excludedStockCount + " loja(s) excluída(s) por estoque zero.";
  }
  if (result.unmappedMacroCount > 0) {
    message += " " + result.unmappedMacroCount + " loja(s) com Macro Regiao não reconhecida (agrupadas em \"Não Mapeado\").";
  }
  window.alert(message);
}

/**
 * "Replicar Setor da planilha": reconstrói SOMENTE os setores vindos da
 * coluna "Setor" (replicarVendasSetorDaPlanilha, js/vendas-sectorization.js)
 * — desfaz qualquer edição manual feita depois no mapa (Desenhar/Atribuir/
 * Dividir) para essas lojas especificamente, sem recalcular nem tocar em
 * nenhum setor automático. Útil quando o usuário mexeu manualmente nos
 * setores e quer voltar só a parte vinda da planilha ao que ela dizia,
 * sem perder os ajustes manuais feitos no resto do mapa (que um "Setorizar"
 * completo recalcularia do zero).
 */
function runVendasReplicarSetorClick() {
  if (!vendasCurrentStudy.setores || vendasCurrentStudy.setores.length === 0) {
    window.alert("Rode a Setorização antes de replicar o Setor da planilha.");
    return;
  }

  var rebuilt = replicarVendasSetorDaPlanilha(
    vendasCurrentStudy.pdvRows,
    vendasCurrentStudy.setores,
    vendasCurrentStudy.premissas
  );

  if (!rebuilt) {
    window.alert("Nenhuma loja com a coluna \"Setor\" preenchida na planilha.");
    return;
  }

  vendasCurrentStudy.setores = rebuilt.sectors;
  vendasCurrentStudy.roteirizado = false;

  updateVendasStudy(vendasCurrentStudy).catch(function (error) {
    console.error("Error replicating vendas Setor column:", error);
  });

  renderVendasMapPins();
  if (isVendasResumoPanelOpen()) {
    renderVendasResumoContent();
  }

  var message = rebuilt.manualRowCount + " loja(s) com Setor preenchido foram reagrupadas conforme a planilha.";
  if (rebuilt.orphanedCount > 0) {
    message += " " + rebuilt.orphanedCount + " loja(s) que tinham sido atribuídas manualmente a esses setores ficaram sem setor (use \"Atribuir ao setor\" para realocá-las).";
  }
  message += " Rode Roteirizar novamente.";
  window.alert(message);
}

function runVendasRoteirizarClick() {
  if (!vendasCurrentStudy.setores || vendasCurrentStudy.setores.length === 0) {
    window.alert("Rode a Setorização antes de roteirizar.");
    return;
  }

  // Same sync as runVendasSetorizarClick: without this, Roteirizar reused
  // whatever cargaHorariaMaxSetor was in memory from the last Setorizar
  // click (or from the study as loaded) — so editing "Carga horária
  // máxima dos setores" and clicking Roteirizar directly, without
  // re-running Setorizar first, silently kept dividing each day's load
  // by the OLD value instead of the one currently shown on screen.
  vendasCurrentStudy.premissas.cargaHorariaMaxSetor = Number(document.getElementById("vendas-carga-max").value) || 0;
  vendasCurrentStudy.premissas.considerarAlmoco = document.getElementById("vendas-considerar-almoco").checked;

  runVendasRoteirizacao(vendasCurrentStudy.pdvRows, vendasCurrentStudy.setores, vendasCurrentStudy.premissas);
  vendasCurrentStudy.roteirizado = true;

  updateVendasStudy(vendasCurrentStudy).catch(function (error) {
    console.error("Error saving vendas roteirização:", error);
  });

  if (isVendasRoteirosPanelOpen()) {
    renderVendasRoteirosContent();
  } else {
    openVendasRoteirosPanel();
  }

  window.alert("Roteirização concluída para todos os setores.");
}

/* ---------- Export ---------- */

function initVendasExportTool() {
  document.getElementById("vendas-btn-exportar").addEventListener("click", function () {
    if (!vendasCurrentStudy.roteirizado) {
      window.alert("Rode a Roteirização antes de exportar.");
      return;
    }
    var aoa = buildVendasExportAoA(vendasCurrentStudy);
    var worksheet = XLSX.utils.aoa_to_sheet(aoa);
    var workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Roteirização Vendas");

    var safeName = String(vendasCurrentStudy.nome || "estudo").replace(/[\\/:*?"<>|]/g, "-");
    XLSX.writeFile(workbook, "Roteirização Vendas - " + safeName + ".xlsx");
  });
}

/* ---------- Resumo panel ---------- */

function isVendasResumoPanelOpen() {
  return document.getElementById("vendas-resumo-panel").classList.contains("is-open");
}

function toggleVendasResumoPanel() {
  if (isVendasResumoPanelOpen()) {
    closeVendasResumoPanel();
  } else {
    closeVendasRoteirosPanel();
    openVendasResumoPanel();
  }
}

function openVendasResumoPanel() {
  renderVendasResumoContent();
  document.getElementById("vendas-resumo-panel").classList.add("is-open");
}

function closeVendasResumoPanel() {
  document.getElementById("vendas-resumo-panel").classList.remove("is-open");
}

function renderVendasResumoContent() {
  var container = document.getElementById("vendas-resumo-table-wrap");
  vendasResumoReportHandle = renderVendasReport(container, vendasCurrentStudy, {
    onSectorClick: focusVendasSector
  });
}

/* ---------- Roteiros panel ---------- */

function isVendasRoteirosPanelOpen() {
  return document.getElementById("vendas-roteiros-panel").classList.contains("is-open");
}

function toggleVendasRoteirosPanel() {
  if (isVendasRoteirosPanelOpen()) {
    closeVendasRoteirosPanel();
  } else {
    closeVendasResumoPanel();
    openVendasRoteirosPanel();
  }
}

function openVendasRoteirosPanel() {
  renderVendasRoteirosContent();
  document.getElementById("vendas-roteiros-panel").classList.add("is-open");
}

function closeVendasRoteirosPanel() {
  document.getElementById("vendas-roteiros-panel").classList.remove("is-open");
}

function renderVendasRoteirosContent() {
  var select = document.getElementById("vendas-roteiros-setor-select");
  var sectors = vendasCurrentStudy.setores || [];

  select.innerHTML = sectors.map(function (sector) {
    return '<option value="' + sector.number + '">' + escapeHtml(sector.rota || sector.label) + "</option>";
  }).join("");

  select.onchange = function () {
    populateVendasRoteirosDiaSelect();
    renderVendasRoteirosTable();
  };
  populateVendasRoteirosDiaSelect();
  renderVendasRoteirosTable();
}

/** Visits of one sector, flattened to one { row, visit } entry per visit, optionally narrowed to a single day. */
function getVendasSectorVisits(sectorNumber, day) {
  var items = [];
  vendasCurrentStudy.pdvRows.forEach(function (row) {
    if (row.SETOR_VENDAS !== sectorNumber || !row.VISITAS_VENDAS) {
      return;
    }
    row.VISITAS_VENDAS.forEach(function (visit) {
      if (!day || visit.day === day) {
        items.push({ row: row, visit: visit });
      }
    });
  });
  return items;
}

/** Fills the "Dia" picker with the days (in VENDAS_WEEK_DAYS order) that the selected sector actually has visits on. */
function populateVendasRoteirosDiaSelect() {
  var sectorSelect = document.getElementById("vendas-roteiros-setor-select");
  var sectorNumber = Number(sectorSelect.value);
  var diaSelect = document.getElementById("vendas-roteiros-dia-select");
  var previousValue = diaSelect.value;

  var seen = {};
  getVendasSectorVisits(sectorNumber).forEach(function (item) {
    seen[item.visit.day] = true;
  });
  var days = VENDAS_WEEK_DAYS.filter(function (day) { return seen[day]; });

  diaSelect.innerHTML = days.map(function (day) {
    return '<option value="' + escapeHtml(day) + '">' + escapeHtml(day) + "</option>";
  }).join("");

  if (days.indexOf(previousValue) !== -1) {
    diaSelect.value = previousValue;
  }
}

function renderVendasRoteirosTable() {
  var select = document.getElementById("vendas-roteiros-setor-select");
  var sectorNumber = Number(select.value);
  var container = document.getElementById("vendas-roteiros-table-wrap");

  var rows = getVendasSectorVisits(sectorNumber);

  if (rows.length === 0) {
    container.innerHTML = '<div class="empty-state">Nenhuma roteirização realizada ainda para esse setor.</div>';
    return;
  }

  rows.sort(function (a, b) {
    var dayDiff = VENDAS_WEEK_DAYS.indexOf(a.visit.day) - VENDAS_WEEK_DAYS.indexOf(b.visit.day);
    if (dayDiff !== 0) return dayDiff;
    return (a.visit.order || 0) - (b.visit.order || 0);
  });

  var rowsHtml = rows.map(function (item) {
    var cicloHtml = item.row.__CICLO_VENDAS === "Quinzenal"
      ? ' <span class="field-hint">(Quinzenal — Semana ' + item.row.__SEMANA_CICLO + ")</span>"
      : "";
    return (
      "<tr>" +
      "<td>" + escapeHtml(item.visit.day) + "</td>" +
      "<td>" + (item.visit.order || "") + "</td>" +
      "<td>" + escapeHtml(item.row["Ponto de Venda"] || "—") + cicloHtml + "</td>" +
      "<td>" + escapeHtml(item.row.__CLUSTER || "—") + "</td>" +
      "<td>" + escapeHtml(item.visit.entrada || "—") + "</td>" +
      "<td>" + escapeHtml(item.visit.saida || "—") + "</td>" +
      "</tr>"
    );
  }).join("");

  container.innerHTML =
    '<table class="data-table">' +
    "<thead><tr><th>Dia</th><th>Ordem</th><th>Ponto de Venda</th><th>Cluster</th><th>Entrada</th><th>Saída</th></tr></thead>" +
    "<tbody>" + rowsHtml + "</tbody>" +
    "</table>";
}

/**
 * Reverses the visiting order of every store the selected sector has on
 * the selected day — last stop becomes first, first becomes last — and
 * recomputes each one's Entrada/Saída from the day's own start time
 * onward (see getVendasDayStartTime — which Turno/variante start time
 * applies depends on whether the reversed sequence now starts at a street
 * store, and on this sector's own escala variante/Magazine Luiza status —
 * same lookup runVendasRoteirizacao itself uses) using its own (unchanged)
 * visit duration, exactly like a fresh Roteirizar would for that day. A
 * manual override for when the proximity-based order isn't the sequence
 * the promoter actually wants to drive (e.g. starting from the farthest
 * point and working back toward home at the end of the day).
 */
function runVendasInverterOrdemClick() {
  var sectorSelect = document.getElementById("vendas-roteiros-setor-select");
  var diaSelect = document.getElementById("vendas-roteiros-dia-select");
  var sectorNumber = Number(sectorSelect.value);
  var day = diaSelect.value;

  if (!isFilled(sectorNumber) || !day) {
    window.alert("Escolha um setor e um dia com lojas roteirizadas para inverter a ordem.");
    return;
  }

  var items = getVendasSectorVisits(sectorNumber, day);
  if (items.length < 2) {
    window.alert("É necessário ao menos 2 visitas nesse dia para inverter a ordem.");
    return;
  }

  items.sort(function (a, b) { return (a.visit.order || 0) - (b.visit.order || 0); });
  items.reverse();

  var sector = vendasCurrentStudy.setores.filter(function (s) { return s.number === sectorNumber; })[0];
  var variantBySectorNumber = resolveVendasVariantBySector(vendasCurrentStudy.setores, vendasCurrentStudy.premissas);
  var dayPlan = getVendasSectorDayPlan(sector, variantBySectorNumber[sectorNumber], vendasCurrentStudy.premissas);

  var currentTime = getVendasDayStartTime(items[0].row, day, dayPlan.horaInicioRua, dayPlan.horaInicioOutros);
  items.forEach(function (item, index) {
    item.visit.order = index + 1;
    item.visit.entrada = currentTime;
    item.visit.saida = addHoursToTime(currentTime, item.visit.duracao);
    currentTime = item.visit.saida;
  });

  updateVendasStudy(vendasCurrentStudy).catch(function (error) {
    console.error("Error saving inverted visit order:", error);
  });

  renderVendasRoteirosTable();
}

/* ---------- Filtro por região ---------- */

var vendasRegiaoFiltro = null;

function vendasNaRegiao(row) {
  return !vendasRegiaoFiltro || vendasRegiaoFiltro.visivel(row["Estado"], row["Cidade"]);
}

function initVendasFiltroRegiao() {
  vendasRegiaoFiltro = criarFiltroRegiao({
    container: document.getElementById("vendas-regiao-filtro"),
    itens: function () {
      return vendasCurrentStudy.pdvRows.map(function (row) { return { uf: row["Estado"], cidade: row["Cidade"] }; });
    },
    aoMudar: function () {
      clearVendasDrawSelection();
      renderVendasMapPins();

      var pontos = vendasCurrentStudy.pdvRows
        .filter(vendasNaRegiao)
        .map(function (row) { return parseCoordenadas(row["Coordenadas"]); })
        .filter(Boolean)
        .map(function (c) { return [c.lat, c.lon]; });
      if (pontos.length > 0) {
        vendasMapInstance.fitBounds(pontos, { padding: [30, 30], maxZoom: 14 });
      }
    }
  });
}

/* ---------- Map ---------- */

function initVendasMap() {
  vendasMapInstance = L.map("vendas-mapa-canvas", { zoomControl: true, dragging: true }).setView([-14.235, -51.925], 4);

  L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?key=cb1_440o_1_ea8bb55dea996152fbf70e89", {
    attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
    maxZoom: 19
  }).addTo(vendasMapInstance);

  var coordinates = vendasCurrentStudy.pdvRows
    .map(function (row) { return parseCoordenadas(row["Coordenadas"]); })
    .filter(Boolean)
    .map(function (c) { return [c.lat, c.lon]; });

  if (coordinates.length > 0) {
    vendasMapInstance.fitBounds(coordinates, { padding: [30, 30] });
  }

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") {
      return;
    }
    vendasMapInstance.closePopup();
    if (vendasIsDrawMode) {
      setVendasDrawMode(false);
    }
    if (vendasIsMeasureMode) {
      setVendasMeasureMode(false);
      clearVendasMeasureLayer();
    }
    if (vendasSectorHighlightLayer) {
      vendasMapInstance.removeLayer(vendasSectorHighlightLayer);
      vendasSectorHighlightLayer = null;
    }
    if (vendasRoutingControl) {
      vendasMapInstance.removeControl(vendasRoutingControl);
      vendasRoutingControl = null;
    }
    hideVendasRouteSummary();
    clearVendasDrawSelection();
  });
}

function renderVendasMapPins() {
  if (vendasMarkerLayer) {
    vendasMapInstance.removeLayer(vendasMarkerLayer);
  }
  vendasMarkerLayer = L.layerGroup();

  var skipped = 0;
  var hasSetores = vendasCurrentStudy.setores && vendasCurrentStudy.setores.length > 0;

  vendasCurrentStudy.pdvRows.forEach(function (row) {
    if (!vendasNaRegiao(row)) {
      return;
    }
    var coords = parseCoordenadas(row["Coordenadas"]);
    if (!coords) {
      skipped++;
      return;
    }

    var color = getVendasRowPinColor(row, hasSetores);

    L.circleMarker([coords.lat, coords.lon], {
      radius: 6,
      color: color,
      weight: 2,
      fillColor: color,
      fillOpacity: 0.85
    })
      .bindTooltip(escapeHtml(String(row["Ponto de Venda"] || "Loja")))
      .bindPopup(buildVendasStorePopupHtml(row, hasSetores))
      .on("click", function () {
        if (isVendasResumoPanelOpen() && vendasResumoReportHandle && isFilled(row.SETOR_VENDAS)) {
          vendasResumoReportHandle.highlightSector(row.SETOR_VENDAS);
        }
      })
      .addTo(vendasMarkerLayer);
  });

  vendasMarkerLayer.addTo(vendasMapInstance);
  updateVendasPinsWarning(skipped);
}

function getVendasRowPinColor(row, hasSetores) {
  if (row.__EXCLUIDA_ESTOQUE) {
    return VENDAS_EXCLUDED_COLOR;
  }
  if (!hasSetores || !isFilled(row.SETOR_VENDAS)) {
    return VENDAS_UNASSIGNED_COLOR;
  }
  var sector = vendasCurrentStudy.setores.filter(function (s) { return s.number === row.SETOR_VENDAS; })[0];
  return sector ? sector.color : VENDAS_UNASSIGNED_COLOR;
}

function buildVendasStorePopupHtml(row, hasSetores) {
  var sectorLabel = "—";
  if (hasSetores && isFilled(row.SETOR_VENDAS)) {
    var sector = vendasCurrentStudy.setores.filter(function (s) { return s.number === row.SETOR_VENDAS; })[0];
    sectorLabel = sector ? (sector.rota || sector.label) : "—";
  }

  var fields = [
    { label: "Ponto de Venda", value: row["Ponto de Venda"] },
    { label: "Cluster", value: row["Cluster"] },
    { label: "Macro Regional", value: row["Macro Regiao"] },
    { label: "Setor / Rota", value: sectorLabel },
    { label: "Estoque total", value: row["Estoque total"] },
    { label: "Freq. semanal", value: row.FREQ_SEMANAL },
    { label: "Tempo visita", value: row.TEMPO_VISITA_CALC },
    { label: "Visitas a mais?", value: row.__FREQ_AUMENTADA ? "Sim" : (isFilled(row.FREQ_SEMANAL) ? "Não" : null) },
    { label: "Tempo a mais?", value: row.__TEMPO_AUMENTADO ? "Sim" : (isFilled(row.TEMPO_VISITA_CALC) ? "Não" : null) },
    { label: "Ciclo de atendimento", value: row.__CICLO_VENDAS === "Quinzenal" ? ("Quinzenal (Semana " + row.__SEMANA_CICLO + ")") : row.__CICLO_VENDAS }
  ];

  var rowsHtml = fields.map(function (field) {
    var display = isFilled(field.value) ? escapeHtml(String(field.value)) : "—";
    return (
      '<div class="store-popup-row">' +
      '<span class="store-popup-label">' + escapeHtml(field.label) + "</span>" +
      '<span class="store-popup-value">' + display + "</span>" +
      "</div>"
    );
  }).join("");

  return '<div class="store-popup">' + rowsHtml + "</div>";
}

function focusVendasSector(sector) {
  var coords = vendasCurrentStudy.pdvRows
    .filter(function (row) { return row.SETOR_VENDAS === sector.number; })
    .map(function (row) { return parseCoordenadas(row["Coordenadas"]); })
    .filter(Boolean)
    .map(function (c) { return [c.lat, c.lon]; });

  if (coords.length === 0) {
    return;
  }

  if (vendasSectorHighlightLayer) {
    vendasMapInstance.removeLayer(vendasSectorHighlightLayer);
  }
  vendasSectorHighlightLayer = L.layerGroup();

  coords.forEach(function (coord) {
    L.circleMarker(coord, {
      radius: 13,
      color: sector.color,
      weight: 3,
      fillOpacity: 0,
      opacity: 0.9
    }).addTo(vendasSectorHighlightLayer);
  });

  vendasSectorHighlightLayer.addTo(vendasMapInstance);

  var panelOpen = isVendasResumoPanelOpen();
  var panelWidth = panelOpen ? document.getElementById("vendas-resumo-panel").offsetWidth : 0;

  if (coords.length === 1) {
    vendasMapInstance.setView(coords[0], Math.max(vendasMapInstance.getZoom(), 13), { animate: true });
  } else {
    vendasMapInstance.fitBounds(coords, {
      paddingTopLeft: [panelWidth + 30, 30],
      paddingBottomRight: [30, 30]
    });
  }
}

/** The sector's allocated colaborador's home location, for home-leg
    waypoints on "Ver rota no mapa" — same idea as getSectorHomeLocation in
    js/mapa.js, just keyed by colaborador NAME (vendas has no colaborador id)
    matched against the Colaborador tab's own rows. null when the sector has
    no colaborador assigned or that colaborador has no coordinates. */
function getVendasSectorHomeLocation(sectorNumber) {
  var sector = (vendasCurrentStudy.setores || []).filter(function (s) { return s.number === sectorNumber; })[0];
  if (!sector || !isFilled(sector.colaborador)) {
    return null;
  }

  var colaborador = (vendasCurrentStudy.colaboradorRows || []).filter(function (c) {
    return normalizeHeader(c["Colaborador"]) === normalizeHeader(sector.colaborador);
  })[0];
  if (!colaborador || !isFilled(colaborador["Latitude"]) || !isFilled(colaborador["Longitude"])) {
    return null;
  }

  return {
    latLng: L.latLng(colaborador["Latitude"], colaborador["Longitude"]),
    nome: String(colaborador["Colaborador"] || "Colaborador")
  };
}

/** 2.5 -> "2h30", 0.75 -> "45 min" — same idea as formatHoursAsHm in js/mapa.js. */
function formatVendasHoursAsHm(hours) {
  var totalMinutes = Math.round((hours || 0) * 60);
  var wholeHours = Math.floor(totalMinutes / 60);
  var minutes = totalMinutes % 60;

  if (wholeHours === 0) {
    return minutes + " min";
  }
  if (minutes === 0) {
    return wholeHours + "h";
  }
  return wholeHours + "h" + (minutes < 10 ? "0" + minutes : String(minutes));
}

function showVendasRouteSummary(info) {
  var serviceHours = info.dayItems.reduce(function (sum, item) {
    return sum + (item.visit.duracao || 0);
  }, 0);

  var rows = [
    ["Setor / dia", (info.sector.rota || info.sector.label) + " · " + info.day],
    ["Lojas no dia", String(info.dayItems.length)],
    ["Distância percorrida", (Math.round(info.distanceKm * 10) / 10).toLocaleString("pt-BR") + " km"],
    ["Tempo de deslocamento", formatVendasHoursAsHm(info.travelHours)],
    ["Tempo em atendimento", formatVendasHoursAsHm(serviceHours)],
    [
      "Trechos de casa",
      info.home ? "Incluídos (" + escapeHtml(info.home.nome) + ")" : "Não incluídos — setor sem colaborador alocado"
    ]
  ];

  document.getElementById("vendas-route-summary-list").innerHTML = rows.map(function (pair) {
    return "<li><span>" + escapeHtml(pair[0]) + "</span><strong>" + pair[1] + "</strong></li>";
  }).join("");

  document.getElementById("vendas-route-summary").hidden = false;
}

function hideVendasRouteSummary() {
  document.getElementById("vendas-route-summary").hidden = true;
}

/**
 * Draws the selected setor's visiting-order route for the selected day on
 * the map, via Leaflet Routing Machine / OSRM — same approach as "Ver rota
 * no mapa" in js/mapa.js. Reads straight from getVendasSectorVisits (the
 * VISITAS_VENDAS-based equivalent of js/routing.js's getSectorDayRows), so
 * it works the same whether that day's visits are plain weekly ones,
 * quinzenal stores (still just a normal visit on the week they're served —
 * ROTEIRO_SLOTS' "week" concept has no vendas equivalent, nothing extra to
 * filter here) or a store split into pré/pós-almoço (2 separate {row,
 * visit} entries, drawn as 2 waypoints at the same spot — harmless, OSRM
 * treats that as a zero-distance hop).
 */
function runVendasVerRotaClick() {
  var sectorNumber = Number(document.getElementById("vendas-roteiros-setor-select").value);
  var day = document.getElementById("vendas-roteiros-dia-select").value;

  if (!isFilled(sectorNumber) || !day) {
    window.alert("Escolha um setor e um dia com lojas roteirizadas.");
    return;
  }

  var sector = (vendasCurrentStudy.setores || []).filter(function (s) { return s.number === sectorNumber; })[0];

  var dayItems = getVendasSectorVisits(sectorNumber, day).filter(function (item) {
    return isFilled(item.row.__LAT) && isFilled(item.row.__LON);
  });
  dayItems.sort(function (a, b) { return (a.visit.order || 0) - (b.visit.order || 0); });

  if (dayItems.length < 2) {
    window.alert("São necessárias pelo menos 2 visitas com coordenadas nesse dia para desenhar uma rota.");
    return;
  }

  var home = getVendasSectorHomeLocation(sectorNumber);

  var waypoints = dayItems.map(function (item) {
    return L.latLng(item.row.__LAT, item.row.__LON);
  });
  if (home) {
    waypoints.unshift(home.latLng);
    waypoints.push(home.latLng);
  }

  if (vendasRoutingControl) {
    vendasMapInstance.removeControl(vendasRoutingControl);
    vendasRoutingControl = null;
  }

  vendasRoutingControl = L.Routing.control({
    waypoints: waypoints,
    router: L.Routing.osrmv1({ serviceUrl: "https://router.project-osrm.org/route/v1" }),
    routeWhileDragging: false,
    draggableWaypoints: false,
    addWaypoints: false,
    fitSelectedRoutes: true,
    show: false,
    lineOptions: {
      styles: [{ color: "#1b1fd6", weight: 4, opacity: 0.85 }]
    },
    createMarker: function (index) {
      var lastIndex = waypoints.length - 1;

      if (home && (index === 0 || index === lastIndex)) {
        return L.marker(waypoints[index], {
          icon: L.divIcon({
            className: "route-home-marker",
            html: "🏠",
            iconSize: [26, 26],
            iconAnchor: [13, 13]
          })
        }).bindTooltip(
          (index === 0 ? "Saída de casa — " : "Retorno para casa — ") + escapeHtml(home.nome)
        );
      }

      var storeIndex = home ? index - 1 : index;
      var row = dayItems[storeIndex].row;

      return L.marker(waypoints[index], {
        icon: L.divIcon({
          className: "route-order-marker",
          html: String(storeIndex + 1),
          iconSize: [24, 24],
          iconAnchor: [12, 12]
        })
      }).bindTooltip(
        String(storeIndex + 1) + "º - " + escapeHtml(String(row["Ponto de Venda"] || "Loja"))
      );
    }
  }).addTo(vendasMapInstance);

  vendasRoutingControl.on("routesfound", function (event) {
    var route = event.routes && event.routes[0];
    if (!route || !route.summary) {
      return;
    }
    showVendasRouteSummary({
      sector: sector || { number: sectorNumber, label: "Setor " + sectorNumber },
      day: day,
      dayItems: dayItems,
      home: home,
      distanceKm: route.summary.totalDistance / 1000,
      travelHours: route.summary.totalTime / 3600
    });
  });

  vendasRoutingControl.on("routingerror", function () {
    hideVendasRouteSummary();
    window.alert(
      "Não foi possível calcular a rota pelas vias (serviço OSRM indisponível ou limite de uso atingido). Tente novamente em instantes."
    );
  });
}

function updateVendasPinsWarning(skippedCount) {
  var el = document.getElementById("vendas-pins-warning");
  if (skippedCount > 0) {
    el.hidden = false;
    el.textContent = skippedCount + " loja(s) sem coordenadas não aparecem no mapa.";
  } else {
    el.hidden = true;
  }
}

/* ---------- Desenhar (freehand lasso selection on the map) ---------- */

function initVendasDrawTool() {
  document.getElementById("vendas-btn-desenhar").addEventListener("click", function () {
    setVendasDrawMode(!vendasIsDrawMode);
  });

  document.getElementById("vendas-btn-apagar").addEventListener("click", clearVendasDrawSelection);

  vendasMapInstance.on("mousedown", onVendasDrawStart);
  vendasMapInstance.on("mousemove", onVendasDrawMove);
  vendasMapInstance.on("mouseup", onVendasDrawEnd);
}

function setVendasDrawMode(enabled) {
  if (enabled && vendasIsMeasureMode) {
    setVendasMeasureMode(false);
  }

  vendasIsDrawMode = enabled;
  vendasIsDrawing = false;

  var button = document.getElementById("vendas-btn-desenhar");
  button.classList.toggle("is-active", enabled);
  vendasMapInstance.dragging[enabled ? "disable" : "enable"]();
  vendasMapInstance.getContainer().style.cursor = enabled ? "crosshair" : "";
}

function onVendasDrawStart(event) {
  if (!vendasIsDrawMode) {
    return;
  }
  if (vendasDrawPolygon) {
    vendasMapInstance.removeLayer(vendasDrawPolygon);
  }

  vendasIsDrawing = true;
  vendasDrawPoints = [event.latlng];
  vendasDrawPolygon = L.polygon(vendasDrawPoints, {
    color: "#1b1fd6",
    weight: 2,
    fillColor: "#1b1fd6",
    fillOpacity: 0.12,
    smoothFactor: 0
  }).addTo(vendasMapInstance);
}

function onVendasDrawMove(event) {
  if (!vendasIsDrawMode || !vendasIsDrawing || !vendasDrawPolygon) {
    return;
  }
  vendasDrawPoints.push(event.latlng);
  vendasDrawPolygon.setLatLngs(vendasDrawPoints);
}

function onVendasDrawEnd() {
  if (!vendasIsDrawMode || !vendasIsDrawing) {
    return;
  }
  vendasIsDrawing = false;

  if (vendasDrawPoints.length < 3) {
    clearVendasDrawSelection();
    setVendasDrawMode(false);
    return;
  }

  closeVendasDrawShape();

  var selectedRows = vendasCurrentStudy.pdvRows.filter(function (row) {
    if (!vendasNaRegiao(row)) {
      return false;
    }
    var coords = parseCoordenadas(row["Coordenadas"]);
    if (!coords) {
      return false;
    }
    return isVendasPointInPolygon({ lat: coords.lat, lng: coords.lon }, vendasDrawPoints);
  });

  vendasLastSelectedRows = selectedRows;
  showVendasSelectionStats(selectedRows);
  setVendasDrawMode(false);
}

function closeVendasDrawShape() {
  var firstPoint = vendasDrawPoints[0];
  vendasDrawPoints.push(L.latLng(firstPoint.lat, firstPoint.lng));
  vendasDrawPolygon.setLatLngs(vendasDrawPoints);
}

function clearVendasDrawSelection() {
  if (vendasDrawPolygon) {
    vendasMapInstance.removeLayer(vendasDrawPolygon);
    vendasDrawPolygon = null;
  }
  vendasDrawPoints = [];
  vendasLastSelectedRows = [];
  document.getElementById("vendas-selection-stats").hidden = true;
}

function showVendasSelectionStats(selectedRows) {
  var el = document.getElementById("vendas-selection-stats");

  if (selectedRows.length === 0) {
    el.hidden = false;
    el.textContent = "Nenhuma loja dentro da área desenhada.";
    return;
  }

  var totalHours = selectedRows.reduce(function (sum, row) {
    return sum + (row.CARGA_SEMANAL || 0);
  }, 0);
  var max = vendasCurrentStudy.premissas.cargaHorariaMaxSetor || VENDAS_DEFAULT_CARGA_HORARIA_SEMANAL;
  var suggestedSectors = Math.max(1, Math.ceil(totalHours / max));

  el.hidden = false;
  el.textContent =
    selectedRows.length + " loja(s) selecionada(s) · " +
    (Math.round(totalHours * 10) / 10) + "h totais · " +
    "sugestão: " + suggestedSectors + " setor(es) (÷" + max + "h)";
}

/** Point-in-polygon (winding number rule), same algorithm as the operational Mapa tool. */
function isVendasPointInPolygon(point, polygonPoints) {
  var x = point.lng;
  var y = point.lat;
  var windingNumber = 0;

  for (var i = 0; i < polygonPoints.length; i++) {
    var current = polygonPoints[i];
    var next = polygonPoints[(i + 1) % polygonPoints.length];

    if (current.lat <= y) {
      if (next.lat > y && isVendasLeftOfLine(current, next, x, y) > 0) {
        windingNumber++;
      }
    } else if (next.lat <= y && isVendasLeftOfLine(current, next, x, y) < 0) {
      windingNumber--;
    }
  }

  return windingNumber !== 0;
}

function isVendasLeftOfLine(a, b, x, y) {
  return (b.lng - a.lng) * (y - a.lat) - (x - a.lng) * (b.lat - a.lat);
}

/* ---------- Medir distância (distance between two clicked points) ---------- */

function initVendasMeasureTool() {
  document.getElementById("vendas-btn-medir").addEventListener("click", function () {
    setVendasMeasureMode(!vendasIsMeasureMode);
  });

  vendasMapInstance.on("click", onVendasMeasureClick);
}

function setVendasMeasureMode(enabled) {
  if (enabled && vendasIsDrawMode) {
    setVendasDrawMode(false);
  }

  vendasIsMeasureMode = enabled;
  vendasMeasurePointA = null;

  var button = document.getElementById("vendas-btn-medir");
  button.classList.toggle("is-active", enabled);
  vendasMapInstance.getContainer().style.cursor = enabled ? "crosshair" : "";

  if (enabled) {
    clearVendasMeasureLayer();
    document.getElementById("vendas-measure-stats").hidden = true;
  }
}

function onVendasMeasureClick(event) {
  if (!vendasIsMeasureMode) {
    return;
  }

  if (!vendasMeasurePointA) {
    vendasMeasurePointA = event.latlng;
    clearVendasMeasureLayer();
    vendasMeasureLayer = L.layerGroup().addTo(vendasMapInstance);
    L.circleMarker(vendasMeasurePointA, {
      radius: 6, color: "#1b1fd6", weight: 2, fillColor: "#1b1fd6", fillOpacity: 0.9
    }).addTo(vendasMeasureLayer);
    return;
  }

  var pointB = event.latlng;

  L.circleMarker(pointB, {
    radius: 6, color: "#1b1fd6", weight: 2, fillColor: "#1b1fd6", fillOpacity: 0.9
  }).addTo(vendasMeasureLayer);

  L.polyline([vendasMeasurePointA, pointB], {
    color: "#1b1fd6", weight: 2, dashArray: "6, 6"
  }).addTo(vendasMeasureLayer);

  var distanceKm = haversineDistanceKm(vendasMeasurePointA.lat, vendasMeasurePointA.lng, pointB.lat, pointB.lng);
  showVendasMeasureResult(distanceKm);

  setVendasMeasureMode(false);
}

function showVendasMeasureResult(distanceKm) {
  var el = document.getElementById("vendas-measure-stats");
  el.hidden = false;
  el.textContent = "Distância: " + Math.round(distanceKm * 100) / 100 + " km";
}

function clearVendasMeasureLayer() {
  if (vendasMeasureLayer) {
    vendasMapInstance.removeLayer(vendasMeasureLayer);
    vendasMeasureLayer = null;
  }
}

/* ---------- Dividir (splits the Desenhar selection into N new sectors,
   geographically balanced by proximity — same heuristic used by
   Setorizar, via growBalancedSectors in js/vendas-sectorization.js) --- */

function initVendasDividirTool() {
  document.getElementById("vendas-btn-dividir").addEventListener("click", runVendasDividirClick);
}

function runVendasDividirClick() {
  if (!vendasCurrentStudy.setores || vendasCurrentStudy.setores.length === 0) {
    window.alert("Rode a Setorização antes de usar as ferramentas de ajuste manual.");
    return;
  }

  var qtd = Math.floor(Number(document.getElementById("vendas-dividir-qtd").value));

  if (!qtd || qtd < 1) {
    window.alert("Informe uma quantidade de setores válida.");
    return;
  }
  if (vendasLastSelectedRows.length === 0) {
    window.alert('Use o botão "Desenhar" para selecionar lojas no mapa antes de dividir.');
    return;
  }
  if (vendasLastSelectedRows.length < qtd) {
    window.alert("A seleção tem " + vendasLastSelectedRows.length + " loja(s), menos que os " + qtd + " setor(es) pedidos.");
    return;
  }

  var affectedOldSectorNumbers = {};
  vendasLastSelectedRows.forEach(function (row) {
    if (isFilled(row.SETOR_VENDAS)) {
      affectedOldSectorNumbers[row.SETOR_VENDAS] = true;
    }
  });

  var geoRows = vendasLastSelectedRows.filter(function (row) { return !row.__SEM_COORD; });
  var flatRows = vendasLastSelectedRows.filter(function (row) { return row.__SEM_COORD; });

  if (geoRows.length < qtd) {
    window.alert("Apenas " + geoRows.length + " loja(s) da seleção têm coordenadas válidas — não é possível formar " + qtd + " setor(es) geográficos.");
    return;
  }

  var cargaMax = vendasCurrentStudy.premissas.cargaHorariaMaxSetor;
  var raioMax = vendasCurrentStudy.premissas.raioMaximoAtendimento;

  var groups = formarBlocos(geoRows, {
    quantidade: qtd,
    peso: function (row) { return row.CARGA_SEMANAL; },
    posicao: function (row) {
      var c = parseCoordenadas(row["Coordenadas"]);
      return { lat: c.lat, lon: c.lon };
    },
    regiao: function (row) { return chaveMesorregiao(row["Estado"], row["Cidade"]); },
    raioKm: raioMax
  });
  distributeFlatRowsRoundRobin(groups, flatRows);

  var nextNumber = getNextVendasSectorNumber();
  var colorIndex = vendasCurrentStudy.setores.length;

  groups.forEach(function (groupRows) {
    var hoursTotal = round1(sumGroupWeight(groupRows));
    var radiusKm = computeGroupRadiusKm(groupRows);
    groupRows.forEach(function (row) {
      row.SETOR_VENDAS = nextNumber;
    });

    vendasCurrentStudy.setores.push({
      number: nextNumber,
      label: "Setor " + nextNumber,
      rota: "Setor " + nextNumber,
      colaborador: "",
      macro: mostCommonVendasMacro(groupRows),
      uf: mostCommonUfFromVendasRows(groupRows),
      color: VENDAS_SECTOR_COLORS[colorIndex % VENDAS_SECTOR_COLORS.length],
      hoursTotal: hoursTotal,
      storeCount: groupRows.length,
      radiusKm: radiusKm,
      overloaded: computeVendasOverloaded(groupRows, hoursTotal, cargaMax),
      raioExcedido: computeVendasRaioExcedido(radiusKm, raioMax),
      semHcDeclarado: false,
      hcAcimaNecessario: true
    });

    colorIndex++;
    nextNumber++;
  });

  reconcileOldVendasSectors(Object.keys(affectedOldSectorNumbers).map(Number));

  updateVendasStudy(vendasCurrentStudy).catch(function (error) {
    console.error("Error saving vendas division into sectors:", error);
  });

  renderVendasMapPins();
  if (isVendasResumoPanelOpen()) {
    renderVendasResumoContent();
  }
  clearVendasDrawSelection();

  window.alert(groups.length + " novo(s) setor(es) criado(s) a partir da seleção." +
    (groups.length !== qtd ? "\n\n" + mensagemSetoresExtras(qtd, groups.length, raioMax) : ""));
}

/* ---------- Atribuir ao setor (moves the Desenhar selection into a chosen sector) ---------- */

function initVendasAtribuirTool() {
  document.getElementById("vendas-btn-atribuir").addEventListener("click", runVendasAtribuirClick);
}

function runVendasAtribuirClick() {
  if (!vendasCurrentStudy.setores || vendasCurrentStudy.setores.length === 0) {
    window.alert("Rode a Setorização antes de usar as ferramentas de ajuste manual.");
    return;
  }

  var targetNumber = Math.floor(Number(document.getElementById("vendas-atribuir-setor").value));

  if (!targetNumber || targetNumber < 1) {
    window.alert("Informe um número de setor válido.");
    return;
  }
  if (vendasLastSelectedRows.length === 0) {
    window.alert('Use o botão "Desenhar" para selecionar lojas no mapa antes de atribuir.');
    return;
  }

  var movedCount = vendasLastSelectedRows.length;
  var affectedOldSectorNumbers = {};
  vendasLastSelectedRows.forEach(function (row) {
    var currentNumber = row.SETOR_VENDAS;
    if (isFilled(currentNumber) && currentNumber !== targetNumber) {
      affectedOldSectorNumbers[currentNumber] = true;
    }
  });

  var targetSector = vendasCurrentStudy.setores.filter(function (s) { return s.number === targetNumber; })[0];

  if (!targetSector) {
    var colorIndex = vendasCurrentStudy.setores.length;
    targetSector = {
      number: targetNumber,
      label: "Setor " + targetNumber,
      rota: "Setor " + targetNumber,
      colaborador: "",
      macro: "",
      uf: "",
      color: VENDAS_SECTOR_COLORS[colorIndex % VENDAS_SECTOR_COLORS.length],
      hoursTotal: 0,
      storeCount: 0,
      radiusKm: 0,
      overloaded: false,
      raioExcedido: false,
      semHcDeclarado: false,
      hcAcimaNecessario: true
    };
    vendasCurrentStudy.setores.push(targetSector);
  }

  vendasLastSelectedRows.forEach(function (row) {
    row.SETOR_VENDAS = targetNumber;
  });

  recomputeVendasSectorAggregates(targetSector);
  reconcileOldVendasSectors(Object.keys(affectedOldSectorNumbers).map(Number));

  updateVendasStudy(vendasCurrentStudy).catch(function (error) {
    console.error("Error assigning vendas stores to sector:", error);
  });

  renderVendasMapPins();
  if (isVendasResumoPanelOpen()) {
    renderVendasResumoContent();
  }
  clearVendasDrawSelection();

  window.alert(movedCount + " loja(s) atribuída(s) ao setor " + targetNumber + ".");
}

/**
 * After moving stores out of their old sector, that sector's totals
 * would be stale; recompute them from whichever stores are still
 * there, or drop the sector entirely if none are left.
 */
function reconcileOldVendasSectors(oldNumbers) {
  oldNumbers.forEach(function (oldNumber) {
    var sector = vendasCurrentStudy.setores.filter(function (s) { return s.number === oldNumber; })[0];
    if (!sector) {
      return;
    }

    var remainingRows = vendasCurrentStudy.pdvRows.filter(function (row) { return row.SETOR_VENDAS === oldNumber; });

    if (remainingRows.length === 0) {
      vendasCurrentStudy.setores = vendasCurrentStudy.setores.filter(function (s) { return s.number !== oldNumber; });
      return;
    }

    recomputeVendasSectorAggregates(sector);
  });
}

function recomputeVendasSectorAggregates(sector) {
  var memberRows = vendasCurrentStudy.pdvRows.filter(function (row) { return row.SETOR_VENDAS === sector.number; });
  if (memberRows.length === 0) {
    return;
  }

  var hoursTotal = round1(sumGroupWeight(memberRows));
  var radiusKm = computeGroupRadiusKm(memberRows);
  var cargaMax = vendasCurrentStudy.premissas.cargaHorariaMaxSetor;
  var raioMax = vendasCurrentStudy.premissas.raioMaximoAtendimento;

  sector.macro = mostCommonVendasMacro(memberRows);
  sector.uf = mostCommonUfFromVendasRows(memberRows);
  sector.hoursTotal = hoursTotal;
  sector.storeCount = memberRows.length;
  sector.radiusKm = radiusKm;
  sector.overloaded = computeVendasOverloaded(memberRows, hoursTotal, cargaMax);
  sector.raioExcedido = computeVendasRaioExcedido(radiusKm, raioMax);
}

function mostCommonVendasMacro(rows) {
  var counts = {};
  rows.forEach(function (row) {
    if (isFilled(row.__MACRO)) {
      counts[row.__MACRO] = (counts[row.__MACRO] || 0) + 1;
    }
  });
  var macros = Object.keys(counts);
  if (macros.length === 0) {
    return "";
  }
  return macros.sort(function (a, b) { return counts[b] - counts[a]; })[0];
}

function getNextVendasSectorNumber() {
  var maxNumber = 0;
  (vendasCurrentStudy.setores || []).forEach(function (sector) {
    if (sector.number > maxNumber) {
      maxNumber = sector.number;
    }
  });
  return maxNumber + 1;
}
