/* =========================================================
   EVER Routing System - Roteirização Vendas
   Weekly scheduling engine over a Segunda-Sábado universe
   (Domingo is never a work day and is excluded from the whole
   analysis). Which of those 6 days are actually in play is a
   premise — "dias ativos" — not a fixed preset: it defaults to
   Segunda-Sexta, but any subset can be flagged on, replacing the
   old fixed escala presets (6x1 integral, 6x1 meio período, 5x2,
   4x3) with one flexible day-flag control. Each active day defaults
   to cargaHorariaMaxSetor (the sectorization's own weekly standard,
   default 42h) divided evenly across however many days are flagged
   active — 5 active days -> 8.4h/day, 6 -> 7h/day, etc. — but the
   editable field next to each day's checkbox overrides that day's
   own target individually, so different days can run different
   lengths (e.g. a short Sábado and longer weekdays) instead of a
   single uniform shift.
   Stores are placed onto a day one CLUSTER TIER at a time — all of
   a sector's A+ visits first, then A, then B, then C, then D (see
   orderVendasRowsByClusterPriority) — so a higher-priority cluster
   always gets first pick of whichever day is least loaded so far;
   within a tier, visits are still placed by fill ratio + geographic
   proximity (Cluster D additionally uses the business's fixed day-
   fill order, Quarta first, as a tie-breaker). Afterward, every
   day's actual visit durations are rescaled (stretched or shrunk)
   so the day's total is always EXACTLY the standard, but NOT
   proportionally across every visit anymore — Cluster A+ is
   protected from that adjustment (it "needs its attendance time"
   most), Cluster D absorbs the most of it, A/B/C in between (see
   rescaleVendasDayToStandard) — e.g. on a day mixing an A+ and a D
   store, the D store's duration flexes to absorb the day's
   over/undershoot while the A+ store's stays close to its own
   estimate. Also builds the flat, one-row-per-visit export.
   ========================================================= */

var VENDAS_WEEK_DAYS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
var VENDAS_DAY_PRIORITY = ["Quarta", "Terça", "Segunda", "Quinta", "Sexta", "Sábado"];
var VENDAS_ROUTING_FLEX_MULTIPLIER = 1.2;
var VENDAS_FILL_RATIO_TOLERANCE = 0.15;

/* Fallback start times, only used if a study's escala variante is missing
   its own horaInicioRua/horaInicioOutros maps (e.g. a study saved before
   this per-variante, per-day start time existed). The REAL, day-and-
   variante-aware values live in VENDAS_DEFAULT_ESCALA_VARIANTES and are
   looked up through getVendasDayStartTime. */
var VENDAS_DAY_START_RUA = "09:00";
var VENDAS_DAY_START_OUTROS = "11:00";

/**
 * Which clock time a day's visiting sequence starts at: looks up
 * `horaInicioRua[day]` when the day's FIRST visit (after the
 * rua-before-shopping reordering already applied by
 * orderVendasPairsByProximity) is a street store, `horaInicioOutros[day]`
 * otherwise — both maps coming from whichever escala variante (or
 * Magazine Luiza's own) applies to this sector, since Turno 1's start time
 * isn't fixed, it depends on which folga model the sector follows (see
 * getVendasSectorDayPlan). Falls back to the flat 09:00/11:00 constants
 * when the day isn't in the map at all.
 */
function getVendasDayStartTime(firstRow, day, horaInicioRua, horaInicioOutros) {
  if (isVendasShoppingStore(firstRow)) {
    return (horaInicioOutros && horaInicioOutros[day]) || VENDAS_DAY_START_OUTROS;
  }
  return (horaInicioRua && horaInicioRua[day]) || VENDAS_DAY_START_RUA;
}

/** The subset of VENDAS_WEEK_DAYS flagged active in premissas.diasAtivos (falls back to the Segunda-Sexta default for studies saved before this premise existed). */
function getVendasActiveDays(premissas) {
  var flags = (premissas && premissas.diasAtivos) || VENDAS_DEFAULT_DIAS_ATIVOS;
  var active = VENDAS_WEEK_DAYS.filter(function (day) {
    return flags[day] !== false;
  });
  return active.length > 0 ? active : VENDAS_WEEK_DAYS.slice();
}

