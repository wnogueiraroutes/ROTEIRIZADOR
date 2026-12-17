/* =========================================================
   EVER Routing System - Relatórios page logic
   Pick a client, then one of its studies, and see a simple set of
   stat cards (total stores, attended/unattended, sectors by
   contrato and modal) plus the same numbers broken down by UF.
   This is a study-wide summary — not the per-sector Resumo table
   (that one still lives in the Mapa screen).
   ========================================================= */

var allStudies = [];
var currentReportStudy = null;

document.addEventListener("DOMContentLoaded", function () {
  getAllStudies()
    .then(function (studies) {
      allStudies = studies;
      populateClientPicker();

      var params = new URLSearchParams(window.location.search);
      var initialId = Number(params.get("id"));
      var initialStudy = studies.filter(function (s) { return s.id === initialId; })[0];

      if (initialStudy) {
        document.getElementById("cliente-picker").value = initialStudy.client;
        populateStudyPicker(initialStudy.client);
        document.getElementById("study-picker").value = String(initialStudy.id);
        showReportFor(initialStudy.id);
      }
    })
    .catch(function (error) {
      console.error("Error loading studies:", error);
    });

  document.getElementById("cliente-picker").addEventListener("change", function (event) {
    populateStudyPicker(event.target.value);
    showEmptyState();
  });

  document.getElementById("study-picker").addEventListener("change", function (event) {
    var id = Number(event.target.value);
    if (isNaN(id)) {
      showEmptyState();
      return;
    }
    showReportFor(id);
  });
});

/* ---------- Pickers ---------- */

function populateClientPicker() {
  var select = document.getElementById("cliente-picker");
  var seen = {};
  allStudies.forEach(function (study) {
    seen[study.client] = true;
  });
  var clients = Object.keys(seen).sort(function (a, b) {
    return a.localeCompare(b, "pt-BR");
  });

  select.innerHTML =
    '<option value="">Selecione...</option>' +
    clients.map(function (client) {
      return '<option value="' + escapeHtml(client) + '">' + escapeHtml(client) + "</option>";
    }).join("");
}

function populateStudyPicker(client) {
  var select = document.getElementById("study-picker");

  if (!client) {
    select.innerHTML = '<option value="">Selecione um cliente primeiro</option>';
    return;
  }

  var studiesForClient = allStudies.filter(function (study) {
    return study.client === client;
  });

  if (studiesForClient.length === 0) {
    select.innerHTML = '<option value="">Nenhum estudo para esse cliente</option>';
    return;
  }

  select.innerHTML =
    '<option value="">Selecione...</option>' +
    studiesForClient.map(function (study) {
      return '<option value="' + study.id + '">' + escapeHtml(study.studyName + " (" + study.type + ")") + "</option>";
    }).join("");
}

function showEmptyState() {
  currentReportStudy = null;
  document.getElementById("report-empty").hidden = false;
  document.getElementById("report-container").hidden = true;
}

function showReportFor(id) {
  var listed = allStudies.filter(function (s) { return s.id === id; })[0];
  if (!listed) {
    showEmptyState();
    return;
  }

  /* A lista traz só o resumo dos estudos; as lojas e setores vêm do banco sob demanda. */
  getStudyById(id)
    .then(function (study) {
      if (!study) {
        showEmptyState();
        return;
      }

      currentReportStudy = study;
      document.getElementById("report-empty").hidden = true;
      document.getElementById("report-container").hidden = false;

      renderStatCards(study);
      renderUfTable(study);
    })
    .catch(function (error) {
      console.error("Error loading study:", error);
      showEmptyState();
    });
}

/* ---------- Study-wide KPIs ---------- */

function findSectorByNumber(study, number) {
  return (study.sectors || []).filter(function (sector) {
    return sector.number === number;
  })[0];
}

function computeStudyKpis(study) {
  var totalLojas = study.rows.length;
  var attendedSectors = (study.sectors || []).filter(function (sector) {
    return sector.attended;
  });
  var attendedNumbers = {};
  attendedSectors.forEach(function (sector) {
    attendedNumbers[sector.number] = true;
  });

  var atendidas = study.rows.filter(function (row) {
    return attendedNumbers[row["SETOR SISTEMA"]];
  }).length;

  var fullTime = attendedSectors.filter(function (s) { return s.contrato === "Full Time"; }).length;
  var partTime = attendedSectors.filter(function (s) { return s.contrato === "Part Time"; }).length;
  var vt = attendedSectors.filter(function (s) { return s.modal === "VT"; }).length;
  var km = attendedSectors.filter(function (s) { return s.modal === "Motorizado"; }).length;

  return {
    totalLojas: totalLojas,
    atendidas: atendidas,
    semAtendimento: totalLojas - atendidas,
    fullTime: fullTime,
    partTime: partTime,
    vt: vt,
    km: km
  };
}

