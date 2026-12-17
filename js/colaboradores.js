/* =========================================================
   EVER Routing System - Colaboradores (employees) page logic
   Imports a spreadsheet of collaborators for one study (stored as
   study.employees, alongside its store rows) and shows them in an
   editable table: pencil to edit any field, a "Mapa" button per
   row that geocodes blank Latitude/Longitude, checkboxes to pick
   rows for bulk deletion.
   ========================================================= */

var currentStudy = null;
var parsedEmployees = null;

document.addEventListener("DOMContentLoaded", function () {
  var studyId = getStudyIdFromUrl();

  if (!studyId) {
    showNotFound();
    return;
  }

  getStudyById(studyId)
    .then(function (study) {
      if (!study) {
        showNotFound();
        return;
      }

      currentStudy = study;
      if (!currentStudy.employees) {
        currentStudy.employees = [];
      }

      renderHeader(study);
      initFileField();
      initDeleteButton();
      initBulkGeocodeButton();
      renderEmployeeTable();
    })
    .catch(function (error) {
      console.error("Error loading study:", error);
      showNotFound();
    });
});

function getStudyIdFromUrl() {
  var params = new URLSearchParams(window.location.search);
  var id = Number(params.get("id"));
  return isNaN(id) ? null : id;
}

function showNotFound() {
  document.getElementById("colab-form-card").hidden = true;
  document.getElementById("colab-empty").hidden = false;
  document.getElementById("colab-empty").textContent = "Estudo não encontrado.";
}

function renderHeader(study) {
  document.title = "EVER | Colaboradores - " + study.studyName;
  document.getElementById("colab-subtitle").textContent = study.client + " · " + study.studyName;
  document.getElementById("colab-back-link").href = (study.type === "Downtrade" ? "mapa-downtrade.html" : "estudo.html") + "?id=" + study.id;
}

/* ---------- Import form ---------- */

function initFileField() {
  document.getElementById("modelo-colab-btn").addEventListener("click", baixarModeloColaboradores);
  document.getElementById("colab-file").addEventListener("change", handleFileSelected);
  document.getElementById("btn-salvar-colab").addEventListener("click", saveEmployees);
}

function handleFileSelected(event) {
  var file = event.target.files[0];
  parsedEmployees = null;
  hidePreview();
  showMessage("");
  document.getElementById("btn-salvar-colab").disabled = true;

  if (!file) {
    return;
  }

  var reader = new FileReader();

  reader.onload = function (e) {
    try {
      var workbook = XLSX.read(e.target.result, { type: "array" });
      var sheet = workbook.Sheets[workbook.SheetNames[0]];
      var rawRows = XLSX.utils.sheet_to_json(sheet, { defval: "" });

      if (rawRows.length === 0) {
        showMessage("A planilha selecionada não tem linhas de dados.", "error");
        return;
      }

      var fileColumns = Object.keys(rawRows[0]);
      var missingColumns = findMissingColumns(fileColumns, EMPLOYEE_COLUMNS);

      if (missingColumns.length > 0) {
        showMessage("Faltam as colunas obrigatórias: " + missingColumns.join(", ") + ".", "error");
        return;
      }

      parsedEmployees = rawRows.map(function (rawRow) {
        return mapRowToSchema(rawRow, EMPLOYEE_COLUMNS);
      });

      renderPreview(parsedEmployees);
      document.getElementById("btn-salvar-colab").disabled = false;
    } catch (error) {
      console.error("Error reading spreadsheet:", error);
      showMessage("Não foi possível ler esse arquivo. Verifique se é um Excel/CSV válido.", "error");
    }
  };

  reader.onerror = function () {
    showMessage("Não foi possível ler esse arquivo.", "error");
  };

  reader.readAsArrayBuffer(file);
}

function renderPreview(rows) {
  var wrap = document.getElementById("colab-preview");
  var table = document.getElementById("colab-preview-table");
  var summary = document.getElementById("colab-preview-summary");
  var previewRows = rows.slice(0, 10);

  summary.textContent = rows.length + " colaborador(es) encontrados. Mostrando os 10 primeiros.";

  var thead =
    "<thead><tr>" +
    EMPLOYEE_COLUMNS.map(function (col) {
      return "<th>" + escapeHtml(col.label) + "</th>";
    }).join("") +
    "</tr></thead>";

  var tbody =
    "<tbody>" +
    previewRows.map(function (row) {
      return (
        "<tr>" +
        EMPLOYEE_COLUMNS.map(function (col) {
          var value = row[col.key];
          return "<td>" + escapeHtml(isFilled(value) ? String(value) : "") + "</td>";
        }).join("") +
        "</tr>"
      );
    }).join("") +
    "</tbody>";

  table.innerHTML = thead + tbody;
  wrap.hidden = false;
}

