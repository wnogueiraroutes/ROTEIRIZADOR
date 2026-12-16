/* =========================================================
   EVER Routing System - Roteirização engine
   Assigns each store, within its own sector (a promoter's
   already-formed proximity + workload group), to a specific
   weekday — and, for quinzenal/mensal stores, a specific week
   of their visit cycle — subject to each working day's capacity
   (per the chosen schedule, with a flex margin: a day is only
   ever a candidate if the store still fits within that margin,
   or, as a last-resort fallback when no day fits, the least-
   overloaded one). The margin is 2x the sector's own average
   DESLOCAMENTO (travel time between visits) — a sector whose
   stores carry more travel time between them earns more slack
   to let a route run over its day target before another day is
   forced to take the visit instead, since that travel time is
   inherent to the route, not a scheduling inefficiency.

   Which day wins among the fitting candidates is decided in this
   order:
   0. For a store's 2nd+ weekly visit, a day immediately adjacent
      (consecutive) to a day already picked for that SAME store is
      avoided whenever a non-adjacent option is still available —
      a 3x/week store lands on Segunda/Quarta/Sexta instead of
      Segunda/Terça/Quarta. This is a soft preference: at 4x/week
      or more, 6 working days don't leave room to avoid every
      adjacency, so it quietly falls back to criteria 1-2 among
      whatever's left.
   1. Fill ratio (hours already scheduled / that day's own target
      hours) — every day is filled in lockstep relative to ITS OWN
      target, not to the others' absolute hours. This is what
      makes a shorter Sábado (e.g. half of a normal weekday) actually
      end up with its own share of visits instead of being starved:
      without this, the deslocamento margin on the other, longer
      weekdays alone is enough to swallow most of the Full Time week
      before Sábado is ever touched.
   2. Geographic proximity to that day's stores-so-far, but only
      as a tie-breaker among days within FILL_RATIO_TOLERANCE of
      each other — this is what keeps nearby cities (e.g. Jacareí
      and São José dos Campos) landing on the same day instead of
      scattering, without letting that clustering starve a
      smaller-target day like Sábado.
   ========================================================= */

var ALL_WEEK_DAYS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

/* How many average-DESLOCAMENTO's worth of extra time a day is allowed to
   run over its own target before a day is rejected as "doesn't fit" (see
   computeDeslocamentoMargin below). */
var ROUTING_DESLOCAMENTO_MARGIN_LEGS = 2;

/* Sticks across re-renders of the route table (setor/dia changes, edits) — null = no sort applied yet. */
var routeTableCitySort = null;

/* How close two candidate days' fill ratios need to be (as a fraction
   of each day's own target) before geographic proximity is allowed to
   decide between them instead. */
var FILL_RATIO_TOLERANCE = 0.15;

/* Replaces the old fixed escala presets (6x1 integral/meio período, 5x2,
   4x3): instead of picking one of those shapes, the user flags which days
   (Segunda-Sábado; Domingo is never worked) are active, and types each
   active day's own target hours directly (defaulting to the Full Time cap
   split evenly across however many days are flagged, but freely editable
   per day so different days can run different lengths — e.g. a short
   Sábado and longer weekdays — instead of one uniform shift). Segunda-Sexta
   is the default set of active days. */
var ROUTING_DEFAULT_DIAS_ATIVOS = {
  "Segunda": true, "Terça": true, "Quarta": true, "Quinta": true, "Sexta": true, "Sábado": false
};

/** The working days flagged active, falling back to every week day if somehow none are. */
function getRoteirizacaoActiveDays(diasAtivos) {
  var flags = diasAtivos || ROUTING_DEFAULT_DIAS_ATIVOS;
  var active = ALL_WEEK_DAYS.filter(function (day) {
    return flags[day] !== false;
  });
  return active.length > 0 ? active : ALL_WEEK_DAYS.slice();
}

/** FREQUENCIA >= 1 -> semanal; 0.5 -> quinzenal; 0.25 (or anything else) -> mensal. */
function classifyVisitFrequency(frequencia) {
  if (frequencia >= 1) {
    return "semanal";
  }
  if (frequencia === 0.5) {
    return "quinzenal";
  }
  return "mensal";
}

/**
 * Runs Roteirização for every attended sector of the study. Every
 * sector shares the same active-days/hours-per-day schedule — it's a
 * study-wide work calendar, not a per-sector one. Each sector is still
 * scheduled independently within that calendar: it's already the
 * proximity + workload group for one promoter, assigning every one of
 * its stores to a weekday (and, for quinzenal/mensal stores, a week).
 *
 * `options.diasAtivos` picks the active working days (Segunda-Sábado).
 * `options.horasPorDia` gives each active day's own target hours —
 * typed directly by the user. A day missing from it (never edited by
 * hand) falls back to `options.fallbackMaxHours` (the Setorização's
 * Full Time cap) split evenly across the active days — the same
 * number the "Dias ativos" grid shows as that day's placeholder value
 * — never to 0; a day the user never touched must behave exactly like
 * what's on screen, not like a sector with no capacity at all.
 */