/**
 * Each active day's target hours: `premissas.horasPorDia[day]` when the
 * user has typed a value for that specific day (the per-day editable
 * field next to its checkbox — lets different days run different
 * lengths, e.g. a short Sábado and longer weekdays), otherwise
 * cargaHorariaMaxSetor split evenly across the active days, same as
 * before that field existed.
 */
function getVendasDayHoursMap(premissas, activeDays) {
  var weeklyStandard = (premissas && premissas.cargaHorariaMaxSetor) || VENDAS_DEFAULT_CARGA_HORARIA_SEMANAL;
  var overrides = (premissas && premissas.horasPorDia) || {};
  var evenShare = weeklyStandard / activeDays.length;

  var map = {};
  activeDays.forEach(function (day) {
    map[day] = isFilled(overrides[day]) ? Number(overrides[day]) : evenShare;
  });
  return map;
}

/**
 * Runs Roteirização for every sector: assigns each of its stores'
 * weekly visits (FREQ_SEMANAL of them) to one of the active days,
 * then stamps visiting order and Horário de entrada/saída per day.
 * Mutates every considered row with `VISITAS_VENDAS`. Active days/hours are
 * resolved PER SECTOR (see getVendasSectorDayPlan) — Magazine Luiza sectors
 * and the 60/40 escala variantes override the study-wide diasAtivos premise.
 */
function runVendasRoteirizacao(pdvRows, sectors, premissas) {
  var variantBySectorNumber = resolveVendasVariantBySector(sectors, premissas);

  pdvRows.forEach(function (row) {
    row.VISITAS_VENDAS = [];
  });

  sectors.forEach(function (sector) {
    var sectorRows = pdvRows.filter(function (row) {
      return !row.__EXCLUIDA_ESTOQUE && row.SETOR_VENDAS === sector.number;
    });
    var dayPlan = getVendasSectorDayPlan(sector, variantBySectorNumber[sector.number], premissas);
    scheduleVendasSector(sectorRows, dayPlan.dayHoursMap, dayPlan.activeDays);
    assignVisitOrdersAndTimes(sectorRows, dayPlan.dayHoursMap, Boolean(premissas.considerarAlmoco), dayPlan.horaInicioRua, dayPlan.horaInicioOutros);
  });
}

/**
 * Decides, once per sector, which of the 2 configured escala variantes
 * (premissas.escalaVariantes.A/B — which day is the folga, which is the
 * short day) it follows: a deterministic split by sector NUMBER order (not
 * random, not by load), so re-running Roteirização without re-Setorizar
 * reproduces the same assignment every time. Magazine Luiza sectors are left
 * out of the split (and out of the percentual math) entirely — they follow
 * their own fixed-folga rule instead, in getVendasSectorDayPlan.
 */
function resolveVendasVariantBySector(sectors, premissas) {
  var variantes = (premissas && premissas.escalaVariantes) || VENDAS_DEFAULT_ESCALA_VARIANTES;
  var nonMlSectors = sectors
    .filter(function (sector) { return !sector.escalaEspecialML; })
    .slice()
    .sort(function (a, b) { return a.number - b.number; });

  var countA = Math.round(nonMlSectors.length * ((variantes.A.percentual || 0) / 100));

  var result = {};
  nonMlSectors.forEach(function (sector, index) {
    result[sector.number] = index < countA ? "A" : "B";
  });
  return result;
}

