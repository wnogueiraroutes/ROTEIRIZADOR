/* =========================================================
   EVER Routing System - Downtrade (coleta de pedidos)
   Monthly (4-week cycle) scheduling engine over a Segunda-
   Sábado universe (Domingo never a work day, same as every
   other engine in this app). Each store's FREQ_MENSAL visits
   are spread across the 4 weeks of the cycle, one (week, day)
   slot at a time, under a HARD daily cap
   (DOWNTRADE_DAILY_CAP_HOURS, fixed business rule: 8,4h/8h24,
   counted from arrival at the day's first store to departure
   from its last — travel+service time only, never the
   home<->first/last-store commute) plus a minimum/maximum
   number of visits per day (premissas.visitasMinDia/
   visitasMaxDia).

   There is no real "trânsito médio" measurement anywhere in
   this app (confirmed: every other engine either takes travel
   time as a plain spreadsheet input, or calls a live routing
   API after scheduling, never during it) — so inter-store
   travel time here is an ESTIMATE:
     horas = (distanciaHaversineKm * fatorRota) / velocidadeMediaKmh
   fatorRota inflates the straight-line haversine distance
   toward a plausible real street distance; velocidadeMediaKmh
   is the assumed average speed accounting for urban traffic.
   Both are editable premissas (see
   DOWNTRADE_DEFAULT_VELOCIDADE_KMH/DOWNTRADE_DEFAULT_FATOR_ROTA
   below) — this is a planning estimate, not a measurement.

   Home<->store commute (when the sector has a colaborador
   associated) is tracked SEPARATELY, in KM only, added to the
   sector's monthly total (and so its R$/km cost) but never to
   the 8,4h cap.
   ========================================================= */

var DOWNTRADE_WEEK_DAYS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
var DOWNTRADE_WEEKS = [1, 2, 3, 4];
var DOWNTRADE_DAILY_CAP_HOURS = 8.4;
var DOWNTRADE_FILL_RATIO_TOLERANCE = 0.15;
var DOWNTRADE_STANDARD_DAY_START = "08:00";
var DOWNTRADE_DEFAULT_VELOCIDADE_KMH = 22;
var DOWNTRADE_DEFAULT_FATOR_ROTA = 1.3;

function downtradeRound2(value) {
  return Math.round(value * 100) / 100;
}

function getDowntradeActiveDays(premissas) {
  var flags = (premissas && premissas.diasAtivos) || DOWNTRADE_DEFAULT_DIAS_ATIVOS;
  var active = DOWNTRADE_WEEK_DAYS.filter(function (day) {
    return flags[day] !== false;
  });
  return active.length > 0 ? active : DOWNTRADE_WEEK_DAYS.slice();
}

/** Estimated travel time (hours) for a given straight-line distance —
    see the file header for the formula and its reasoning. */
function downtradeEstimateTravelHours(distanceKm, premissas) {
  var speed = (premissas && premissas.velocidadeMediaKmh) || DOWNTRADE_DEFAULT_VELOCIDADE_KMH;
  var factor = (premissas && premissas.fatorRota) || DOWNTRADE_DEFAULT_FATOR_ROTA;
  if (!speed || speed <= 0) {
    return 0;
  }
  return (distanceKm * factor) / speed;
}

/** Adds a decimal-hours duration to an "HH:MM" time, wrapping at 24h —
    same idea as the equivalent helper in js/vendas-routing.js. */
function addDowntradeHoursToTime(hhmm, hours) {
  var parts = hhmm.split(":");
  var totalMinutes = parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10) + Math.round(hours * 60);
  totalMinutes = ((totalMinutes % 1440) + 1440) % 1440;
  var h = Math.floor(totalMinutes / 60);
  var m = totalMinutes % 60;
  return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m;
}

function downtradeNearestNeighborOrder(rows) {
  var remaining = rows.slice();
  var ordered = [];
  if (remaining.length === 0) {
    return ordered;
  }

  var current = remaining.shift();
  ordered.push(current);

  while (remaining.length > 0) {
    var nearestIndex = 0;
    var nearestDistance = Infinity;
    for (var i = 0; i < remaining.length; i++) {
      var distance = haversineDistanceKm(current.Latitude, current.Longitude, remaining[i].Latitude, remaining[i].Longitude);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestIndex = i;
      }
    }
    current = remaining.splice(nearestIndex, 1)[0];
    ordered.push(current);
  }

  return ordered;
}