function runRoteirizacao(study, options) {
  var diasAtivos = (options && options.diasAtivos) || ROUTING_DEFAULT_DIAS_ATIVOS;
  var horasPorDia = (options && options.horasPorDia) || {};
  var fallbackMaxHours = (options && options.fallbackMaxHours) || 0;
  var workingDays = getRoteirizacaoActiveDays(diasAtivos);
  var evenShare = workingDays.length > 0 ? fallbackMaxHours / workingDays.length : 0;

  var dayHours = {};
  workingDays.forEach(function (day) {
    dayHours[day] = isFilled(horasPorDia[day]) ? Number(horasPorDia[day]) : evenShare;
  });

  study.rows.forEach(function (row) {
    row.ROTEIRO_SLOTS = [];
  });

  var attendedSectors = (study.sectors || []).filter(function (sector) {
    return sector.attended;
  });

  attendedSectors.forEach(function (sector) {
    var sectorRows = study.rows.filter(function (row) {
      return row["SETOR SISTEMA"] === sector.number && isFilled(row.LATITUDE) && isFilled(row.LONGITUDE);
    });
    scheduleSector(sectorRows, workingDays, dayHours);
  });

  study.routingDiasAtivos = diasAtivos;
  study.routingHorasPorDia = horasPorDia;
}

/**
 * Scoped version of runRoteirizacao for exactly ONE sector: resets and
 * reschedules only that sector's own rows, leaving every other sector's
 * existing ROTEIRO_SLOTS untouched. Used by the Resumo panel's per-sector
 * "Roteirizar com escala diferente" action, so a single sector can run a
 * schedule different from the rest of the study (e.g. a promoter who only
 * works 3 days) without discarding everyone else's routing. The custom
 * schedule is also stamped onto the sector itself (customDiasAtivos/
 * customHorasPorDia) purely so the modal can re-open pre-filled with it.
 * `fallbackMaxHours` is the same even-split fallback runRoteirizacao
 * uses for a day the user never typed over by hand (see its own doc
 * comment) — never 0.
 */
function runRoteirizacaoForSector(study, sectorNumber, diasAtivos, horasPorDia, fallbackMaxHours) {
  var sector = (study.sectors || []).filter(function (s) { return s.number === sectorNumber; })[0];
  if (!sector) {
    return;
  }

  var workingDays = getRoteirizacaoActiveDays(diasAtivos);
  var evenShare = workingDays.length > 0 ? (fallbackMaxHours || 0) / workingDays.length : 0;
  var dayHours = {};
  workingDays.forEach(function (day) {
    dayHours[day] = isFilled(horasPorDia[day]) ? Number(horasPorDia[day]) : evenShare;
  });

  var sectorRows = study.rows.filter(function (row) {
    return row["SETOR SISTEMA"] === sectorNumber && isFilled(row.LATITUDE) && isFilled(row.LONGITUDE);
  });

  sectorRows.forEach(function (row) {
    row.ROTEIRO_SLOTS = [];
  });

  scheduleSector(sectorRows, workingDays, dayHours);

  sector.customDiasAtivos = diasAtivos;
  sector.customHorasPorDia = horasPorDia;
}

/** Sum of every active day's flag as a stable string, so two schedules
    compare equal regardless of object identity/key order. */
function diasAtivosFingerprint(diasAtivos) {
  return ALL_WEEK_DAYS.map(function (day) {
    return diasAtivos[day] === false ? "0" : "1";
  }).join("");
}

/** The sector's own schedule if it has a custom one, else the study-wide one. */
function getEffectiveDiasAtivos(study, sector) {
  return (sector && sector.customDiasAtivos) || study.routingDiasAtivos || ROUTING_DEFAULT_DIAS_ATIVOS;
}

/**
 * A duplicate-PDV group (same CNPJ + "NOME PDV" + coordinates, i.e. the
 * same physical store with more than one service line, each line in
 * its own sector per findDuplicateStoreSeparation's hard rule) only
 * really needs its lines spread across DIFFERENT days when there
 * aren't enough visits to cover every working day anyway — at
 * FREQUENCIA sum <= 6, there's always at least one working day (of the
 * 6 in ALL_WEEK_DAYS) that COULD go unvisited if both lines' sectors
 * run on the exact same active days, since neither one, alone or
 * together, has a reason to show up on a day neither works. Above 6,
 * routing already has to touch every working day just to fit the
 * volume in, so this isn't a real risk.
 *
 * Detects exactly that: for each such group, sectors sharing the exact
 * same active-day set (same fingerprint) are flagged as a conflict —
 * every line in that group routed under that shared schedule lands
 * within the same days, so whichever day(s) the schedule leaves
 * inactive get no visit from ANY of them, while the days they do share
 * get redundant, overlapping coverage instead of being split between
 * the two lines.
 *
 * `sectorNumbers`, if given, restricts the result to conflicts
 * involving at least one of those sectors (e.g. "only what's relevant
 * to the sector just routed") — omit it to check the whole study.
 */