/**
 * Resolves one sector's actual active days / hours-per-day map, PLUS which
 * clock time each Turno starts at per day (horaInicioRua/horaInicioOutros
 * — see VENDAS_DEFAULT_ESCALA_VARIANTES and getVendasDayStartTime): the
 * start time isn't just about Turno 1 (rua) vs Turno 2 (resto) anymore, it
 * also depends on WHICH folga model the sector follows, since the 2
 * reference escalas start Turno 1 at a different clock time (09:00 in the
 * Terça-folga model, 10:00 in the Quarta-folga one).
 *
 * Magazine Luiza sectors always get a fixed Terça folga — the global
 * horasPorDia premise otherwise applies unchanged, since the client's rule
 * is only about WHICH day is off, not a different hour shape — and since
 * that folga day matches Variante A's (Terça), they reuse Variante A's own
 * start-time maps too. Every other sector follows whichever escala
 * variante (A/B) resolveVendasVariantBySector assigned it, reading that
 * variante's OWN horasPorDia/horaInicioRua/horaInicioOutros maps (not the
 * global ones) so each variante's "dia curto" and start times stick
 * regardless of the study-wide diasAtivos/horasPorDia premise.
 */
function getVendasSectorDayPlan(sector, variantKey, premissas) {
  var variantes = (premissas && premissas.escalaVariantes) || VENDAS_DEFAULT_ESCALA_VARIANTES;

  if (sector.escalaEspecialML) {
    var mlActiveDays = VENDAS_WEEK_DAYS.filter(function (day) {
      return day !== VENDAS_MAGAZINE_LUIZA_FOLGA_DAY;
    });
    var variantA = variantes.A || VENDAS_DEFAULT_ESCALA_VARIANTES.A;
    return {
      activeDays: mlActiveDays,
      dayHoursMap: getVendasDayHoursMap(premissas, mlActiveDays),
      horaInicioRua: variantA.horaInicioRua || {},
      horaInicioOutros: variantA.horaInicioOutros || {}
    };
  }

  var variant = variantes[variantKey] || variantes.A;
  var variantFlags = variant.diasAtivos || {};
  var activeDays = VENDAS_WEEK_DAYS.filter(function (day) {
    return variantFlags[day] !== false;
  });
  if (activeDays.length === 0) {
    activeDays = VENDAS_WEEK_DAYS.slice();
  }
  var variantPremissas = {
    cargaHorariaMaxSetor: premissas && premissas.cargaHorariaMaxSetor,
    horasPorDia: variant.horasPorDia || {}
  };
  return {
    activeDays: activeDays,
    dayHoursMap: getVendasDayHoursMap(variantPremissas, activeDays),
    horaInicioRua: variant.horaInicioRua || {},
    horaInicioOutros: variant.horaInicioOutros || {}
  };
}

function scheduleVendasSector(sectorRows, dayHoursMap, activeDays) {
  var dayLoads = {};
  activeDays.forEach(function (day) {
    dayLoads[day] = 0;
  });
  var dayGeoState = createVendasDayGeoState(activeDays);

  orderVendasRowsByClusterPriority(sectorRows).forEach(function (row) {
    var usedDays = [];
    var durations = row.VISIT_DURATIONS || [];
    for (var v = 0; v < row.FREQ_SEMANAL; v++) {
      var visitHours = isFilled(durations[v]) ? durations[v] : row.TEMPO_VISITA_CALC;
      var day = pickVendasDay(dayLoads, dayHoursMap, visitHours, usedDays, dayGeoState, row, activeDays);
      dayLoads[day] += visitHours;
      updateVendasDayGeoState(dayGeoState, day, row);
      usedDays.push(day);
      if (usedDays.length >= activeDays.length) {
        usedDays = [];
      }
      row.VISITAS_VENDAS.push({ day: day, duracao: visitHours });
    }
  });
}

/**
 * Picks a day for one visit: narrows to days that fit within the 20%
 * flex margin over the daily target (falling back to every day if none
 * fit), then ranks by 1) lowest fill ratio (loads/target) — the real
 * balancing lever, so no day quietly piles up hours while another sits
 * mostly empty; 2) for Cluster D stores ONLY, the business's fixed
 * day-fill order (Quarta, Terça, Segunda, Quinta, Sexta, Sábado) as a
 * tie-breaker within VENDAS_FILL_RATIO_TOLERANCE of each other — this
 * is what deliberately concentrates Cluster D visits on Quarta first;
 * every other cluster skips straight to 3) geographic proximity to
 * that day's stores-so-far as the tie-breaker instead, so non-D visits
 * never get pulled toward Quarta just because it's named first — that
 * was compounding on top of Cluster D's own Quarta-heavy load and
 * producing days 3-4x apart in actual hours (e.g. 10h+ on Quarta vs.
 * ~3h on Sábado) instead of a genuinely balanced week.
 */
