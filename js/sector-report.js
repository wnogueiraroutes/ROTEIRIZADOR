/* =========================================================
   EVER Routing System - Sector report (shared component)
   Renders the KPI header + sortable/filterable/editable sector
   table used both by the "Resumo" panel inside the Mapa screen
   and by the standalone "Relatórios" page, so both stay in sync
   and share one implementation.
   ========================================================= */

var SECTOR_REPORT_COLUMNS = [
  { key: "uf", label: "UF", sortable: true },
  { key: "number", label: "Setor Sugerido", sortable: true },
  { key: "colaborador", label: "Colab.", sortable: false },
  { key: "color", label: "Cor", sortable: false },
  { key: "hoursTotal", label: "Horas Total", sortable: true },
  { key: "hoursVisit", label: "Horas Visita", sortable: true },
  { key: "storeCount", label: "Qtd. Lojas", sortable: true },
  { key: "radiusKm", label: "Raio (km)", sortable: true },
  { key: "modal", label: "Modal", sortable: true },
  { key: "contrato", label: "Contrato", sortable: true },
  { key: "roteiro", label: "Ações", sortable: false }
];

/**
 * Whether a sector represents real, attended coverage (as opposed to a
 * "Sem Setor" leftover group). Falls back to the old "number === null"
 * rule for sectors saved before the `attended` field existed, so older
 * studies don't suddenly show everything as unattended.
 */
function isSectorAttended(sector) {
  return sector.attended !== undefined ? sector.attended : sector.number !== null;
}

/** Computes the business KPIs shown at the top of the report. */
function computeReportKpis(study) {
  var sectors = study.sectors || [];
  var totalStores = study.rows.length;

  var realSectors = sectors.filter(isSectorAttended);
  var semSetor = sectors.filter(function (s) { return !isSectorAttended(s); });

  function sumStores(list) {
    return list.reduce(function (sum, s) { return sum + s.storeCount; }, 0);
  }

  var attendedStores = sumStores(realSectors);
  var fullTime = realSectors.filter(function (s) { return s.contrato === "Full Time"; });
  var partTime = realSectors.filter(function (s) { return s.contrato === "Part Time"; });
  var vt = realSectors.filter(function (s) { return s.modal === "VT"; });
  var motorizado = realSectors.filter(function (s) { return s.modal === "Motorizado"; });

  function pct(part) {
    return totalStores > 0 ? Math.round((part / totalStores) * 100) : 0;
  }

  var fullTimeStores = sumStores(fullTime);
  var partTimeStores = sumStores(partTime);
  var vtStores = sumStores(vt);
  var motorizadoStores = sumStores(motorizado);

  return {
    totalSectors: realSectors.length,
    totalStores: totalStores,
    attendedSectors: realSectors.length,
    attendedStores: attendedStores,
    pctAttended: pct(attendedStores),
    notAttendedSectors: semSetor.length,
    notAttendedStores: totalStores - attendedStores,
    pctNotAttended: pct(totalStores - attendedStores),
    fullTimeSectors: fullTime.length,
    fullTimeStores: fullTimeStores,
    pctFullTime: pct(fullTimeStores),
    partTimeSectors: partTime.length,
    partTimeStores: partTimeStores,
    pctPartTime: pct(partTimeStores),
    vtSectors: vt.length,
    vtStores: vtStores,
    pctVT: pct(vtStores),
    motorizadoSectors: motorizado.length,
    motorizadoStores: motorizadoStores,
    pctMotorizado: pct(motorizadoStores)
  };
}

/**
 * Renders the report (KPI header + filters + sortable table) for a
 * study into the given container. Editing Modal/Contrato updates the
 * sector AND every store that belongs to it, then calls options.onSave.
 */