function findDuplicateStoreScheduleConflicts(study, sectorNumbers) {
  var scopeFilter = null;
  if (sectorNumbers) {
    scopeFilter = {};
    sectorNumbers.forEach(function (number) { scopeFilter[number] = true; });
  }

  var duplicateGroups = findDuplicateStoreGroups(study.rows);
  var conflicts = [];

  duplicateGroups.forEach(function (indices) {
    var totalFrequencia = indices.reduce(function (sum, index) {
      return sum + (study.rows[index].FREQUENCIA || 0);
    }, 0);
    if (totalFrequencia > 6) {
      return;
    }

    var scheduleBySector = {};
    indices.forEach(function (index) {
      var sectorNumber = study.rows[index]["SETOR SISTEMA"];
      if (!isFilled(sectorNumber) || scheduleBySector[sectorNumber]) {
        return;
      }
      var sector = (study.sectors || []).filter(function (s) { return s.number === sectorNumber; })[0];
      if (!sector) {
        return;
      }
      var diasAtivos = getEffectiveDiasAtivos(study, sector);
      scheduleBySector[sectorNumber] = {
        diasAtivos: diasAtivos,
        fingerprint: diasAtivosFingerprint(diasAtivos)
      };
    });

    var involvedSectorNumbers = Object.keys(scheduleBySector).map(Number);
    if (involvedSectorNumbers.length < 2) {
      return;
    }
    if (scopeFilter && !involvedSectorNumbers.some(function (n) { return scopeFilter[n]; })) {
      return;
    }

    var byFingerprint = {};
    involvedSectorNumbers.forEach(function (sectorNumber) {
      var fingerprint = scheduleBySector[sectorNumber].fingerprint;
      if (!byFingerprint[fingerprint]) {
        byFingerprint[fingerprint] = [];
      }
      byFingerprint[fingerprint].push(sectorNumber);
    });

    Object.keys(byFingerprint).forEach(function (fingerprint) {
      var sectorsSharingSchedule = byFingerprint[fingerprint];
      if (sectorsSharingSchedule.length < 2) {
        return;
      }

      var sharedDiasAtivos = scheduleBySector[sectorsSharingSchedule[0]].diasAtivos;
      var activeDays = ALL_WEEK_DAYS.filter(function (day) { return sharedDiasAtivos[day] !== false; });
      var inactiveDays = ALL_WEEK_DAYS.filter(function (day) { return sharedDiasAtivos[day] === false; });
      if (inactiveDays.length === 0) {
        // All 6 days already active -- no day is left uncovered, nothing to fix.
        return;
      }

      // Deterministic choice: the LAST sector (by number) sharing the
      // schedule is the one suggested for the schedule change, leaving
      // the others as-is.
      var sortedSectors = sectorsSharingSchedule.slice().sort(function (a, b) { return a - b; });
      var sectorToAdjust = sortedSectors[sortedSectors.length - 1];

      conflicts.push({
        storeName: study.rows[indices[0]]["NOME PDV"],
        totalFrequencia: totalFrequencia,
        conflictingSectors: sortedSectors,
        sectorToAdjust: sectorToAdjust,
        sharedActiveDays: activeDays,
        sharedInactiveDays: inactiveDays,
        suggestedNewActiveDay: inactiveDays[0],
        suggestedNewInactiveDay: activeDays[0]
      });
    });
  });

  return conflicts;
}

/**
 * 2x the sector's own average DESLOCAMENTO (in hours) across its stores —
 * how much a day is allowed to run over its own target before a day is
 * rejected as "doesn't fit" in pickClosestDay/pickClosestWeekDay. A sector
 * whose stores carry more travel time between visits earns proportionally
 * more slack; a sector with no DESLOCAMENTO data gets zero margin (every
 * day must fit its target exactly, before the last-resort fallback kicks
 * in).
 */
function computeDeslocamentoMargin(sectorRows) {
  if (sectorRows.length === 0) {
    return 0;
  }
  var total = sectorRows.reduce(function (sum, row) {
    return sum + (row.DESLOCAMENTO || 0);
  }, 0);
  return (total / sectorRows.length) * ROUTING_DESLOCAMENTO_MARGIN_LEGS;
}

function scheduleSector(sectorRows, workingDays, dayHours) {
  var margin = computeDeslocamentoMargin(sectorRows);

  var weeklyRows = [];
  var biweeklyRows = [];
  var monthlyRows = [];

  sectorRows.forEach(function (row) {
    var category = classifyVisitFrequency(row.FREQUENCIA || 0);
    if (category === "quinzenal") {
      biweeklyRows.push(row);
    } else if (category === "mensal") {
      monthlyRows.push(row);
    } else {
      weeklyRows.push(row);
    }
  });

  /* Weekly stores repeat every week, so they're scheduled first as the
     recurring baseline load each working day carries. dayGeoState
     tracks each day's running centroid so later stores can be pulled
     toward whichever day is already geographically closest to them. */
  var dayLoads = {};
  workingDays.forEach(function (day) {
    dayLoads[day] = 0;
  });
  var dayGeoState = createDayGeoState(workingDays);

  orderRowsByProximity(weeklyRows).forEach(function (row) {
    var visitsNeeded = Math.max(1, Math.round(row.FREQUENCIA || 1));
    var visitHours = (row["TEMPO VISITA"] || 0) + (row.DESLOCAMENTO || 0);
    var usedDays = [];

    for (var v = 0; v < visitsNeeded && usedDays.length < workingDays.length; v++) {
      var day = pickClosestDay(workingDays, dayLoads, dayHours, visitHours, usedDays, dayGeoState, row, margin);
      dayLoads[day] += visitHours;
      updateDayGeoState(dayGeoState, day, row);
      usedDays.push(day);
      row.ROTEIRO_SLOTS.push({ week: null, day: day });
    }
  });

  /* Quinzenal stores only need one of the 2 weeks in their cycle; each
     week's capacity AND geographic centroid start from the weekly
     baseline above, since that baseline repeats every week regardless. */
  var biweeklyWeekLoads = { 1: cloneDayLoads(dayLoads), 2: cloneDayLoads(dayLoads) };
  var biweeklyGeoState = { 1: cloneDayGeoState(dayGeoState), 2: cloneDayGeoState(dayGeoState) };
  orderRowsByProximity(biweeklyRows).forEach(function (row) {
    var visitHours = (row["TEMPO VISITA"] || 0) + (row.DESLOCAMENTO || 0);
    var slot = pickClosestWeekDay([1, 2], workingDays, biweeklyWeekLoads, dayHours, visitHours, biweeklyGeoState, row, margin);
    biweeklyWeekLoads[slot.week][slot.day] += visitHours;
    updateDayGeoState(biweeklyGeoState[slot.week], slot.day, row);
    row.ROTEIRO_SLOTS.push(slot);
  });

  /* Mensal stores need one of the 4 weeks in the month; weeks 1/3 and
     2/4 inherit the same quinzenal baseline (odd/even week pattern). */
  var monthlyWeekLoads = {
    1: cloneDayLoads(biweeklyWeekLoads[1]),
    2: cloneDayLoads(biweeklyWeekLoads[2]),
    3: cloneDayLoads(biweeklyWeekLoads[1]),
    4: cloneDayLoads(biweeklyWeekLoads[2])
  };
  var monthlyGeoState = {
    1: cloneDayGeoState(biweeklyGeoState[1]),
    2: cloneDayGeoState(biweeklyGeoState[2]),
    3: cloneDayGeoState(biweeklyGeoState[1]),
    4: cloneDayGeoState(biweeklyGeoState[2])
  };
  orderRowsByProximity(monthlyRows).forEach(function (row) {
    var visitHours = (row["TEMPO VISITA"] || 0) + (row.DESLOCAMENTO || 0);
    var slot = pickClosestWeekDay([1, 2, 3, 4], workingDays, monthlyWeekLoads, dayHours, visitHours, monthlyGeoState, row, margin);
    monthlyWeekLoads[slot.week][slot.day] += visitHours;
    updateDayGeoState(monthlyGeoState[slot.week], slot.day, row);
    row.ROTEIRO_SLOTS.push(slot);
  });

  assignVisitOrders(sectorRows);
}