function pickVendasDay(loads, dayHoursMap, visitHours, excludeDays, geoState, row, activeDays) {
  var candidates = activeDays.filter(function (day) {
    return excludeDays.indexOf(day) === -1;
  });
  if (candidates.length === 0) {
    candidates = activeDays.slice();
  }

  var withinLimit = candidates.filter(function (day) {
    return loads[day] + visitHours <= dayHoursMap[day] * VENDAS_ROUTING_FLEX_MULTIPLIER;
  });
  var pool = withinLimit.length > 0 ? withinLimit : candidates;
  var useDayPriority = row.__CLUSTER === "D";

  var scored = pool.map(function (day) {
    var geo = geoState[day];
    return {
      day: day,
      fillRatio: loads[day] / dayHoursMap[day],
      priorityIndex: VENDAS_DAY_PRIORITY.indexOf(day),
      distance:
        geo.count > 0 && !row.__SEM_COORD
          ? haversineDistanceKm(row.__LAT, row.__LON, geo.lat, geo.lon)
          : Infinity
    };
  });

  scored.sort(function (a, b) {
    if (Math.abs(a.fillRatio - b.fillRatio) > VENDAS_FILL_RATIO_TOLERANCE) {
      return a.fillRatio - b.fillRatio;
    }
    if (useDayPriority && a.priorityIndex !== b.priorityIndex) {
      return a.priorityIndex - b.priorityIndex;
    }
    return a.distance - b.distance;
  });

  return scored[0].day;
}

function createVendasDayGeoState(activeDays) {
  var state = {};
  activeDays.forEach(function (day) {
    state[day] = { count: 0, lat: 0, lon: 0 };
  });
  return state;
}

function updateVendasDayGeoState(state, day, row) {
  if (row.__SEM_COORD) {
    return;
  }
  var entry = state[day];
  entry.lat = (entry.lat * entry.count + row.__LAT) / (entry.count + 1);
  entry.lon = (entry.lon * entry.count + row.__LON) / (entry.count + 1);
  entry.count += 1;
}

/**
 * Stamps `.order`, `.entrada` and `.saida` onto every visit of a sector,
 * grouped by day: stores visited the same day are sequenced rua-before-
 * shopping then by nearest-neighbor proximity (orderVendasPairsByProximity),
 * starting at whichever clock time matches that day's own FIRST visit AND
 * this sector's escala variante (see getVendasDayStartTime), each visit's
 * saída feeding the next visit's entrada. Before timing is computed, every
 * day's durations are rescaled (see rescaleVendasDayToStandard) so the day
 * always runs exactly its own target from `dayHoursMap` end to end — the
 * whole point of a standard shift length is that nobody logs a half-empty
 * or overflowing day just because the cluster-estimated durations didn't
 * add up neatly.
 */