function renderSectorReport(container, study, options) {
  var onSave = (options && options.onSave) || function () {};
  var isReadOnly = Boolean(options && options.isReadOnly);

  var state = {
    sort: { key: "number", dir: "asc" },
    filters: { uf: "", setor: "", modal: "", contrato: "", horasMin: "", horasMax: "" }
  };

  container.innerHTML =
    '<div class="kpi-panel" id="sr-kpi-panel"></div>' +
    '<div class="report-filter-bar" id="sr-filter-bar"></div>' +
    '<div class="scroll-mirror" id="sr-scroll-mirror"><div id="sr-scroll-mirror-inner"></div></div>' +
    '<div class="table-wrap" id="sr-table-wrap"></div>';

  var kpiPanel = container.querySelector("#sr-kpi-panel");
  var filterBar = container.querySelector("#sr-filter-bar");
  var tableWrap = container.querySelector("#sr-table-wrap");
  var scrollMirror = container.querySelector("#sr-scroll-mirror");
  var scrollMirrorInner = container.querySelector("#sr-scroll-mirror-inner");

  var syncingScroll = false;
  scrollMirror.addEventListener("scroll", function () {
    if (syncingScroll) return;
    syncingScroll = true;
    tableWrap.scrollLeft = scrollMirror.scrollLeft;
    syncingScroll = false;
  });
  tableWrap.addEventListener("scroll", function () {
    if (syncingScroll) return;
    syncingScroll = true;
    scrollMirror.scrollLeft = tableWrap.scrollLeft;
    syncingScroll = false;
  });

  buildFilterBar(filterBar, state, renderTable);
  populateUfFilterOptions(filterBar, study);
  renderKpis();
  renderTable();

  function highlightSector(sectorNumber) {
    var rowEl = tableWrap.querySelector('tr[data-sector-number="' + sectorNumber + '"]');
    if (!rowEl) {
      return;
    }
    rowEl.scrollIntoView({ block: "center", behavior: "smooth" });
    rowEl.classList.add("is-highlighted");
    window.setTimeout(function () {
      rowEl.classList.remove("is-highlighted");
    }, 2000);
  }

  function renderKpis() {
    kpiPanel.innerHTML = buildKpiHtml(computeReportKpis(study));
  }

  function getVisibleSectors() {
    return applyFiltersAndSort(study.sectors || [], state);
  }

  function renderTable() {
    var sectors = getVisibleSectors();
    var resultsLabel = filterBar.querySelector("#sr-results-count");
    if (resultsLabel) {
      resultsLabel.textContent = sectors.length + " resultado(s)";
    }

    if (!study.sectors || study.sectors.length === 0) {
      tableWrap.innerHTML =
        '<div class="empty-state">Nenhuma setorização realizada ainda. Abra o menu "Setorização" no Mapa e clique em "Setorizar".</div>';
      scrollMirror.hidden = true;
      return;
    }

    if (sectors.length === 0) {
      tableWrap.innerHTML = '<div class="empty-state">Nenhum setor encontrado com esse filtro.</div>';
      scrollMirror.hidden = true;
      return;
    }

    tableWrap.innerHTML =
      '<table class="data-table">' +
      "<thead><tr>" +
      SECTOR_REPORT_COLUMNS.map(buildHeaderCellHtml).join("") +
      "</tr></thead>" +
      '<tbody id="sr-tbody"></tbody>' +
      "</table>";

    tableWrap.querySelectorAll(".sortable-th").forEach(function (th) {
      th.addEventListener("click", function () {
        var key = th.dataset.key;
        if (state.sort.key === key) {
          state.sort.dir = state.sort.dir === "asc" ? "desc" : "asc";
        } else {
          state.sort.key = key;
          state.sort.dir = "asc";
        }
        renderTable();
      });
    });

    var tbody = tableWrap.querySelector("#sr-tbody");
    tbody.innerHTML = sectors.map(buildRowHtml).join("");

    var rowEls = tbody.querySelectorAll("tr");
    sectors.forEach(function (sector, index) {
      var rowEl = rowEls[index];

      if (!isReadOnly) {
        rowEl.querySelectorAll(".sector-edit-select").forEach(function (select) {
          select.addEventListener("change", function (event) {
            event.stopPropagation();
            updateSectorField(sector, select.dataset.field, select.value);
          });
        });

        var roteirizarBtn = rowEl.querySelector(".sector-roteirizar-btn");
        if (roteirizarBtn) {
          roteirizarBtn.addEventListener("click", function (event) {
            event.stopPropagation();
            if (options && options.onRoteirizarSector) {
              options.onRoteirizarSector(sector);
            }
          });
        }
      }

      var corBtn = rowEl.querySelector(".color-swatch-btn");
      if (corBtn) {
        corBtn.addEventListener("click", function (event) {
          event.stopPropagation();
          options.onTrocarCor(sector);
        });
      }

      var isolarBtn = rowEl.querySelector(".sector-isolar-btn");
      if (isolarBtn) {
        isolarBtn.addEventListener("click", function (event) {
          event.stopPropagation();
          if (options && options.onIsolarSector) {
            var nowIsolated = options.onIsolarSector(sector);
            isolarBtn.classList.toggle("is-active", Boolean(nowIsolated));
          }
        });
      }

      rowEl.addEventListener("click", function (event) {
        if (event.target.closest("select") || event.target.closest("button")) {
          return;
        }
        if (options && options.onSectorClick) {
          options.onSectorClick(sector);
        }
      });
    });

    syncScrollMirror();
  }

  function syncScrollMirror() {
    var table = tableWrap.querySelector("table");
    if (!table) {
      scrollMirror.hidden = true;
      return;
    }
    scrollMirrorInner.style.width = table.scrollWidth + "px";
    scrollMirror.hidden = table.scrollWidth <= tableWrap.clientWidth;
    scrollMirror.scrollLeft = tableWrap.scrollLeft;
  }

  function updateSectorField(sector, field, value) {
    sector[field] = value;

    // A Motorizado (KM) radius always implies Full Time — the workload
    // that justifies a wider, motorized radius never fits inside Part
    // Time, so keep both fields in sync no matter which one was edited.
    if (sector.modal === "Motorizado") {
      sector.contrato = "Full Time";
    }

    study.rows.forEach(function (row) {
      if (row["SETOR SISTEMA"] === sector.number) {
        row.MODAL = sector.modal;
        row["TIPO DE CONTRAÇÃO"] = sector.contrato;
      }
    });

    onSave(study);
    renderKpis();
    renderTable();
  }

  function buildHeaderCellHtml(column) {
    if (!column.sortable) {
      return "<th>" + escapeHtml(column.label) + "</th>";
    }
    var indicator = state.sort.key === column.key ? (state.sort.dir === "asc" ? " ▲" : " ▼") : "";
    return '<th class="sortable-th" data-key="' + column.key + '">' + escapeHtml(column.label) + indicator + "</th>";
  }

  function buildRowHtml(sector) {
    var isolated = Boolean(options && options.isSectorIsolated && options.isSectorIsolated(sector));

    var modalCell = isReadOnly
      ? escapeHtml(sector.modal === "Motorizado" ? "KM" : (sector.modal || "—"))
      : buildSelectHtml(sector, "modal", ["VT", { value: "Motorizado", label: "KM" }]);
    var contratoCell = isReadOnly
      ? escapeHtml(sector.contrato || "—")
      : buildSelectHtml(sector, "contrato", sector.modal === "Motorizado" ? ["Full Time"] : ["Full Time", "Part Time"]);
    var actionsCell = isReadOnly
      ? '<button type="button" class="icon-btn sector-isolar-btn' + (isolated ? " is-active" : "") + '" title="Isolar este setor no mapa">👁</button>'
      : '<button type="button" class="icon-btn sector-roteirizar-btn" title="Roteirizar este setor com uma escala diferente">🧭</button>' +
        '<button type="button" class="icon-btn sector-isolar-btn' + (isolated ? " is-active" : "") + '" title="Isolar este setor no mapa">👁</button>';

    return (
      '<tr data-sector-number="' + sector.number + '">' +
      "<td>" + escapeHtml(sector.uf || "—") + "</td>" +
      "<td>" + escapeHtml(String(sector.label)) + "</td>" +
      '<td title="' + escapeHtml(sector.colaboradorNome || "—") + '"><span>' + escapeHtml(sector.colaboradorNome || "—") + "</span></td>" +
      '<td>' + (!isReadOnly && sector.attended && options && options.onTrocarCor
        ? '<button type="button" class="color-swatch color-swatch-btn" style="background-color:' + escapeHtml(sector.color) + ';" title="Trocar a cor do setor" aria-label="Trocar a cor do setor"></button>'
        : '<span class="color-swatch" style="background-color:' + escapeHtml(sector.color) + ';"></span>') + '</td>' +
      "<td>" + formatHours(sector.hoursTotal) + "</td>" +
      "<td>" + formatHours(sector.hoursVisit) + "</td>" +
      "<td>" + sector.storeCount + "</td>" +
      "<td>" + (isFilled(sector.radiusKm) ? sector.radiusKm + " km" : "—") + "</td>" +
      "<td>" + modalCell + "</td>" +
      "<td>" + contratoCell + "</td>" +
      '<td class="sector-actions-cell">' + actionsCell + "</td>" +
      "</tr>"
    );
  }

  function buildSelectHtml(sector, field, options) {
    var current = sector[field] || "";
    // Each option can be a plain string (value === displayed label) or
    // { value, label } when the stored value and the shown text differ
    // (e.g. the "Motorizado" modal is displayed as "KM").
    var normalizedOptions = options.map(function (option) {
      return typeof option === "string" ? { value: option, label: option } : option;
    });

    var optionsHtml = (current ? "" : '<option value="" selected>—</option>') +
      normalizedOptions.map(function (option) {
        return (
          '<option value="' + option.value + '"' + (option.value === current ? " selected" : "") + ">" +
          escapeHtml(option.label) +
          "</option>"
        );
      }).join("");
    return '<select class="sector-edit-select" data-field="' + field + '">' + optionsHtml + "</select>";
  }

  return { highlightSector: highlightSector };
}