/**
 * For every (week, day) combination, figures out a sensible visiting
 * sequence (nearest-neighbor path) among the stores scheduled there,
 * and stamps that position onto each slot as `.order` (1, 2, 3...) —
 * this is what the route table and the store popup show instead of a
 * plain checkmark, and the order the map's road route follows.
 */
function assignVisitOrders(sectorRows) {
  var groups = {};

  sectorRows.forEach(function (row) {
    row.ROTEIRO_SLOTS.forEach(function (slot) {
      var key = slot.week + "|" + slot.day;
      if (!groups[key]) {
        groups[key] = [];
      }
      groups[key].push(row);
    });
  });

  Object.keys(groups).forEach(function (key) {
    var parts = key.split("|");
    var week = parts[0] === "null" ? null : Number(parts[0]);
    var day = parts[1];

    var ordered = orderRowsByProximity(groups[key]);
    ordered.forEach(function (row, index) {
      var slot = row.ROTEIRO_SLOTS.filter(function (s) {
        return s.day === day && s.week === week;
      })[0];
      if (slot) {
        slot.order = index + 1;
      }
    });
  });
}

function cloneDayLoads(loads) {
  var clone = {};
  Object.keys(loads).forEach(function (day) {
    clone[day] = loads[day];
  });
  return clone;
}

/** One running centroid per working day, used to pull a store toward whichever day is already closest to it. */
function createDayGeoState(days) {
  var state = {};
  days.forEach(function (day) {
    state[day] = { count: 0, lat: 0, lon: 0 };
  });
  return state;
}

function cloneDayGeoState(state) {
  var clone = {};
  Object.keys(state).forEach(function (day) {
    clone[day] = { count: state[day].count, lat: state[day].lat, lon: state[day].lon };
  });
  return clone;
}

/** Folds a newly assigned store into that day's running centroid (simple incremental average). */
function updateDayGeoState(state, day, row) {
  var entry = state[day];
  entry.lat = (entry.lat * entry.count + row.LATITUDE) / (entry.count + 1);
  entry.lon = (entry.lon * entry.count + row.LONGITUDE) / (entry.count + 1);
  entry.count += 1;
}

/** True if dayA and dayB are immediately consecutive in ALL_WEEK_DAYS (Sábado and next week's Segunda are NOT, since Sunday is off). */
function areDaysAdjacent(dayA, dayB) {
  var indexA = ALL_WEEK_DAYS.indexOf(dayA);
  var indexB = ALL_WEEK_DAYS.indexOf(dayB);
  return Math.abs(indexA - indexB) === 1;
}

/**
 * Picks a day for `row`: first narrows to days that still fit the store
 * within the flex margin (falling back to every candidate day if none
 * fit, so scheduling never gets stuck). Among those, ranking goes:
 * 1. Adjacency penalty (ascending) — how many days already used by
 *    this same store (`excludeDays`) are immediately consecutive to
 *    this candidate. A 3x/week store therefore lands on
 *    Segunda/Quarta/Sexta (penalty 0 every time) instead of
 *    Segunda/Terça/Quarta; at 4x/week+, 6 working days don't leave
 *    room for zero adjacency, so this picks whichever remaining day
 *    creates the FEWEST back-to-back pairs (1) rather than the worst
 *    available option (2, a day sandwiched between two used days).
 * 2. Fill ratio (loads/target) — every day is filled in lockstep
 *    relative to ITS OWN target, not to the others' absolute hours.
 *    This is what makes Sábado meio período (a 4h target, half of a
 *    normal 8h weekday) actually end up with ~4h of visits instead of
 *    being starved: without this, the deslocamento margin on the 5
 *    full weekdays alone is enough to swallow an entire Full Time
 *    week before Sábado is ever touched.
 * 3. Geographic proximity to that day's stores-so-far, but only as a
 *    tie-breaker among days within FILL_RATIO_TOLERANCE of each other
 *    — this is what keeps nearby cities (e.g. Jacareí and São José dos
 *    Campos) landing on the same day instead of scattering, without
 *    letting that clustering starve a smaller-target day like Sábado.
 */