function assignVisitOrdersAndTimes(sectorRows, dayHoursMap, considerarAlmoco, horaInicioRua, horaInicioOutros) {
  var groups = {};
  sectorRows.forEach(function (row) {
    row.VISITAS_VENDAS.forEach(function (visit) {
      if (!groups[visit.day]) {
        groups[visit.day] = [];
      }
      groups[visit.day].push({ row: row, visit: visit });
    });
  });

  Object.keys(groups).forEach(function (day) {
    var ordered = orderVendasPairsByProximity(groups[day]);
    rescaleVendasDayToStandard(ordered, dayHoursMap[day]);

    // Um único PDV ocupando o dia inteiro não precisa de intervalo marcado
    // na agenda (o promotor almoça na própria loja, sem registrar 2
    // trechos) — o intervalo só entra quando há 2+ lojas no dia.
    var lunchMinutes = considerarAlmoco && ordered.length > 1 ? getVendasLunchMinutes(dayHoursMap[day]) : 0;
    if (lunchMinutes > 0) {
      ordered = splitVendasDayForLunch(ordered, day);
    }

    var currentTime = ordered.length > 0 ? getVendasDayStartTime(ordered[0].row, day, horaInicioRua, horaInicioOutros) : VENDAS_DAY_START_RUA;
    var elapsedMinutes = 0;
    var lunchInserted = lunchMinutes === 0;
    ordered.forEach(function (pair, index) {
      if (!lunchInserted && elapsedMinutes >= VENDAS_LUNCH_OFFSET_MINUTES) {
        currentTime = addHoursToTime(currentTime, lunchMinutes / 60);
        lunchInserted = true;
      }
      pair.visit.order = index + 1;
      pair.visit.entrada = currentTime;
      pair.visit.saida = addHoursToTime(currentTime, pair.visit.duracao);
      currentTime = pair.visit.saida;
      elapsedMinutes += Math.round(pair.visit.duracao * 60);
    });
  });
}

/* Quanto tempo depois do início da jornada o intervalo de almoço é
   encaixado — confirmado pelo usuário como "após 3h do início da jornada",
   não no meio-dia do relógio nem na metade das horas do dia. */
var VENDAS_LUNCH_OFFSET_MINUTES = 180;

/**
 * Intervalo intrajornada por CLT, a partir do total de horas do DIA (não da
 * duração de uma visita isolada): jornada de até 4h não exige intervalo;
 * de 4h a 6h, 15 minutos; acima de 6h, 1 hora. É esse total do dia (e não
 * a duração da visita que por acaso cruza a marca de 3h) que decide quanto
 * tempo some do relógio sem contar como hora trabalhada.
 */
function getVendasLunchMinutes(dayTotalHours) {
  if (dayTotalHours > 6) {
    return 60;
  }
  if (dayTotalHours > 4) {
    return 15;
  }
  return 0;
}

/**
 * Encontra o ponto em que o dia completa VENDAS_LUNCH_OFFSET_MINUTES
 * (3h) desde o início e, se esse ponto cair NO MEIO de uma visita, divide
 * essa visita em 2 (pré e pós-almoço) — mesma loja, mesma soma de horas,
 * só carimbadas como 2 trechos — em vez de arredondar o intervalo pro
 * início ou fim da visita. Quando o ponto já cai exatamente na fronteira
 * entre 2 visitas, nada é dividido; a pausa só desloca o relógio ali (ver
 * assignVisitOrdersAndTimes). `row.VISITAS_VENDAS` é atualizado no lugar —
 * a visita original dá lugar às 2 novas — pra Roteiros/exportação also
 * mostrarem os 2 trechos, não só a vista "ordered" local desta função.
 */
function splitVendasDayForLunch(ordered, day) {
  var result = [];
  var elapsedMinutes = 0;
  var done = false;

  ordered.forEach(function (pair) {
    if (done) {
      result.push(pair);
      return;
    }

    var durationMinutes = Math.round(pair.visit.duracao * 60);
    var remainingToLunch = VENDAS_LUNCH_OFFSET_MINUTES - elapsedMinutes;

    if (remainingToLunch >= durationMinutes) {
      result.push(pair);
      elapsedMinutes += durationMinutes;
      if (remainingToLunch === durationMinutes) {
        done = true;
      }
      return;
    }

    done = true;
    var preMinutes = Math.max(0, remainingToLunch);
    var preDuration = round1(preMinutes / 60);
    var postDuration = round1(pair.visit.duracao - preDuration);

    if (preDuration <= 0) {
      // A marca de 3h já foi atingida antes mesmo desta visita começar
      // (a anterior já era mais longa que o resto do caminho até lá) —
      // nada pra dividir, a pausa entra inteira antes dela.
      result.push(pair);
      return;
    }
    if (postDuration <= 0) {
      // A visita termina bem na marca de 3h — sem resto pra dividir.
      result.push(pair);
      return;
    }

    var preVisit = { day: day, duracao: preDuration };
    var postVisit = { day: day, duracao: postDuration };

    var idx = pair.row.VISITAS_VENDAS.indexOf(pair.visit);
    if (idx !== -1) {
      pair.row.VISITAS_VENDAS.splice(idx, 1, preVisit, postVisit);
    }

    result.push({ row: pair.row, visit: preVisit });
    result.push({ row: pair.row, visit: postVisit });
  });

  return result;
}