function applyFiltersAndSort(sectors, state) {
  var filtered = sectors.filter(function (sector) {
    var f = state.filters;
    if (f.uf && sector.uf !== f.uf) return false;
    if (f.setor && String(sector.label).toLowerCase().indexOf(f.setor.toLowerCase()) === -1) return false;
    if (f.modal && sector.modal !== f.modal) return false;
    if (f.contrato && sector.contrato !== f.contrato) return false;
    if (f.horasMin !== "" && sector.hoursTotal < Number(f.horasMin)) return false;
    if (f.horasMax !== "" && sector.hoursTotal > Number(f.horasMax)) return false;
    return true;
  });

  var key = state.sort.key;
  var dir = state.sort.dir === "asc" ? 1 : -1;

  filtered.sort(function (a, b) {
    var av = a[key];
    var bv = b[key];
    var aEmpty = av === null || av === undefined || av === "";
    var bEmpty = bv === null || bv === undefined || bv === "";

    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;

    if (typeof av === "string") {
      return av.localeCompare(bv, "pt-BR") * dir;
    }
    return (av - bv) * dir;
  });

  return filtered;
}

function buildFilterBar(container, state, onChange) {
  container.innerHTML =
    '<div class="report-filter-grid">' +
    '<div class="filter-field"><label>UF</label><select id="sr-f-uf" class="text-input"><option value="">Todos</option></select></div>' +
    '<div class="filter-field"><label>Setor</label><input id="sr-f-setor" type="text" class="text-input" placeholder="Buscar..." /></div>' +
    '<div class="filter-field"><label>Modal</label><select id="sr-f-modal" class="text-input"><option value="">Todos</option><option value="VT">VT</option><option value="Motorizado">KM</option></select></div>' +
    '<div class="filter-field"><label>Contrato</label><select id="sr-f-contrato" class="text-input"><option value="">Todos</option><option value="Full Time">Full Time</option><option value="Part Time">Part Time</option></select></div>' +
    '<div class="filter-field"><label>Horas total (mín)</label><input id="sr-f-min" type="number" class="text-input" placeholder="Mín" /></div>' +
    '<div class="filter-field"><label>Horas total (máx)</label><input id="sr-f-max" type="number" class="text-input" placeholder="Máx" /></div>' +
    "</div>" +
    '<div class="filter-actions">' +
    '<button type="button" id="sr-f-clear" class="btn btn-secondary">Limpar</button>' +
    '<span class="filter-summary" id="sr-results-count"></span>' +
    "</div>";

  container.querySelector("#sr-f-uf").addEventListener("change", function (e) {
    state.filters.uf = e.target.value;
    onChange();
  });
  container.querySelector("#sr-f-setor").addEventListener("input", function (e) {
    state.filters.setor = e.target.value;
    onChange();
  });
  container.querySelector("#sr-f-modal").addEventListener("change", function (e) {
    state.filters.modal = e.target.value;
    onChange();
  });
  container.querySelector("#sr-f-contrato").addEventListener("change", function (e) {
    state.filters.contrato = e.target.value;
    onChange();
  });
  container.querySelector("#sr-f-min").addEventListener("input", function (e) {
    state.filters.horasMin = e.target.value;
    onChange();
  });
  container.querySelector("#sr-f-max").addEventListener("input", function (e) {
    state.filters.horasMax = e.target.value;
    onChange();
  });
  container.querySelector("#sr-f-clear").addEventListener("click", function () {
    state.filters = { uf: "", setor: "", modal: "", contrato: "", horasMin: "", horasMax: "" };
    container.querySelector("#sr-f-uf").value = "";
    container.querySelector("#sr-f-setor").value = "";
    container.querySelector("#sr-f-modal").value = "";
    container.querySelector("#sr-f-contrato").value = "";
    container.querySelector("#sr-f-min").value = "";
    container.querySelector("#sr-f-max").value = "";
    onChange();
  });
}