function pickClosestDay(days, loads, dayHours, visitHours, excludeDays, geoState, row, margin) {
  var candidates = days.filter(function (day) {
    return excludeDays.indexOf(day) === -1;
  });
  if (candidates.length === 0) {
    candidates = days.slice();
  }

  var withinLimit = candidates.filter(function (day) {
    return loads[day] + visitHours <= dayHours[day] + margin;
  });
  var pool = withinLimit.length > 0 ? withinLimit : candidates;

  var scored = pool.map(function (day) {
    var adjacencyPenalty = excludeDays.filter(function (usedDay) {
      return areDaysAdjacent(day, usedDay);
    }).length;

    return {
      day: day,
      adjacencyPenalty: adjacencyPenalty,
      fillRatio: loads[day] / dayHours[day],
      distance: geoState[day].count > 0
        ? haversineDistanceKm(row.LATITUDE, row.LONGITUDE, geoState[day].lat, geoState[day].lon)
        : Infinity
    };
  });

  scored.sort(function (a, b) {
    if (a.adjacencyPenalty !== b.adjacencyPenalty) {
      return a.adjacencyPenalty - b.adjacencyPenalty;
    }
    if (Math.abs(a.fillRatio - b.fillRatio) > FILL_RATIO_TOLERANCE) {
      return a.fillRatio - b.fillRatio;
    }
    return a.distance - b.distance;
  });

  return scored[0].day;
}

/** Same idea as pickClosestDay, but choosing across several week options too. */
function pickClosestWeekDay(weeks, days, weekLoads, dayHours, visitHours, weekGeoState, row, margin) {
  var allCombos = [];
  weeks.forEach(function (week) {
    days.forEach(function (day) {
      allCombos.push({ week: week, day: day });
    });
  });

  var withinLimit = allCombos.filter(function (combo) {
    return weekLoads[combo.week][combo.day] + visitHours <= dayHours[combo.day] + margin;
  });
  var pool = withinLimit.length > 0 ? withinLimit : allCombos;

  var scored = pool.map(function (combo) {
    var geo = weekGeoState[combo.week][combo.day];
    return {
      week: combo.week,
      day: combo.day,
      fillRatio: weekLoads[combo.week][combo.day] / dayHours[combo.day],
      distance: geo.count > 0
        ? haversineDistanceKm(row.LATITUDE, row.LONGITUDE, geo.lat, geo.lon)
        : Infinity
    };
  });

  scored.sort(function (a, b) {
    if (Math.abs(a.fillRatio - b.fillRatio) > FILL_RATIO_TOLERANCE) {
      return a.fillRatio - b.fillRatio;
    }
    return a.distance - b.distance;
  });

  return { week: scored[0].week, day: scored[0].day };
}