/** Cluster A+-style priority order: Diamante's visits are placed (and so
    get first pick of the least-loaded slots) before Ouro, before Prata,
    before Bronze, before Ferro — same reasoning as Roteirização Vendas'
    orderVendasRowsByClusterPriority. Geographic nearest-neighbor order is
    kept WITHIN each tier. */
function downtradeOrderRowsByClusterPriority(rows) {
  var ordered = [];
  DOWNTRADE_CLUSTER_KEYS.forEach(function (cluster) {
    var clusterRows = rows.filter(function (row) { return row.__CLUSTER === cluster; });
    ordered = ordered.concat(downtradeNearestNeighborOrder(clusterRows));
  });
  return ordered;
}

/**
 * Runs Downtrade's monthly roteirização for every sector: distributes each
 * store's FREQ_MENSAL visits across the 4-week cycle's (week, day) slots,
 * then stamps visiting order/entrada/saída and per-leg KM within each
 * slot. Mutates every considered row with `DOWNTRADE_VISITAS`. Also
 * computes each sector's monthly KM/cost totals (inter-store +
 * home<->store commute when a colaborador is associated).
 */
function runDowntradeRoteirizacao(pdvRows, sectors, employees, premissas) {
  var activeDays = getDowntradeActiveDays(premissas);

  pdvRows.forEach(function (row) {
    row.DOWNTRADE_VISITAS = [];
  });

  sectors.forEach(function (sector) {
    var sectorRows = pdvRows.filter(function (row) {
      return !row.__SEM_COORD && row.SETOR_DOWNTRADE === sector.number;
    });
    sector.visitasNaoAlocadas = downtradeScheduleSector(sectorRows, activeDays, premissas);
  });

  computeDowntradeMonthlyTotals(pdvRows, sectors, employees, premissas);
}

/**
 * Places every row's FREQ_MENSAL visits into (week, day) slots: for each
 * candidate slot still under `visitasMaxDia` stops, estimates the added
 * time (travel from whichever stop ALREADY in that slot is nearest to
 * this store, plus the store's own visit duration) and rejects the slot
 * outright if that would push the slot past DOWNTRADE_DAILY_CAP_HOURS —
 * this cap is HARD, never relaxed (unlike the other engines' soft/
   elastic day targets). Among the slots that still fit, prefers (in
 * order): 1) a slot that hasn't reached `visitasMinDia` yet, 2) lowest
 * fill ratio (balances load across the whole cycle), 3) geographically
 * closest. A store with no slot left that fits is left unscheduled for
 * that visit (counted in the returned total) rather than forcing a cap
 * breach — the per-row ordering note on insertion cost: this uses
 * "nearest already-placed stop" as the estimate, not a full re-optimized
 * route, so the real stamped time (downtradeStampDayTimes, run after
 * every row's placement) can differ slightly once a day's final visiting
 * order is fixed; for the compact, radius-bounded sectors this engine
 * builds, that gap is expected to be small, same tradeoff every other
 * greedy day-builder in this app already makes.
 */
function downtradeScheduleSector(sectorRows, activeDays, premissas) {
  var visitasMinDia = isFilled(premissas.visitasMinDia) ? premissas.visitasMinDia : 0;
  var visitasMaxDia = isFilled(premissas.visitasMaxDia) && premissas.visitasMaxDia > 0 ? premissas.visitasMaxDia : Infinity;

  var slotState = {};
  DOWNTRADE_WEEKS.forEach(function (week) {
    slotState[week] = {};
    activeDays.forEach(function (day) {
      slotState[week][day] = { rows: [], totalHoras: 0 };
    });
  });

  var naoAlocadas = 0;

  downtradeOrderRowsByClusterPriority(sectorRows).forEach(function (row) {
    var usedSlots = {};
    // Quantas visitas DESTA loja já caíram em cada semana — o objetivo é
    // espalhar (ex.: 4x/mês vira ~1 por semana), não empilhar todas as
    // visitas do mês na semana 1 só porque, pra uma loja isolada, todo
    // slot ainda vazio pontua exatamente igual sem esse desempate.
    var weekUsage = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (var v = 0; v < row.FREQ_MENSAL; v++) {
      var slot = downtradePickDowntradeSlot(slotState, activeDays, row, premissas, usedSlots, visitasMinDia, visitasMaxDia, weekUsage);
      if (!slot) {
        naoAlocadas++;
        continue;
      }

      var state = slotState[slot.week][slot.day];
      state.rows.push(row);
      state.totalHoras = slot.newTotal;
      usedSlots[slot.week + "|" + slot.day] = true;
      weekUsage[slot.week]++;
      row.DOWNTRADE_VISITAS.push({ week: slot.week, day: slot.day, duracao: row.TEMPO_VISITA_CALC });
    }
  });

  DOWNTRADE_WEEKS.forEach(function (week) {
    activeDays.forEach(function (day) {
      var state = slotState[week][day];
      if (state.rows.length > 0) {
        downtradeStampDayTimes(state.rows, week, day, premissas);
      }
    });
  });

  return naoAlocadas;
}