function pct(part, total) {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

function renderStatCards(study) {
  var kpis = computeStudyKpis(study);
  var totalSetoresAtendidos = kpis.fullTime + kpis.partTime;
  var grid = document.getElementById("stat-card-grid");

  grid.innerHTML =
    buildSimpleStatCard("Total de Lojas", kpis.totalLojas, null) +
    buildSimpleStatCard("Lojas Atendidas", kpis.atendidas, pct(kpis.atendidas, kpis.totalLojas)) +
    buildSimpleStatCard("Lojas Sem Atendimento", kpis.semAtendimento, pct(kpis.semAtendimento, kpis.totalLojas)) +
    buildSplitStatCard(
      "Setores Atendidos por Contrato",
      "Full Time", kpis.fullTime, pct(kpis.fullTime, totalSetoresAtendidos),
      "Part Time", kpis.partTime, pct(kpis.partTime, totalSetoresAtendidos)
    ) +
    buildSplitStatCard(
      "Setores Atendidos por Modal",
      "VT", kpis.vt, pct(kpis.vt, totalSetoresAtendidos),
      "KM", kpis.km, pct(kpis.km, totalSetoresAtendidos)
    );
}

function buildSimpleStatCard(title, value, percent) {
  var percentHtml = percent === null ? "" : '<span class="stat-card-pct">' + percent + "%</span>";
  return (
    '<div class="stat-card">' +
    '<div class="stat-card-title">' + escapeHtml(title) + "</div>" +
    '<div class="stat-card-value">' + value + " " + percentHtml + "</div>" +
    "</div>"
  );
}

function buildSplitStatCard(title, labelA, valueA, percentA, labelB, valueB, percentB) {
  return (
    '<div class="stat-card">' +
    '<div class="stat-card-title">' + escapeHtml(title) + "</div>" +
    '<div class="stat-card-split">' +
    '<div class="stat-card-split-item"><span class="stat-card-value">' + valueA + ' <span class="stat-card-pct">' + percentA + '%</span></span><span class="stat-card-sublabel">' + escapeHtml(labelA) + "</span></div>" +
    '<div class="stat-card-split-item"><span class="stat-card-value">' + valueB + ' <span class="stat-card-pct">' + percentB + '%</span></span><span class="stat-card-sublabel">' + escapeHtml(labelB) + "</span></div>" +
    "</div>" +
    "</div>"
  );
}

/* ---------- Consolidated by UF ---------- */

function buildUfConsolidatedRows(study) {
  var attendedSectors = (study.sectors || []).filter(function (sector) {
    return sector.attended;
  });
  var attendedNumbers = {};
  attendedSectors.forEach(function (sector) {
    attendedNumbers[sector.number] = true;
  });

  var ufSet = {};
  study.rows.forEach(function (row) {
    if (isFilled(row.UF)) {
      ufSet[row.UF] = true;
    }
  });
  attendedSectors.forEach(function (sector) {
    if (isFilled(sector.uf)) {
      ufSet[sector.uf] = true;
    }
  });

  var ufs = Object.keys(ufSet).sort(function (a, b) {
    return a.localeCompare(b, "pt-BR");
  });

  return ufs.map(function (uf) {
    var ufRows = study.rows.filter(function (row) {
      return row.UF === uf;
    });
    var atendidas = ufRows.filter(function (row) {
      return attendedNumbers[row["SETOR SISTEMA"]];
    }).length;

    var ufSectors = attendedSectors.filter(function (sector) {
      return sector.uf === uf;
    });

    return {
      uf: uf,
      totalLojas: ufRows.length,
      atendidas: atendidas,
      semAtendimento: ufRows.length - atendidas,
      fullTime: ufSectors.filter(function (s) { return s.contrato === "Full Time"; }).length,
      partTime: ufSectors.filter(function (s) { return s.contrato === "Part Time"; }).length,
      vt: ufSectors.filter(function (s) { return s.modal === "VT"; }).length,
      km: ufSectors.filter(function (s) { return s.modal === "Motorizado"; }).length
    };
  });
}

function renderUfTable(study) {
  var rows = buildUfConsolidatedRows(study);
  var table = document.getElementById("uf-table");

  if (rows.length === 0) {
    table.innerHTML = '<tbody><tr><td class="empty-state">Sem dados de UF para esse estudo.</td></tr></tbody>';
    return;
  }

  var theadHtml =
    "<thead><tr>" +
    "<th>UF</th><th>Total de Lojas</th><th>Lojas Atendidas</th><th>Lojas Sem Atendimento</th>" +
    "<th>Setores Full Time</th><th>Setores Part Time</th><th>Setores VT</th><th>Setores KM</th>" +
    "</tr></thead>";

  var rowsHtml = rows.map(function (row) {
    return (
      "<tr>" +
      "<td>" + escapeHtml(row.uf) + "</td>" +
      "<td>" + row.totalLojas + "</td>" +
      "<td>" + row.atendidas + "</td>" +
      "<td>" + row.semAtendimento + "</td>" +
      "<td>" + row.fullTime + "</td>" +
      "<td>" + row.partTime + "</td>" +
      "<td>" + row.vt + "</td>" +
      "<td>" + row.km + "</td>" +
      "</tr>"
    );
  }).join("");

  var totals = rows.reduce(function (acc, row) {
    acc.totalLojas += row.totalLojas;
    acc.atendidas += row.atendidas;
    acc.semAtendimento += row.semAtendimento;
    acc.fullTime += row.fullTime;
    acc.partTime += row.partTime;
    acc.vt += row.vt;
    acc.km += row.km;
    return acc;
  }, { totalLojas: 0, atendidas: 0, semAtendimento: 0, fullTime: 0, partTime: 0, vt: 0, km: 0 });

  var totalRowHtml =
    '<tr class="table-total-row">' +
    "<td>Total</td>" +
    "<td>" + totals.totalLojas + "</td>" +
    "<td>" + totals.atendidas + "</td>" +
    "<td>" + totals.semAtendimento + "</td>" +
    "<td>" + totals.fullTime + "</td>" +
    "<td>" + totals.partTime + "</td>" +
    "<td>" + totals.vt + "</td>" +
    "<td>" + totals.km + "</td>" +
    "</tr>";

  table.innerHTML = theadHtml + "<tbody>" + rowsHtml + totalRowHtml + "</tbody>";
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