/** Nearest-neighbor ordering so stores placed on the same day end up close together. */
function orderRowsByProximity(rowsList) {
  var remaining = rowsList.slice();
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
      var distance = haversineDistanceKm(current.LATITUDE, current.LONGITUDE, remaining[i].LATITUDE, remaining[i].LONGITUDE);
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

/* ---------- Route table (Roteiros panel) ---------- */

/** Every sector number that has at least one routed store, ascending. */
function getRoutedSectorNumbers(study) {
  var seen = {};
  study.rows.forEach(function (row) {
    if (row.ROTEIRO_SLOTS && row.ROTEIRO_SLOTS.length > 0 && isFilled(row["SETOR SISTEMA"])) {
      seen[row["SETOR SISTEMA"]] = true;
    }
  });
  return Object.keys(seen)
    .map(Number)
    .sort(function (a, b) {
      return a - b;
    });
}

/**
 * Expected number of visits for a row, based on its FREQUENCIA input:
 * a "semanal" store should end up with round(FREQUENCIA) routed days,
 * while "quinzenal"/"mensal" stores only ever need one occurrence
 * inside their cycle (one of the 2 or 4 weeks).
 */
function getExpectedVisitCount(row) {
  var category = classifyVisitFrequency(row.FREQUENCIA || 0);
  return category === "semanal" ? Math.max(1, Math.round(row.FREQUENCIA || 1)) : 1;
}

/** True when the store's actual routed day count doesn't match its FREQUENCIA input. */
function hasFrequencyMismatch(row) {
  return (row.ROTEIRO_SLOTS || []).length !== getExpectedVisitCount(row);
}

/**
 * Renders the editable route table for ONE sector: base columns (UF,
 * Cidade, Nome do PDV, Frequência, Tempo Visita — the last one rounded
 * to at most 2 decimal places) plus one block of day columns per visit
 * category present in that sector (Semanal: 6 columns; Quinzenal: 6 x
 * 2 weeks = 12; Mensal: 6 x 4 weeks = 24), each cell showing that
 * stop's visiting order for the day (1, 2, 3…). Cidade is sortable
 * (click to toggle A-Z/Z-A; sticks across re-renders via
 * routeTableCitySort). Every day cell has a pencil to edit that
 * store's visiting order for the day — clearing it removes the visit,
 * typing a number adds/moves it — and the Frequência column flags
 * stores whose routed day count no longer matches their FREQUENCIA
 * input.
 */
function renderRouteTable(container, study, sectorNumber, options) {
  var onSave = (options && options.onSave) || function () {};
  var onRoutedDaysChange = (options && options.onRoutedDaysChange) || function () {};
  var isReadOnly = Boolean(options && options.isReadOnly);

  /* Includes rows with an empty ROTEIRO_SLOTS (row.ROTEIRO_SLOTS still
     truthy, just length 0) on purpose — clearing a store's last
     remaining day via the pencil edit below must not make the store
     vanish from the table; it should stay visible with the Frequência
     column's mismatch warning (0 dias roteirizados) so the gap is
     obvious and fixable, instead of silently disappearing. */
  var routedRows = study.rows.filter(function (row) {
    return row.ROTEIRO_SLOTS && row["SETOR SISTEMA"] === sectorNumber;
  });

  if (routedRows.length === 0) {
    container.innerHTML =
      '<div class="empty-state">Nenhuma roteirização realizada ainda para esse setor. Escolha a escala no menu "Roteirização" e clique em "Roteirizar".</div>';
    return;
  }

  if (routeTableCitySort) {
    routedRows = routedRows.slice().sort(function (a, b) {
      var cityA = String(a.CIDADE || "");
      var cityB = String(b.CIDADE || "");
      return routeTableCitySort === "asc" ? cityA.localeCompare(cityB, "pt-BR") : cityB.localeCompare(cityA, "pt-BR");
    });
  }

  /* Only ONE cycle block is rendered at a time. Showing every block at once
     meant up to 47 columns (5 text + 6 weekly + 12 biweekly + 24 monthly),
     which no panel width can display — the day columns always ended up behind
     a horizontal scroll. One block is 11 columns and fits outright. */
  var blocks = getRouteBlocksForSector(study, sectorNumber);
  var activeBlock = null;
  var requestedKey = options && options.blockKey;

  blocks.forEach(function (block) {
    if (block.key === requestedKey) {
      activeBlock = block;
    }
  });
  if (!activeBlock) {
    activeBlock = blocks[0];
  }
  if (!activeBlock) {
    container.innerHTML = '<div class="empty-state">Nenhuma roteirização realizada ainda para esse setor.</div>';
    return;
  }

  /* Rows are narrowed to the block's own cycle. Listing every store with
     blank cells for the cycles it doesn't belong to (what the all-blocks
     table did) only padded the table with empty rows. */
  var blockRows = routedRows.filter(function (row) {
    return classifyVisitFrequency(row.FREQUENCIA || 0) === activeBlock.category;
  });

  var dayHeaderCells = "";
  ALL_WEEK_DAYS.forEach(function (day) {
    dayHeaderCells += "<th>" + day + "</th>";
  });

  var rowsHtml = blockRows.map(function (row, rowIndex) {
    var freqValue = isFilled(row.FREQUENCIA) ? row.FREQUENCIA : "—";
    var freqCell = "<td>" + escapeRouteHtml(freqValue) + (
      hasFrequencyMismatch(row)
        ? '<span class="freq-warning" title="Frequência configurada: ' + escapeRouteHtml(freqValue) +
          " — dias roteirizados: " + row.ROTEIRO_SLOTS.length + '">⚠</span>'
        : ""
    ) + "</td>";

    var cells =
      "<td>" + escapeRouteHtml(row.UF || "—") + "</td>" +
      "<td>" + escapeRouteHtml(row.CIDADE || "—") + "</td>" +
      /* Inner <span> exists so CSS can line-clamp the name to 2 lines —
         -webkit-line-clamp needs a block container, and setting display on a
         <td> would break the table layout. */
      '<td class="route-store-name"><span>' + escapeRouteHtml(row["NOME PDV"] || "—") + "</span></td>" +
      freqCell +
      "<td>" + escapeRouteHtml(isFilled(row["TEMPO VISITA"]) ? formatRouteDecimal(row["TEMPO VISITA"]) : "—") + "</td>" +
      buildDayCells(row, rowIndex, activeBlock.category, activeBlock.category, activeBlock.week, isReadOnly);

    /* data-row-index lets a click anywhere on the row resolve back to the
       store, so the map can jump to it (see options.onRowClick). */
    return '<tr data-row-index="' + rowIndex + '">' + cells + "</tr>";
  }).join("");

  var cidadeSortIndicator = routeTableCitySort === "asc" ? " ▲" : routeTableCitySort === "desc" ? " ▼" : "";

  container.innerHTML =
    '<table class="data-table route-table editable-table">' +
    "<thead>" +
    '<tr><th colspan="5"></th><th colspan="6">' + escapeRouteHtml(activeBlock.label) + "</th></tr>" +
    '<tr><th>UF</th><th class="sortable-th" data-key="cidade">Cidade' + cidadeSortIndicator + "</th><th>Nome do PDV</th><th>Frequência</th><th>Tempo Visita</th>" + dayHeaderCells + "</tr>" +
    "</thead>" +
    "<tbody>" + rowsHtml + "</tbody>" +
    "</table>";

  /* Clicking a row focuses that store on the map. Ignored when the click
     landed on an interactive control (the day-cell pencil, its input, the
     sortable header) so editing a day never also moves the map. */
  var onRowClick = (options && options.onRowClick) || null;
  if (onRowClick) {
    container.querySelectorAll(".route-table tbody tr").forEach(function (tr) {
      tr.classList.add("is-clickable");
      tr.addEventListener("click", function (event) {
        if (event.target.closest(".cell-edit, .cell-input, button, input, select")) {
          return;
        }
        var row = blockRows[Number(tr.dataset.rowIndex)];
        if (row) {
          onRowClick(row);
        }
      });
    });
  }

  var cidadeHeader = container.querySelector('.route-table th[data-key="cidade"]');
  if (cidadeHeader) {
    cidadeHeader.addEventListener("click", function () {
      routeTableCitySort = routeTableCitySort === "asc" ? "desc" : "asc";
      renderRouteTable(container, study, sectorNumber, options);
    });
  }

  if (!isReadOnly) {
    container.querySelectorAll(".route-day-cell").forEach(function (cell) {
      var editBtn = cell.querySelector(".cell-edit");
      if (editBtn) {
        editBtn.addEventListener("click", function () {
          startRouteDayCellEdit(cell);
        });
      }
    });
  }

  function startRouteDayCellEdit(cell) {
    var rowIndex = Number(cell.dataset.rowIndex);
    var day = cell.dataset.day;
    var week = cell.dataset.week === "" ? null : Number(cell.dataset.week);
    var row = blockRows[rowIndex];
    var slot = row.ROTEIRO_SLOTS.filter(function (s) { return s.day === day && s.week === week; })[0];
    var cancelled = false;

    cell.innerHTML = '<input type="number" min="1" step="1" class="cell-input" value="' + (slot ? slot.order : "") + '" />';
    var input = cell.querySelector(".cell-input");
    input.focus();
    input.select();

    input.addEventListener("blur", function () {
      if (cancelled) {
        return;
      }
      commitRouteDayCellEdit(row, day, week, input.value);
      onSave(study);
      onRoutedDaysChange();
      renderRouteTable(container, study, sectorNumber, options);
    });

    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        input.blur();
      } else if (event.key === "Escape") {
        cancelled = true;
        renderRouteTable(container, study, sectorNumber, options);
      }
    });
  }
}