/**
 * Rescales one day's visit durations (for ONE sector/promoter) so they
 * sum to exactly `standardDayHours`. The adjustment needed (the gap
 * between what the day's visits naturally add up to and the standard)
 * is NOT split proportionally across every visit the same way anymore —
 * it's distributed by CLUSTER PRIORITY: a visit's "absorb share" is
 * `1 - VENDAS_CLUSTER_WEIGHT[cluster]`, so Cluster A+ (weight 1) absorbs
 * ~0 of the adjustment — it keeps its own estimated duration — while
 * Cluster D (weight 0) absorbs a full share, with A/B/C in between. A+ is
 * the cluster that "needs its attendance time" the most, so it's the
 * last one asked to give any of it up; D is the first. Durations are
 * still floored at 0 (never negative), and any leftover from that floor
 * (or from rounding, since round1 works in 0.1h steps) is folded into
 * whichever visit that day belongs to the LOWEST-priority cluster present
 * — never into an A+ visit — so the day's total is always exact without
 * eating into the cluster the whole scheme is meant to protect. A day
 * where every visit is the SAME cluster (nobody to protect from, e.g. an
 * all-A+ day) falls back to the old even proportional scale.
 */
function rescaleVendasDayToStandard(ordered, standardDayHours) {
  if (ordered.length === 0) {
    return;
  }

  var naturalTotal = ordered.reduce(function (sum, pair) { return sum + pair.visit.duracao; }, 0);

  if (naturalTotal <= 0) {
    var evenShare = round1(standardDayHours / ordered.length);
    ordered.forEach(function (pair) { pair.visit.duracao = evenShare; });
  } else {
    var delta = standardDayHours - naturalTotal;
    var absorbWeights = ordered.map(function (pair) { return vendasClusterAbsorbShare(pair.row.__CLUSTER); });
    var totalAbsorb = absorbWeights.reduce(function (sum, w) { return sum + w; }, 0);

    if (totalAbsorb > 0) {
      ordered.forEach(function (pair, index) {
        var share = delta * (absorbWeights[index] / totalAbsorb);
        pair.visit.duracao = round1(Math.max(0, pair.visit.duracao + share));
      });
    } else {
      var scale = standardDayHours / naturalTotal;
      ordered.forEach(function (pair) {
        pair.visit.duracao = round1(pair.visit.duracao * scale);
      });
    }
  }

  var rescaledTotal = ordered.reduce(function (sum, pair) { return sum + pair.visit.duracao; }, 0);
  var roundingDiff = round1(standardDayHours - rescaledTotal);
  if (roundingDiff !== 0) {
    var absorberPair = pickVendasLowestPriorityPair(ordered);
    absorberPair.visit.duracao = round1(absorberPair.visit.duracao + roundingDiff);
  }
}

/** 1 - VENDAS_CLUSTER_WEIGHT[cluster] — how much of a day's rescale
    adjustment this cluster is willing to absorb (0 = fully protected,
    1 = absorbs its full natural share). Unrecognized clusters default to
    fully absorbing (0 protection), same as Cluster D. */
function vendasClusterAbsorbShare(cluster) {
  var clusterWeight = isFilled(VENDAS_CLUSTER_WEIGHT[cluster]) ? VENDAS_CLUSTER_WEIGHT[cluster] : 0;
  return 1 - clusterWeight;
}

/** Whichever visit in `ordered` belongs to the lowest-priority cluster
    (D over C over B over A over A+) — where a leftover rounding/clamping
    correction lands, so the 0.1h safety net never nibbles at a protected
    A+ visit. Ties keep the LAST matching one, in `ordered`'s own order. */
