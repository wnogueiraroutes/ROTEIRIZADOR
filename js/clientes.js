/* =========================================================
   EVER Routing System - Menu Clientes page logic
   Handles the 3 tabs (Novos Estudos, Operações, Comercial):
   - Novos Estudos: form to import a spreadsheet as a new study
   - Operações / Comercial: history of studies by classification
   ========================================================= */

var DEFAULT_CLIENTS = [
  "3M", "Ambev", "Astra", "Baston", "Black & Decker", "Boticário",
  "C.Vale", "Compartilhado", "Cruzeiro do Sul", "Ei Beleza", "Energizer",
  "Flora", "GMB Op", "Harald", "Interbrilho", "JBS", "JTI", "Kibon",
  "Kimberly", "Korin", "Lenovo", "Lindt", "Mars Choco", "Mars PET",
  "Mezzani", "Mococa", "Moet Hennessy", "Motorola", "Nivea", "Red Bull",
  "Red Bull DT", "Savencia", "Skala", "Skechers", "Suvinil", "Tirolez",
  "Vinícola Aurora", "Vitafor", "Wella", "Wella Educadores", "Wyda",
  "Xandô", "Ypê"
];

var selectedType = "Operacional";
var parsedStudy = null; // { fileName, columns, rows } set once a file is read

document.addEventListener("DOMContentLoaded", function () {
  initDatabase();
  initTabs();
  initTypeSegmented();
  initClientField();
  initFileField();
  initSaveButton();
  initDowntradeTemplateButton();
  loadHistory("Operacional", "operacoes-history");
  loadHistory("Comercial", "comercial-history");
  loadHistory("Downtrade", "downtrade-history");
  loadLixeira();
});

function initDatabase() {
  openDatabase()
    .then(function (db) {
      console.log("EverRoutingDB is ready (version " + db.version + ").");
    })
    .catch(function (error) {
      console.error("Could not open EverRoutingDB:", error);
    });
}

/* ---------- Tabs ---------- */

function initTabs() {
  document.querySelectorAll(".tab-button").forEach(function (button) {
    button.addEventListener("click", function () {
      activateTab(button.dataset.tab);
    });
  });
}