/** Adds/updates/removes a single (day, week) visit slot for a store, from the value typed into its route-table cell. */
function commitRouteDayCellEdit(row, day, week, rawValue) {
  var order = parseInt(rawValue, 10);
  var existingIndex = row.ROTEIRO_SLOTS.findIndex(function (s) { return s.day === day && s.week === week; });

  if (isNaN(order) || order <= 0) {
    if (existingIndex !== -1) {
      row.ROTEIRO_SLOTS.splice(existingIndex, 1);
    }
    return;
  }

  if (existingIndex !== -1) {
    row.ROTEIRO_SLOTS[existingIndex].order = order;
  } else {
    row.ROTEIRO_SLOTS.push({ week: week, day: day, order: order });
  }
}

/**
 * Lists the cycle blocks a sector actually has, one entry per (cycle, week)
 * pair: Semanal has a single week (week === null), Quinzenal has 2 and Mensal
 * has 4. Only blocks with at least one store are returned, so a sector with
 * nothing but weekly stores offers exactly one option.
 *
 * Drives the "Bloco" picker on the Roteiros panel and the block the route
 * table renders — see renderRouteTable's options.blockKey.
 */
function getRouteBlocksForSector(study, sectorNumber) {
  var categories = {};

  study.rows.forEach(function (row) {
    if (row.ROTEIRO_SLOTS && row["SETOR SISTEMA"] === sectorNumber) {
      categories[classifyVisitFrequency(row.FREQUENCIA || 0)] = true;
    }
  });

  var blocks = [];

  if (categories.semanal) {
    blocks.push({ key: "semanal", label: "Semanal", category: "semanal", week: null });
  }
  if (categories.quinzenal) {
    for (var w = 1; w <= 2; w++) {
      blocks.push({
        key: "quinzenal-" + w,
        label: "Quinzenal — Semana " + w,
        category: "quinzenal",
        week: w
      });
    }
  }
  if (categories.mensal) {
    for (var m = 1; m <= 4; m++) {
      blocks.push({
        key: "mensal-" + m,
        label: "Mensal — Semana " + m,
        category: "mensal",
        week: m
      });
    }
  }

  return blocks;
}

function buildDayCells(row, rowIndex, rowCategory, blockCategory, blockWeek, isReadOnly) {
  return ALL_WEEK_DAYS.map(function (day) {
    if (rowCategory !== blockCategory) {
      return "<td></td>";
    }
    var slot = row.ROTEIRO_SLOTS.filter(function (s) {
      return s.day === day && s.week === blockWeek;
    })[0];
    return (
      '<td class="route-day-cell" data-row-index="' + rowIndex + '" data-day="' + day + '" data-week="' + (blockWeek === null ? "" : blockWeek) + '">' +
      '<span class="cell-value">' + (slot ? slot.order : "") + "</span>" +
      (isReadOnly ? "" : '<button class="cell-edit" title="Editar">✏️</button>') +
      "</td>"
    );
  }).join("");
}

/** Days (in order) that have at least one routed store in the given sector. */
function getRoutedDaysForSector(study, sectorNumber) {
  var seen = {};
  study.rows.forEach(function (row) {
    if (row["SETOR SISTEMA"] !== sectorNumber || !row.ROTEIRO_SLOTS) {
      return;
    }
    row.ROTEIRO_SLOTS.forEach(function (slot) {
      seen[slot.day] = true;
    });
  });
  return ALL_WEEK_DAYS.filter(function (day) {
    return seen[day];
  });
}