function hidePreview() {
  document.getElementById("colab-preview").hidden = true;
  document.getElementById("colab-preview-table").innerHTML = "";
}

function saveEmployees() {
  if (!parsedEmployees || parsedEmployees.length === 0) {
    return;
  }

  currentStudy.employees = (currentStudy.employees || []).concat(parsedEmployees);

  updateStudy(currentStudy)
    .then(function () {
      showMessage(parsedEmployees.length + " colaborador(es) adicionados com sucesso.", "success");
      parsedEmployees = null;
      hidePreview();
      document.getElementById("colab-file").value = "";
      document.getElementById("btn-salvar-colab").disabled = true;
      renderEmployeeTable();
    })
    .catch(function (error) {
      console.error("Error saving employees:", error);
      showMessage("Não foi possível salvar. Tente novamente.", "error");
    });
}

function showMessage(text, type) {
  var box = document.getElementById("colab-message");

  if (!text) {
    box.hidden = true;
    box.textContent = "";
    return;
  }

  box.hidden = false;
  box.textContent = text;
  box.className = "alert " + (type === "error" ? "alert-error" : "alert-success");
}

/* ---------- Table (Apagar checkbox + pencil edit + Mapa geocode) ---------- */

function renderEmployeeTable() {
  var employees = currentStudy.employees || [];
  var emptyEl = document.getElementById("colab-empty");
  var table = document.getElementById("colab-table");

  if (employees.length === 0) {
    emptyEl.hidden = false;
    emptyEl.textContent = "Nenhum colaborador cadastrado ainda.";
    table.innerHTML = "";
    return;
  }
  emptyEl.hidden = true;

  var theadHtml =
    '<thead><tr><th><input type="checkbox" id="select-all-check" title="Selecionar todos" /></th>' +
    EMPLOYEE_COLUMNS.map(function (col) {
      return "<th>" + escapeHtml(col.label) + "</th>";
    }).join("") +
    "<th>Mapa</th></tr></thead>";

  var tbodyHtml =
    "<tbody>" +
    employees.map(function (employee, index) {
      return buildEmployeeRowHtml(employee, index);
    }).join("") +
    "</tbody>";

  table.innerHTML = theadHtml + tbodyHtml;
  initTableEvents();
}

function buildEmployeeRowHtml(employee, index) {
  var hasCoordinates = isFilled(employee.LATITUDE) && isFilled(employee.LONGITUDE);

  var checkboxCell = '<td><input type="checkbox" class="apagar-check" data-index="' + index + '" /></td>';

  var cells = EMPLOYEE_COLUMNS.map(function (col) {
    return buildEmployeeCellHtml(employee, index, col);
  }).join("");

  var mapCell =
    '<td><button class="icon-btn map-btn" data-row="' + index + '"' +
    (hasCoordinates ? ' disabled title="Latitude/Longitude já preenchidas"' : ' title="Buscar coordenadas"') +
    ">🗺️</button></td>";

  return "<tr>" + checkboxCell + cells + mapCell + "</tr>";
}

function buildEmployeeCellHtml(employee, index, column) {
  var value = employee[column.key];
  var displayValue = isFilled(value) ? String(value) : "—";

  return (
    '<td data-row="' + index + '" data-col="' + column.key + '" data-type="' + column.type + '">' +
    '<span class="cell-value">' + escapeHtml(displayValue) + "</span>" +
    '<button class="cell-edit" title="Editar">✏️</button>' +
    "</td>"
  );
}