function populateUfFilterOptions(container, study) {
  var select = container.querySelector("#sr-f-uf");
  if (!select) return;

  var seen = {};
  (study.sectors || []).forEach(function (sector) {
    if (isFilled(sector.uf)) {
      seen[sector.uf] = true;
    }
  });
  var values = Object.keys(seen).sort(function (a, b) { return a.localeCompare(b, "pt-BR"); });

  select.innerHTML =
    '<option value="">Todos</option>' +
    values.map(function (uf) { return '<option value="' + escapeHtml(uf) + '">' + escapeHtml(uf) + "</option>"; }).join("");
}

/* ---------- KPI header ---------- */

function buildKpiHtml(kpis) {
  return (
    '<div class="kpi-tile kpi-tile-total">' +
    buildKpiTileInner("Total de setores:", kpis.totalSectors + " setores (" + kpis.totalStores + " lojas)", 100, "#2a78d6") +
    "</div>" +
    '<div class="kpi-tile-row">' +
    '<div class="kpi-tile">' + buildKpiTileInner("Atendidos:", kpis.attendedSectors + " setores (" + kpis.attendedStores + " lojas)", kpis.pctAttended, "#0ca30c") + "</div>" +
    '<div class="kpi-tile">' + buildKpiTileInner("Não atendidos:", kpis.notAttendedSectors + " setores (" + kpis.notAttendedStores + " lojas)", kpis.pctNotAttended, "#d03b3b") + "</div>" +
    "</div>" +
    '<div class="kpi-tile-row">' +
    '<div class="kpi-tile">' + buildKpiTileInner("Full-time:", kpis.fullTimeSectors + " setores (" + kpis.fullTimeStores + " lojas)", kpis.pctFullTime, "#eb6834") + "</div>" +
    '<div class="kpi-tile">' + buildKpiTileInner("Part-time:", kpis.partTimeSectors + " setores (" + kpis.partTimeStores + " lojas)", kpis.pctPartTime, "#4a3aa7") + "</div>" +
    "</div>" +
    '<div class="kpi-tile-row">' +
    '<div class="kpi-tile">' + buildKpiTileInner("VT:", kpis.vtSectors + " setores (" + kpis.vtStores + " lojas)", kpis.pctVT, "#1baf7a") + "</div>" +
    '<div class="kpi-tile">' + buildKpiTileInner("KM:", kpis.motorizadoSectors + " setores (" + kpis.motorizadoStores + " lojas)", kpis.pctMotorizado, "#eda100") + "</div>" +
    "</div>"
  );
}

function buildKpiTileInner(label, value, pct, color) {
  return (
    '<div class="kpi-tile-text">' +
    '<span class="kpi-tile-label">' + escapeHtml(label) + "</span>" +
    '<span class="kpi-tile-value">' + escapeHtml(value) + "</span>" +
    "</div>" +
    '<div class="kpi-meter">' +
    '<div class="kpi-meter-track"><div class="kpi-meter-fill" style="width:' + pct + "%; background-color:" + color + ';"></div></div>' +
    '<span class="kpi-meter-pct">' + pct + "%</span>" +
    "</div>"
  );
}

function formatHours(value) {
  return Math.round(value * 10) / 10 + "h";
}

function escapeHtml(value) {
  /* Escapa também aspas: o valor é usado dentro de atributos (value="...", title="..."). */
  var div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/`/g, "&#96;");
}