/** Stores of one sector scheduled on the given day (any week), sorted by visiting order. */
function getSectorDayRows(study, sectorNumber, day) {
  var matches = [];
  study.rows.forEach(function (row) {
    if (row["SETOR SISTEMA"] !== sectorNumber || !row.ROTEIRO_SLOTS) {
      return;
    }
    var slot = row.ROTEIRO_SLOTS.filter(function (s) {
      return s.day === day;
    })[0];
    if (slot) {
      matches.push({ row: row, order: slot.order });
    }
  });

  matches.sort(function (a, b) {
    return a.order - b.order;
  });

  return matches.map(function (match) {
    return match.row;
  });
}

/**
 * Reverses the visiting order of every store the given sector has
 * scheduled on `day` — the same (sector, day) scope "Ver rota no mapa"
 * draws (any week; a store's FIRST slot matching that day name) — last
 * stop becomes first, first becomes last. ROTEIRO_SLOTS only stores an
 * `.order` number per slot, not a time of day, so reversing it is just
 * swapping those numbers end-to-end: a manual override for when the
 * proximity-based order (assignVisitOrders) isn't the sequence the
 * promoter actually wants to drive. Returns false (does nothing) when
 * there are fewer than 2 stores on that day.
 */
function invertRouteOrderForDay(study, sectorNumber, day) {
  var slots = [];
  study.rows.forEach(function (row) {
    if (row["SETOR SISTEMA"] !== sectorNumber || !row.ROTEIRO_SLOTS) {
      return;
    }
    var slot = row.ROTEIRO_SLOTS.filter(function (s) {
      return s.day === day;
    })[0];
    if (slot) {
      slots.push(slot);
    }
  });

  if (slots.length < 2) {
    return false;
  }

  slots.sort(function (a, b) {
    return (a.order || 0) - (b.order || 0);
  });
  var orders = slots.map(function (slot) {
    return slot.order;
  });
  orders.reverse();
  slots.forEach(function (slot, index) {
    slot.order = orders[index];
  });

  return true;
}

function escapeRouteHtml(value) {
  var div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

/** Rounds a number to at most 2 decimal places (e.g. 1.5 stays 1.5, 1.567 becomes 1.57). */
function formatRouteDecimal(value) {
  return Math.round(value * 100) / 100;
}

/* ---------- Full export (all imported columns + setor/modal/contrato/raio + roteirização) ---------- */

/**
 * Builds one spreadsheet-ready table (array of arrays, first row is
 * the header) with every imported column, the system columns (Setor
 * Sistema, Tipo de Contração, Modal, Raio) and the full routing —
 * one day-column block per visit category present anywhere in the
 * study (Semanal/Quinzenal/Mensal), each cell holding that stop's
 * visiting order for the day.
 */
function buildFullExportAoA(study) {
  var allColumns = STORE_COLUMNS.concat(SYSTEM_COLUMNS);

  var hasWeekly = study.rows.some(function (row) {
    return classifyVisitFrequency(row.FREQUENCIA || 0) === "semanal" && row.ROTEIRO_SLOTS && row.ROTEIRO_SLOTS.length > 0;
  });
  var hasBiweekly = study.rows.some(function (row) {
    return classifyVisitFrequency(row.FREQUENCIA || 0) === "quinzenal" && row.ROTEIRO_SLOTS && row.ROTEIRO_SLOTS.length > 0;
  });
  var hasMonthly = study.rows.some(function (row) {
    return classifyVisitFrequency(row.FREQUENCIA || 0) === "mensal" && row.ROTEIRO_SLOTS && row.ROTEIRO_SLOTS.length > 0;
  });

  var routeHeaders = [];
  if (hasWeekly) {
    ALL_WEEK_DAYS.forEach(function (day) {
      routeHeaders.push("Semanal - " + day);
    });
  }
  if (hasBiweekly) {
    for (var w = 1; w <= 2; w++) {
      ALL_WEEK_DAYS.forEach(function (day) {
        routeHeaders.push("Quinzenal S" + w + " - " + day);
      });
    }
  }
  if (hasMonthly) {
    for (var m = 1; m <= 4; m++) {
      ALL_WEEK_DAYS.forEach(function (day) {
        routeHeaders.push("Mensal S" + m + " - " + day);
      });
    }
  }

  var headerRow = allColumns.map(function (col) {
    return col.label;
  }).concat(routeHeaders);

  var dataRows = study.rows.map(function (row) {
    var baseValues = allColumns.map(function (col) {
      var value = row[col.key];
      return isFilled(value) ? value : "";
    });

    var category = classifyVisitFrequency(row.FREQUENCIA || 0);
    var routeValues = [];

    function slotOrder(matchCategory, week, day) {
      if (category !== matchCategory || !row.ROTEIRO_SLOTS) {
        return "";
      }
      var slot = row.ROTEIRO_SLOTS.filter(function (s) {
        return s.day === day && s.week === week;
      })[0];
      return slot ? slot.order : "";
    }

    if (hasWeekly) {
      ALL_WEEK_DAYS.forEach(function (day) {
        routeValues.push(slotOrder("semanal", null, day));
      });
    }
    if (hasBiweekly) {
      for (var w2 = 1; w2 <= 2; w2++) {
        ALL_WEEK_DAYS.forEach(function (day) {
          routeValues.push(slotOrder("quinzenal", w2, day));
        });
      }
    }
    if (hasMonthly) {
      for (var m2 = 1; m2 <= 4; m2++) {
        ALL_WEEK_DAYS.forEach(function (day) {
          routeValues.push(slotOrder("mensal", m2, day));
        });
      }
    }

    return baseValues.concat(routeValues);
  });

  return [headerRow].concat(dataRows);
}