function initTableEvents() {
  var table = document.getElementById("colab-table");

  var selectAllCheckbox = document.getElementById("select-all-check");
  if (selectAllCheckbox) {
    selectAllCheckbox.addEventListener("change", function () {
      document.querySelectorAll(".apagar-check").forEach(function (checkbox) {
        checkbox.checked = selectAllCheckbox.checked;
      });
    });
  }

  table.addEventListener("click", function (event) {
    var editButton = event.target.closest(".cell-edit");
    if (editButton) {
      startCellEdit(editButton.closest("td"));
      return;
    }

    var mapButton = event.target.closest(".map-btn");
    if (mapButton && !mapButton.disabled) {
      geocodeEmployee(Number(mapButton.dataset.row));
    }
  });
}

function getSelectedEmployeeIndexes() {
  var checkboxes = document.querySelectorAll(".apagar-check:checked");
  return Array.prototype.map.call(checkboxes, function (checkbox) {
    return Number(checkbox.dataset.index);
  });
}

function startCellEdit(cell) {
  var index = Number(cell.dataset.row);
  var columnKey = cell.dataset.col;
  var columnType = cell.dataset.type;
  var currentValue = currentStudy.employees[index][columnKey];
  var rawValue = isFilled(currentValue) ? currentValue : "";
  var cancelled = false;

  cell.innerHTML = '<input type="text" class="cell-input" value="' + escapeHtml(String(rawValue)) + '" />';
  var input = cell.querySelector(".cell-input");
  input.focus();
  input.select();

  input.addEventListener("blur", function () {
    if (cancelled) {
      return;
    }
    currentStudy.employees[index][columnKey] = parseValueByType(input.value, columnType);
    renderCell(cell, index, columnKey);
    persistEmployees();
  });

  input.addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      input.blur();
    } else if (event.key === "Escape") {
      cancelled = true;
      renderCell(cell, index, columnKey);
    }
  });
}

function renderCell(cell, index, columnKey) {
  var value = currentStudy.employees[index][columnKey];
  var displayValue = isFilled(value) ? String(value) : "—";
  cell.innerHTML =
    '<span class="cell-value">' + escapeHtml(displayValue) + "</span>" +
    '<button class="cell-edit" title="Editar">✏️</button>';
}

function buildGeocodeQuery(employee) {
  var addressParts = [employee.LOGRADOURO, employee.BAIRRO, employee.CIDADE, employee.UF, "Brasil"].filter(isFilled);
  return addressParts.join(", ");
}

// Free Nominatim (OpenStreetMap) geocoding, same service used for stores.
//
// Tries the "structured" search first (separate UF/Cidade/Bairro+Logradouro
// fields) — more reliable for Brazilian addresses than one free-text
// string — and falls back to a plain free-text search (more forgiving
// of messy/incomplete addresses) if that finds nothing.
function fetchCoordinates(employee) {
  var hasAnyField = isFilled(employee.UF) || isFilled(employee.CIDADE) || isFilled(employee.LOGRADOURO) || isFilled(employee.BAIRRO);
  if (!hasAnyField) {
    return Promise.resolve(null);
  }

  var street = [employee.LOGRADOURO, employee.BAIRRO].filter(isFilled).join(", ");

  var structuredParams = new URLSearchParams();
  structuredParams.set("format", "json");
  structuredParams.set("limit", "1");
  structuredParams.set("country", "Brasil");
  if (isFilled(employee.UF)) {
    structuredParams.set("state", employee.UF);
  }
  if (isFilled(employee.CIDADE)) {
    structuredParams.set("city", employee.CIDADE);
  }
  if (street) {
    structuredParams.set("street", street);
  }

  var structuredUrl = "https://nominatim.openstreetmap.org/search?" + structuredParams.toString();

  return fetch(structuredUrl)
    .then(function (response) {
      return response.json();
    })
    .then(function (results) {
      if (results && results.length > 0) {
        return { lat: parseFloat(results[0].lat), lon: parseFloat(results[0].lon) };
      }

      var freeTextQuery = buildGeocodeQuery(employee);
      var fallbackUrl = "https://nominatim.openstreetmap.org/search?format=json&limit=1&q=" + encodeURIComponent(freeTextQuery);

      return fetch(fallbackUrl)
        .then(function (response) {
          return response.json();
        })
        .then(function (fallbackResults) {
          if (!fallbackResults || fallbackResults.length === 0) {
            return null;
          }
          return { lat: parseFloat(fallbackResults[0].lat), lon: parseFloat(fallbackResults[0].lon) };
        });
    });
}