function pickVendasLowestPriorityPair(ordered) {
  var worstIndex = ordered.length - 1;
  var worstAbsorb = -Infinity;
  ordered.forEach(function (pair, index) {
    var absorb = vendasClusterAbsorbShare(pair.row.__CLUSTER);
    if (absorb >= worstAbsorb) {
      worstAbsorb = absorb;
      worstIndex = index;
    }
  });
  return ordered[worstIndex];
}

function orderVendasRowsByProximity(rows) {
  var geoRows = rows.filter(function (row) { return !row.__SEM_COORD; });
  var flatRows = rows.filter(function (row) { return row.__SEM_COORD; });

  var ordered = nearestNeighborOrder(geoRows, function (a, b) {
    return haversineDistanceKm(a.__LAT, a.__LON, b.__LAT, b.__LON);
  });

  return ordered.concat(flatRows);
}

/**
 * Cluster A+ is processed (and so placed onto a day) before A, before B,
 * before C, before D — VENDAS_CLUSTER_KEYS is already exactly that
 * priority order. Processing order matters because scheduleVendasSector
 * assigns each visit to whichever day is LEAST loaded so far: going
 * cluster-by-cluster means a higher-priority store always gets first pick
 * of the best-fitting day, instead of competing on equal footing with a
 * lower-priority one that simply happened to sit closer to a half-empty
 * day. Geographic proximity (orderVendasRowsByProximity) still decides
 * the order WITHIN each cluster tier, so same-tier stores keep clustering
 * together on the same days as before.
 */
function orderVendasRowsByClusterPriority(rows) {
  var ordered = [];

  VENDAS_CLUSTER_KEYS.forEach(function (cluster) {
    var clusterRows = rows.filter(function (row) { return row.__CLUSTER === cluster; });
    ordered = ordered.concat(orderVendasRowsByProximity(clusterRows));
  });

  // Defensive fallback: __CLUSTER is always normalized to one of
  // VENDAS_CLUSTER_KEYS by normalizeCluster (defaulting to "D"), so this
  // never actually fires — kept only so a store never silently vanishes
  // from the schedule if that ever stops being true.
  var unmatched = rows.filter(function (row) { return VENDAS_CLUSTER_KEYS.indexOf(row.__CLUSTER) === -1; });
  if (unmatched.length > 0) {
    ordered = ordered.concat(orderVendasRowsByProximity(unmatched));
  }

  return ordered;
}

/** A store is "loja de rua" only when "Centro Comercial" is the literal
    value "LOJA DE RUA" (case/accent-insensitive) — any other value,
    including a real shopping-mall name OR a blank cell, puts it in
    "Turno 2" (todo o restante): isVendasShoppingStore reads as "is NOT a
    loja de rua" for every caller (day-start time, within-day sequencing). */
function isVendasRuaStore(row) {
  return normalizeHeader(row["Centro Comercial"] || "") === "LOJA DE RUA";
}

function isVendasShoppingStore(row) {
  return !isVendasRuaStore(row);
}

function orderVendasPairsByProximityGroup(pairs) {
  var geoPairs = pairs.filter(function (pair) { return !pair.row.__SEM_COORD; });
  var flatPairs = pairs.filter(function (pair) { return pair.row.__SEM_COORD; });

  var ordered = nearestNeighborOrder(geoPairs, function (a, b) {
    return haversineDistanceKm(a.row.__LAT, a.row.__LON, b.row.__LAT, b.row.__LON);
  });

  return ordered.concat(flatPairs);
}

/**
 * Street stores ("Turno 1") are always sequenced before shopping stores
 * ("Turno 2") within the same day — malls open later than street shops, so
 * visiting one first thing in the morning risks arriving before it opens.
 * Each group keeps its own existing nearest-neighbor geographic ordering
 * (orderVendasPairsByProximityGroup); only the two groups' relative order
 * is forced, not the geography within each.
 */
function orderVendasPairsByProximity(pairs) {
  var ruaPairs = pairs.filter(function (pair) { return !isVendasShoppingStore(pair.row); });
  var shoppingPairs = pairs.filter(function (pair) { return isVendasShoppingStore(pair.row); });

  return orderVendasPairsByProximityGroup(ruaPairs).concat(orderVendasPairsByProximityGroup(shoppingPairs));
}