function downtradePickDowntradeSlot(slotState, activeDays, row, premissas, usedSlots, visitasMinDia, visitasMaxDia, weekUsage) {
  var candidates = [];

  DOWNTRADE_WEEKS.forEach(function (week) {
    activeDays.forEach(function (day) {
      var key = week + "|" + day;
      if (usedSlots[key]) {
        return;
      }

      var state = slotState[week][day];
      if (state.rows.length >= visitasMaxDia) {
        return;
      }

      var nearestDistance = state.rows.length > 0 ? downtradeNearestMemberDistanceKm(state.rows, row) : 0;
      var travelHoras = downtradeEstimateTravelHours(nearestDistance, premissas);
      var newTotal = downtradeRound1(state.totalHoras + travelHoras + row.TEMPO_VISITA_CALC);

      if (newTotal > DOWNTRADE_DAILY_CAP_HOURS) {
        return;
      }

      candidates.push({
        week: week,
        day: day,
        newTotal: newTotal,
        weekUsage: weekUsage ? weekUsage[week] || 0 : 0,
        needsMin: state.rows.length < visitasMinDia,
        fillRatio: newTotal / DOWNTRADE_DAILY_CAP_HOURS,
        distance: nearestDistance
      });
    });
  });

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort(function (a, b) {
    // Espalha as visitas do MÊS por semanas diferentes primeiro — uma loja
    // de 4x/mês deve cair em ~1 semana cada, não todas empilhadas na
    // semana 1 só porque, vazio, todo slot pontua igual.
    if (a.weekUsage !== b.weekUsage) {
      return a.weekUsage - b.weekUsage;
    }
    if (a.needsMin !== b.needsMin) {
      return a.needsMin ? -1 : 1;
    }
    if (Math.abs(a.fillRatio - b.fillRatio) > DOWNTRADE_FILL_RATIO_TOLERANCE) {
      return a.fillRatio - b.fillRatio;
    }
    return a.distance - b.distance;
  });

  return candidates[0];
}

/**
 * Sequences one (week, day) slot's stops by nearest-neighbor proximity and
 * stamps `.order`/`.entrada`/`.saida`/`.kmDeslocamento` onto each visit —
 * the REAL path cost for this final order (not the placement-time
 * estimate), starting from `premissas.horaInicioPadrao`. The first stop of
 * the day has `kmDeslocamento = 0` (home<->store commute is tracked
 * separately, see computeDowntradeMonthlyTotals — it never feeds this
 * clock, per the user's rule that the 8,4h cap only counts from arrival
 * at the first store to departure from the last).
 */
function downtradeStampDayTimes(rows, week, day, premissas) {
  var ordered = downtradeNearestNeighborOrder(rows);
  var currentTime = (premissas && premissas.horaInicioPadrao) || DOWNTRADE_STANDARD_DAY_START;
  var previousRow = null;

  ordered.forEach(function (row, index) {
    var visit = row.DOWNTRADE_VISITAS.filter(function (v) { return v.week === week && v.day === day; })[0];

    var travelHoras = 0;
    if (previousRow) {
      var distanceKm = haversineDistanceKm(previousRow.Latitude, previousRow.Longitude, row.Latitude, row.Longitude);
      travelHoras = downtradeEstimateTravelHours(distanceKm, premissas);
      visit.kmDeslocamento = downtradeRound2(distanceKm);
    } else {
      visit.kmDeslocamento = 0;
    }

    currentTime = addDowntradeHoursToTime(currentTime, travelHoras);
    visit.order = index + 1;
    visit.entrada = currentTime;
    currentTime = addDowntradeHoursToTime(currentTime, visit.duracao);
    visit.saida = currentTime;

    previousRow = row;
  });
}

function downtradeNearestMemberDistanceKm(memberRows, candidateRow) {
  var nearest = Infinity;
  memberRows.forEach(function (member) {
    var distance = haversineDistanceKm(member.Latitude, member.Longitude, candidateRow.Latitude, candidateRow.Longitude);
    if (distance < nearest) {
      nearest = distance;
    }
  });
  return nearest;
}