function geocodeEmployee(index) {
  var employee = currentStudy.employees[index];
  var query = buildGeocodeQuery(employee);

  if (!query) {
    window.alert("Preencha ao menos Cidade e UF para buscar as coordenadas.");
    return;
  }

  fetchCoordinates(employee)
    .then(function (coords) {
      if (!coords) {
        window.alert("Não foi possível localizar coordenadas para: " + query);
        return;
      }
      employee.LATITUDE = coords.lat;
      employee.LONGITUDE = coords.lon;
      renderEmployeeTable();
      persistEmployees();
    })
    .catch(function (error) {
      console.error("Geocoding error:", error);
      window.alert("Erro ao buscar coordenadas. Tente novamente.");
    });
}

/**
 * Same lookup as geocodeEmployee, but silent (no alerts) and returning
 * whether it succeeded — used by the bulk action below so failures on
 * individual rows don't spam the user with a popup per row.
 */
function geocodeEmployeeSilently(index) {
  var employee = currentStudy.employees[index];
  var query = buildGeocodeQuery(employee);

  if (!query) {
    return Promise.resolve(false);
  }

  return fetchCoordinates(employee)
    .then(function (coords) {
      if (!coords) {
        return false;
      }
      employee.LATITUDE = coords.lat;
      employee.LONGITUDE = coords.lon;
      return true;
    })
    .catch(function (error) {
      console.error("Geocoding error:", error);
      return false;
    });
}

/**
 * Geocodes every selected employee that's still missing coordinates,
 * one at a time with a short pause between requests — Nominatim's
 * free usage policy limits automated requests to about 1 per second.
 */
function initBulkGeocodeButton() {
  document.getElementById("btn-buscar-coord-colab").addEventListener("click", function () {
    var selectedIndexes = getSelectedEmployeeIndexes();

    if (selectedIndexes.length === 0) {
      window.alert("Selecione ao menos um colaborador.");
      return;
    }

    var pendingIndexes = selectedIndexes.filter(function (index) {
      var employee = currentStudy.employees[index];
      return !(isFilled(employee.LATITUDE) && isFilled(employee.LONGITUDE));
    });

    if (pendingIndexes.length === 0) {
      window.alert("Todos os selecionados já têm latitude/longitude preenchidas.");
      return;
    }

    var button = document.getElementById("btn-buscar-coord-colab");
    button.disabled = true;

    var found = 0;
    var notFound = 0;

    function processNext(position) {
      if (position >= pendingIndexes.length) {
        button.disabled = false;
        button.textContent = "🗺️ Buscar coordenadas dos selecionados";
        renderEmployeeTable();
        persistEmployees();
        window.alert(found + " coordenada(s) encontrada(s), " + notFound + " não encontrada(s).");
        return;
      }

      button.textContent = "Buscando... (" + (position + 1) + "/" + pendingIndexes.length + ")";

      geocodeEmployeeSilently(pendingIndexes[position]).then(function (success) {
        if (success) {
          found++;
        } else {
          notFound++;
        }
        window.setTimeout(function () {
          processNext(position + 1);
        }, 1100);
      });
    }

    processNext(0);
  });
}

function persistEmployees() {
  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving employee changes:", error);
  });
}

/* ---------- Delete (bulk) ---------- */

function initDeleteButton() {
  document.getElementById("btn-excluir-colab").addEventListener("click", function () {
    var checkboxes = document.querySelectorAll(".apagar-check:checked");

    if (checkboxes.length === 0) {
      window.alert("Selecione ao menos um colaborador para excluir.");
      return;
    }
    if (!window.confirm("Excluir " + checkboxes.length + " colaborador(es) selecionado(s)? Essa ação não pode ser desfeita.")) {
      return;
    }

    var indexesToRemove = Array.prototype.map.call(checkboxes, function (checkbox) {
      return Number(checkbox.dataset.index);
    });

    currentStudy.employees = currentStudy.employees.filter(function (employee, index) {
      return indexesToRemove.indexOf(index) === -1;
    });

    persistEmployees();
    renderEmployeeTable();
  });
}

/* ---------- Helpers ---------- */

function isFilled(value) {
  return value !== null && value !== undefined && value !== "";
}

function escapeHtml(value) {
  /* Escapa também aspas: o valor é usado dentro de atributos (value="...", title="..."). */
  var div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/`/g, "&#96;");
}