function nearestNeighborOrder(items, distanceFn) {
  var remaining = items.slice();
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
      var distance = distanceFn(current, remaining[i]);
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

/** Adds a decimal-hours duration to an "HH:MM" time, wrapping at 24h. */
function addHoursToTime(hhmm, hours) {
  var parts = hhmm.split(":");
  var totalMinutes = parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10) + Math.round(hours * 60);
  totalMinutes = ((totalMinutes % 1440) + 1440) % 1440;
  var h = Math.floor(totalMinutes / 60);
  var m = totalMinutes % 60;
  return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m;
}

/* ---------- Export (one row per visit) ---------- */

var VENDAS_EXPORT_HEADERS = [
  "Ciclo de Atendimento", "Dia da semana", "Rota", "Colaborador", "Perfil", "Codigo Mototalk", "Ponto de Venda",
  "Macro Regional", "Regiao", "Estado", "Cidade", "Centro Comercial", "Cluster",
  "Mesa instalada?", "Estoque Premium", "Estoque Volume", "Estoque total",
  "Quantidade de visitas na semana", "Tempo de visita",
  "Horário de entrada", "Horário de saída", "Ordem da visita"
];

/**
 * The export always spells out a full 2-week cycle, one "Semana 1"/"Semana
 * 2" tag per row (first column) — never a bare "Semanal" label. A Semanal
 * store (every cluster except the quinzenal Cluster D ones) is visited
 * every single week, so its visits are emitted TWICE, once tagged each
 * week, identical in every other column. A Quinzenal store only happens
 * on its own assigned week (row.__SEMANA_CICLO), so it's emitted ONCE,
 * tagged with that week alone.
 */
function getVendasExportWeeks(row) {
  return row.__CICLO_VENDAS === "Quinzenal" ? [row.__SEMANA_CICLO] : [1, 2];
}

function buildVendasExportAoA(study) {
  var sectorByNumber = {};
  (study.setores || []).forEach(function (sector) {
    sectorByNumber[sector.number] = sector;
  });

  var dataRows = [];

  study.pdvRows.forEach(function (row) {
    if (row.__EXCLUIDA_ESTOQUE || !isFilled(row.SETOR_VENDAS) || !row.VISITAS_VENDAS) {
      return;
    }
    var sector = sectorByNumber[row.SETOR_VENDAS];

    getVendasExportWeeks(row).forEach(function (weekNumber) {
      row.VISITAS_VENDAS.forEach(function (visit) {
        dataRows.push({
          sortWeek: weekNumber,
          sortDay: VENDAS_WEEK_DAYS.indexOf(visit.day),
          sortSector: row.SETOR_VENDAS,
          sortOrder: visit.order,
          values: [
            "Semana " + weekNumber,
            visit.day,
            sector ? sector.rota : "",
            sector ? sector.colaborador : "",
            row.__PERFIL || "",
            row["Codigo Mototalk"],
            row["Ponto de Venda"],
            row.__MACRO,
            row["Regiao"],
            row["Estado"],
            row["Cidade"],
            row["Centro Comercial"],
            row.__CLUSTER,
            row["Possui mesa?"],
            row["QTDE Estoque Premium"],
            row["QTDE Estoque Volume"],
            row["Estoque total"],
            row.FREQ_SEMANAL,
            visit.duracao,
            visit.entrada,
            visit.saida,
            visit.order
          ]
        });
      });
    });
  });

  dataRows.sort(function (a, b) {
    if (a.sortWeek !== b.sortWeek) return a.sortWeek - b.sortWeek;
    if (a.sortDay !== b.sortDay) return a.sortDay - b.sortDay;
    if (a.sortSector !== b.sortSector) return a.sortSector - b.sortSector;
    return a.sortOrder - b.sortOrder;
  });

  return [VENDAS_EXPORT_HEADERS].concat(dataRows.map(function (item) { return item.values; }));
}