/**
 * After roteirização, computes each sector's monthly KM/cost: sums every
 * visit's own `kmDeslocamento` (inter-store legs, already stamped by
 * downtradeStampDayTimes) plus — only when the sector has a colaborador
 * associated with a geocoded home AND at least 1 active (week, day) with
 * visits — a home->first-store and last-store->home leg for EVERY such
 * day in the cycle. Home legs are KM/cost only: they never touch
 * `DOWNTRADE_VISITAS`/entrada/saída, since they don't count toward the
 * 8,4h cap.
 */
function computeDowntradeMonthlyTotals(pdvRows, sectors, employees, premissas) {
  var kmRate = (premissas && premissas.kmRate) || 0;

  sectors.forEach(function (sector) {
    var sectorRows = pdvRows.filter(function (row) { return row.SETOR_DOWNTRADE === sector.number; });

    var kmEntreLojas = 0;
    var dayGroups = {};
    sectorRows.forEach(function (row) {
      (row.DOWNTRADE_VISITAS || []).forEach(function (visit) {
        kmEntreLojas += visit.kmDeslocamento || 0;
        var key = visit.week + "|" + visit.day;
        if (!dayGroups[key]) {
          dayGroups[key] = [];
        }
        dayGroups[key].push({ row: row, visit: visit });
      });
    });

    var kmCasaLoja = 0;
    var employee = isFilled(sector.colaboradorId)
      ? (employees || []).filter(function (e) { return e.CODIGO === sector.colaboradorId; })[0]
      : null;

    if (employee && isFilled(employee.LATITUDE) && isFilled(employee.LONGITUDE)) {
      Object.keys(dayGroups).forEach(function (key) {
        var pairs = dayGroups[key].slice().sort(function (a, b) { return a.visit.order - b.visit.order; });
        var first = pairs[0].row;
        var last = pairs[pairs.length - 1].row;

        kmCasaLoja += haversineDistanceKm(employee.LATITUDE, employee.LONGITUDE, first.Latitude, first.Longitude);
        kmCasaLoja += haversineDistanceKm(last.Latitude, last.Longitude, employee.LATITUDE, employee.LONGITUDE);
      });
    }

    sector.colaboradorNome = employee ? employee["NOME COLABORADOR"] : "";
    sector.kmEntreLojas = downtradeRound2(kmEntreLojas);
    sector.kmCasaLoja = downtradeRound2(kmCasaLoja);
    sector.kmTotalMes = downtradeRound2(kmEntreLojas + kmCasaLoja);
    sector.custoTotalMes = downtradeRound2(sector.kmTotalMes * kmRate);
  });
}

/* ---------- Export (one row per visit) ---------- */

var DOWNTRADE_EXPORT_HEADERS = [
  "Semana", "Dia", "Setor / Rota", "Colaborador", "Cluster", "Ponto de Venda",
  "UF", "Cidade", "Tempo de visita (h)", "Horário de entrada", "Horário de saída",
  "Ordem da visita", "KM até esta loja"
];

function buildDowntradeExportAoA(study) {
  var sectorByNumber = {};
  (study.sectors || []).forEach(function (sector) {
    sectorByNumber[sector.number] = sector;
  });

  var dataRows = [];

  study.pdvRows.forEach(function (row) {
    if (row.__SEM_COORD || !isFilled(row.SETOR_DOWNTRADE) || !row.DOWNTRADE_VISITAS) {
      return;
    }
    var sector = sectorByNumber[row.SETOR_DOWNTRADE];

    row.DOWNTRADE_VISITAS.forEach(function (visit) {
      dataRows.push({
        sortWeek: visit.week,
        sortDay: DOWNTRADE_WEEK_DAYS.indexOf(visit.day),
        sortSector: row.SETOR_DOWNTRADE,
        sortOrder: visit.order,
        values: [
          "Semana " + visit.week,
          visit.day,
          sector ? sector.rota : "",
          sector ? sector.colaboradorNome : "",
          row.__CLUSTER,
          row["Nome PDV"],
          row["UF"],
          row["Cidade"],
          visit.duracao,
          visit.entrada,
          visit.saida,
          visit.order,
          visit.kmDeslocamento
        ]
      });
    });
  });

  dataRows.sort(function (a, b) {
    if (a.sortWeek !== b.sortWeek) return a.sortWeek - b.sortWeek;
    if (a.sortDay !== b.sortDay) return a.sortDay - b.sortDay;
    if (a.sortSector !== b.sortSector) return a.sortSector - b.sortSector;
    return a.sortOrder - b.sortOrder;
  });

  return [DOWNTRADE_EXPORT_HEADERS].concat(dataRows.map(function (item) { return item.values; }));
}