function activateTab(tabName) {
  document.querySelectorAll(".tab-button").forEach(function (button) {
    button.classList.toggle("is-active", button.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach(function (panel) {
    panel.hidden = panel.dataset.tab !== tabName;
  });
}

/* ---------- Classification (Operacional / Comercial) ---------- */

function initTypeSegmented() {
  var options = document.querySelectorAll("#type-segmented .segmented-option");
  options.forEach(function (option) {
    option.addEventListener("click", function () {
      selectedType = option.dataset.value;
      options.forEach(function (opt) {
        opt.classList.toggle("is-selected", opt === option);
      });
      document.getElementById("download-downtrade-template-btn").hidden = selectedType !== "Downtrade";
      parsedStudy = null;
      document.getElementById("study-file").value = "";
      hideFilePreview();
      showFormMessage("");
      validateForm();
    });
  });
}

function initDowntradeTemplateButton() {
  document.getElementById("download-downtrade-template-btn").addEventListener("click", function () {
    var headers = DOWNTRADE_PDV_COLUMNS.map(function (col) { return col.label; })
      .concat(DOWNTRADE_PDV_OPTIONAL_COLUMNS.map(function (col) { return col.label; }));
    var worksheet = XLSX.utils.aoa_to_sheet([headers]);
    var workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Downtrade");
    XLSX.writeFile(workbook, "EVER - Modelo Downtrade.xlsx");
  });
}

/* ---------- Client field (pick from list or type a new one) ---------- */

function initClientField() {
  refreshClientOptions();
  document.getElementById("client-input").addEventListener("input", validateForm);
}

function refreshClientOptions() {
  getCustomClients().then(function (customClients) {
    var allClients = DEFAULT_CLIENTS.concat(
      customClients.filter(function (name) {
        return DEFAULT_CLIENTS.indexOf(name) === -1;
      })
    );
    allClients.sort(function (a, b) {
      return a.localeCompare(b, "pt-BR");
    });

    var datalist = document.getElementById("client-list-options");
    datalist.innerHTML = "";
    allClients.forEach(function (name) {
      var option = document.createElement("option");
      option.value = name;
      datalist.appendChild(option);
    });
  });
}

/* ---------- File field ---------- */

function initFileField() {
  document.getElementById("study-file").addEventListener("change", handleFileSelected);
  document.getElementById("study-name").addEventListener("input", validateForm);
}

function handleFileSelected(event) {
  var file = event.target.files[0];
  parsedStudy = null;
  hideFilePreview();
  showFormMessage("");

  if (!file) {
    validateForm();
    return;
  }

  var reader = new FileReader();

  reader.onload = function (e) {
    try {
      var workbook = XLSX.read(e.target.result, { type: "array" });
      var firstSheetName = workbook.SheetNames[0];
      var sheet = workbook.Sheets[firstSheetName];
      var rawRows = XLSX.utils.sheet_to_json(sheet, { defval: "" });

      if (rawRows.length === 0) {
        showFormMessage("A planilha selecionada não tem linhas de dados.", "error");
        validateForm();
        return;
      }

      var fileColumns = Object.keys(rawRows[0]);
      var isDowntrade = selectedType === "Downtrade";
      var requiredSchema = isDowntrade ? DOWNTRADE_PDV_COLUMNS : STORE_COLUMNS;
      var missingColumns = findMissingColumns(fileColumns, requiredSchema);

      if (missingColumns.length > 0) {
        showFormMessage(
          "Faltam as colunas obrigatórias: " + missingColumns.join(", ") + ".",
          "error"
        );
        validateForm();
        return;
      }

      var rows;
      if (isDowntrade) {
        rows = rawRows.map(function (rawRow) {
          var mappedRow = mapRowToSchema(rawRow, DOWNTRADE_PDV_COLUMNS);
          var optionalRow = mapRowToSchema(rawRow, DOWNTRADE_PDV_OPTIONAL_COLUMNS);
          Object.keys(optionalRow).forEach(function (key) { mappedRow[key] = optionalRow[key]; });
          mappedRow.Cluster = normalizeDowntradeCluster(mappedRow.Cluster) || mappedRow.Cluster;
          return mappedRow;
        });
      } else {
        rows = rawRows.map(function (rawRow) {
          var mappedRow = mapRowToSchema(rawRow, STORE_COLUMNS);
          SYSTEM_COLUMNS.forEach(function (column) {
            mappedRow[column.key] = column.type === "text" ? "" : null;
          });
          return mappedRow;
        });
      }

      parsedStudy = {
        fileName: file.name,
        rows: rows
      };

      if (isDowntrade) {
        renderDowntradeFilePreview(rows);
      } else {
        renderFilePreview(rows);
      }
      validateForm();
    } catch (error) {
      console.error("Error reading spreadsheet:", error);
      showFormMessage("Não foi possível ler esse arquivo. Verifique se é um Excel/CSV válido.", "error");
      validateForm();
    }
  };

  reader.onerror = function () {
    showFormMessage("Não foi possível ler esse arquivo.", "error");
    validateForm();
  };

  reader.readAsArrayBuffer(file);
}

function renderFilePreview(rows) {
  var wrap = document.getElementById("file-preview");
  var table = document.getElementById("preview-table");
  var summary = document.getElementById("preview-summary");
  var previewRows = rows.slice(0, 10);

  summary.textContent =
    rows.length + " linha(s) encontradas. Mostrando as 10 primeiras, com as 14 colunas da base.";

  var thead =
    "<thead><tr>" +
    STORE_COLUMNS.map(function (col) {
      return "<th>" + escapeHtml(col.label) + "</th>";
    }).join("") +
    "</tr></thead>";

  var tbody =
    "<tbody>" +
    previewRows.map(function (row) {
      return (
        "<tr>" +
        STORE_COLUMNS.map(function (col) {
          var value = row[col.key];
          var displayValue = value === null || value === undefined ? "" : value;
          return "<td>" + escapeHtml(String(displayValue)) + "</td>";
        }).join("") +
        "</tr>"
      );
    }).join("") +
    "</tbody>";

  table.innerHTML = thead + tbody;
  wrap.hidden = false;
}

function renderDowntradeFilePreview(rows) {
  var wrap = document.getElementById("file-preview");
  var table = document.getElementById("preview-table");
  var summary = document.getElementById("preview-summary");
  var previewRows = rows.slice(0, 10);
  var columns = DOWNTRADE_PDV_COLUMNS.concat(DOWNTRADE_PDV_OPTIONAL_COLUMNS);

  summary.textContent =
    rows.length + " linha(s) encontradas. Mostrando as 10 primeiras, com as colunas da base Downtrade.";

  var thead =
    "<thead><tr>" +
    columns.map(function (col) {
      return "<th>" + escapeHtml(col.label) + "</th>";
    }).join("") +
    "</tr></thead>";

  var tbody =
    "<tbody>" +
    previewRows.map(function (row) {
      return (
        "<tr>" +
        columns.map(function (col) {
          var value = row[col.key];
          var displayValue = value === null || value === undefined ? "" : value;
          return "<td>" + escapeHtml(String(displayValue)) + "</td>";
        }).join("") +
        "</tr>"
      );
    }).join("") +
    "</tbody>";

  table.innerHTML = thead + tbody;
  wrap.hidden = false;
}

function hideFilePreview() {
  document.getElementById("file-preview").hidden = true;
  document.getElementById("preview-table").innerHTML = "";
}

/* ---------- Validation & Save ---------- */

function validateForm() {
  var client = document.getElementById("client-input").value.trim();
  var studyName = document.getElementById("study-name").value.trim();
  var isValid = Boolean(selectedType && client && studyName && parsedStudy);
  document.getElementById("save-study-btn").disabled = !isValid;
  return isValid;
}

function initSaveButton() {
  document.getElementById("save-study-btn").addEventListener("click", saveStudy);
}

function saveStudy() {
  if (!validateForm()) {
    return;
  }

  var client = document.getElementById("client-input").value.trim();
  var studyName = document.getElementById("study-name").value.trim();

  var study = {
    type: selectedType,
    client: client,
    studyName: studyName,
    fileName: parsedStudy.fileName,
    columns: parsedStudy.columns,
    createdAt: new Date().toISOString()
  };
  if (selectedType === "Downtrade") {
    study.pdvRows = parsedStudy.rows;
    study.employees = [];
  } else {
    study.rows = parsedStudy.rows;
  }

  addStudy(study)
    .then(function () {
      var isNewClient = DEFAULT_CLIENTS.indexOf(client) === -1;
      return isNewClient ? addCustomClient(client) : Promise.resolve();
    })
    .then(function () {
      showFormMessage("Estudo salvo com sucesso.", "success");
      resetForm();
      refreshClientOptions();
      loadHistory("Operacional", "operacoes-history");
      loadHistory("Comercial", "comercial-history");
      loadHistory("Downtrade", "downtrade-history");
      loadLixeira();
    })
    .catch(function (error) {
      console.error("Error saving study:", error);
      showFormMessage("Não foi possível salvar o estudo. Tente novamente.", "error");
    });
}

function resetForm() {
  document.getElementById("study-form").reset();
  parsedStudy = null;
  hideFilePreview();

  var options = document.querySelectorAll("#type-segmented .segmented-option");
  options.forEach(function (opt, index) {
    opt.classList.toggle("is-selected", index === 0);
  });
  selectedType = "Operacional";
  document.getElementById("download-downtrade-template-btn").hidden = true;

  validateForm();
}

function showFormMessage(text, type) {
  var box = document.getElementById("form-message");

  if (!text) {
    box.hidden = true;
    box.textContent = "";
    return;
  }

  box.hidden = false;
  box.textContent = text;
  box.className = "alert " + (type === "error" ? "alert-error" : "alert-success");
}

/* ---------- History (Operações / Comercial) ---------- */

function loadHistory(type, containerId) {
  getStudiesByType(type).then(function (studies) {
    renderHistory(studies, containerId);
  });
}

function renderHistory(studies, containerId) {
  var container = document.getElementById(containerId);

  if (studies.length === 0) {
    container.innerHTML = '<div class="empty-state">Nenhum estudo cadastrado ainda.</div>';
    return;
  }

  var rowsHtml = studies.map(function (study) {
    var isDowntrade = study.type === "Downtrade";
    var rowCount = isDowntrade ? (study.pdvRows || []).length : (study.rows || []).length;
    var openHref = (isDowntrade ? "mapa-downtrade.html" : "estudo.html") + "?id=" + study.id;
    return (
      "<tr>" +
      "<td>" + escapeHtml(study.client) + "</td>" +
      "<td>" + escapeHtml(study.studyName) + "</td>" +
      "<td>" + escapeHtml(study.fileName) + "</td>" +
      "<td>" + rowCount + "</td>" +
      "<td>" + formatDate(study.createdAt) + "</td>" +
      '<td><a class="link-open" href="' + openHref + '">Abrir</a></td>' +
      '<td><button class="link-danger" data-id="' + study.id + '">Excluir</button></td>' +
      "</tr>"
    );
  }).join("");

  container.innerHTML =
    '<div class="table-wrap"><table class="data-table">' +
    "<thead><tr><th>Cliente</th><th>Nome do estudo</th><th>Arquivo</th><th>Linhas</th><th>Criado em</th><th></th><th></th></tr></thead>" +
    "<tbody>" + rowsHtml + "</tbody>" +
    "</table></div>";

  container.querySelectorAll(".link-danger").forEach(function (button) {
    button.addEventListener("click", function () {
      var id = Number(button.dataset.id);
      if (window.confirm("Enviar este estudo para a lixeira? Você pode restaurá-lo depois na aba Lixeira.")) {
        trashStudy(id).then(function () {
          loadHistory("Operacional", "operacoes-history");
          loadHistory("Comercial", "comercial-history");
          loadHistory("Downtrade", "downtrade-history");
          loadLixeira();
        });
      }
    });
  });
}

/* ---------- Lixeira (soft-deleted studies) ---------- */

function loadLixeira() {
  getTrashedStudies().then(function (studies) {
    renderLixeira(studies);
  });
}

function renderLixeira(studies) {
  var container = document.getElementById("lixeira-history");

  if (studies.length === 0) {
    container.innerHTML = '<div class="empty-state">A lixeira está vazia.</div>';
    return;
  }

  var rowsHtml = studies.map(function (study) {
    return (
      "<tr>" +
      "<td>" + escapeHtml(study.client) + "</td>" +
      "<td>" + escapeHtml(study.studyName) + "</td>" +
      "<td>" + escapeHtml(study.type) + "</td>" +
      "<td>" + formatDate(study.trashedAt) + "</td>" +
      '<td><button class="link-open" data-id="' + study.id + '">Restaurar</button></td>' +
      "</tr>"
    );
  }).join("");

  container.innerHTML =
    '<div class="table-wrap"><table class="data-table">' +
    "<thead><tr><th>Cliente</th><th>Nome do estudo</th><th>Classificação</th><th>Enviado à lixeira em</th><th></th></tr></thead>" +
    "<tbody>" + rowsHtml + "</tbody>" +
    "</table></div>";

  container.querySelectorAll(".link-open").forEach(function (button) {
    button.addEventListener("click", function () {
      var id = Number(button.dataset.id);
      restoreStudy(id).then(function () {
        loadHistory("Operacional", "operacoes-history");
        loadHistory("Comercial", "comercial-history");
        loadHistory("Downtrade", "downtrade-history");
        loadLixeira();
      });
    });
  });
}

function formatDate(isoString) {
  var date = new Date(isoString);
  return (
    date.toLocaleDateString("pt-BR") +
    " " +
    date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
  );
}

/* ---------- Helpers ---------- */

function escapeHtml(value) {
  var div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}
