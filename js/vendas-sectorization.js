/* =========================================================
   EVER Routing System - Roteirização Vendas
   Sectorization engine: computes each store's weekly visit
   frequency/duration from its Cluster's relevance, groups
   the base by Macro Regional, and builds EXACTLY the declared
   HC number of geographically-balanced sectors per macro — a
   cap that holds for workload (cargaHorariaMaxSetor): a sector
   that ends up over it is flagged "overloaded" (red, in the
   Resumo) instead of being auto-split — splitting it further is
   a deliberate, manual call the user makes with the map's
   "Dividir" tool, since most sectors will naturally run a bit
   over/under the max and auto-splitting every one of them
   fragments the map into many adjacent single-store sectors. The
   one flag exception: a sector with a single store is never
   "overloaded" no matter its hours (there's nothing left to split
   off), but that same single-store sector is fine as-is ONLY when
   its hours actually need a dedicated full sector — a lone store
   under the max gets folded into its nearest same-city neighbor
   instead, so a declared HC slot is never spent on a near-empty
   1-store/1-hour route. Travel distance (raioMaximoAtendimento)
   is the one constraint allowed to break the HC cap: when the
   exact-HC split still leaves a sector spanning more than one
   Cidade beyond that radius, it's broken apart one sector per
   city instead of staying flagged — see splitRaioExcedidoGroupsByCity.
   ========================================================= */

/* CONTRAST CONSTRAINT: the basemap is CARTO Positron, nearly white, and
   pins are drawn with the stroke the same color as the fill — so any
   color whose tone leans toward light gray (pale, low-contrast pastels
   and tints) has no outline to hold it together and just reads as a
   faint smudge against the tiles. "#87CEEB" (sky blue), "#E6E6FA"
   (lavender), "#FFCBA4" (peach) and "#FFB6C1" (light pink) were removed
   for exactly this reason, each replaced by a deeper, equally-saturated
   tone from the same color family — same fix as SECTOR_COLORS in
   sectorization.js (the operational tool's own, separate palette). */
var VENDAS_SECTOR_COLORS = [
  "#FF2400", "#4169E1", "#FFA500", "#50C878", "#FFD700", "#8F00FF", "#7B3F00", "#FF1493",
  "#960018", "#0288D1", "#CC5500", "#32CD32", "#E1AD01", "#6A1B9A", "#4B3621", "#AD1457",
  "#FF4040", "#000080", "#E65100", "#556B2F", "#673147", "#8B4513", "#960674",
  "#800020", "#40E0D0", "#FF7518", "#808000", "#4B0082"
];

/* Fixed relevance weight per cluster (A+ = most relevant -> closer to
   the max of its configured frequência/tempo range; D = least relevant
   -> closer to the min), linearly spread across the 5 clusters. */
var VENDAS_CLUSTER_WEIGHT = { "A+": 1, "A": 0.75, "B": 0.5, "C": 0.25, "D": 0 };

/** Above this weekly workload, a Cluster D store keeps its normal weekly
    visit — at or below it, it's considered too small to justify a
    dedicated weekly stop and gets folded into a single biweekly visit
    instead (see the Cluster D block inside runVendasSectorization's
    per-row loop). */
var VENDAS_TINY_CLUSTER_D_HOURS = 1;

function round1(value) {
  return Math.round(value * 10) / 10;
}

/** A standard full workday — the target length for a visit before the
    remainder of the week's hours spills onto a shorter day. */
var VENDAS_FULL_DAY_HOURS = 8;

/**
 * Splits a store's total weekly hours across its `freq` visits so the
 * time is "equilibrado na semana": as many visits as possible get a
 * full VENDAS_FULL_DAY_HOURS day, and whatever's left over lands on
 * the last visit — e.g. 6 visits / 46h -> [8, 8, 8, 8, 8, 6], not a
 * flat ~7.7h every single day. Only peels off a full day while there's
 * still enough left to be worth it (`remaining > VENDAS_FULL_DAY_HOURS`
 * AND more visits still follow) — a small store (e.g. 3 visits / 3h)
 * never gets front-loaded into one visit and two empty ones, it just
 * gets its even natural share (1h each). The LAST visit always takes
 * 100% of whatever remains, uncapped, so the total is always exactly
 * conserved even in genuine overload (more weekly hours than
 * freq × VENDAS_FULL_DAY_HOURS can hold).
 *
 * Clusters A+/A skip all of this and always get a flat EVEN split
 * instead (computeVendasEvenVisitDurations) — this front-loading logic
 * was producing exactly the lopsided result those 2 clusters shouldn't
 * have: e.g. 3 visits / 9h isn't "enough left to be worth it" for a full
 * 8h day in any REAL sense (9h barely clears the VENDAS_FULL_DAY_HOURS
 * threshold), yet the rule above would still peel off one full 8h visit
 * and leave only 0.5h for each of the other two. A+/A are the clusters
 * that most need a dependable, evenly-sized visit every time (see
 * rescaleVendasDayToStandard, which already protects them from the
 * day-level rescale) — B/C/D and the isolated-lone-store boost (which
 * deliberately wants full days, see boostIsolatedLoneStores) keep this
 * function's original front-loaded behavior unchanged.
 */
function computeVendasVisitDurations(freq, totalHours, cluster) {
  if (cluster === "A+" || cluster === "A") {
    return computeVendasEvenVisitDurations(freq, totalHours);
  }

  var durations = [];
  var remaining = totalHours;

  for (var i = 0; i < freq; i++) {
    var remainingVisitsAfter = freq - i - 1;
    var assigned;

    if (remainingVisitsAfter === 0) {
      assigned = remaining;
    } else if (remaining > VENDAS_FULL_DAY_HOURS) {
      assigned = VENDAS_FULL_DAY_HOURS;
    } else {
      assigned = remaining / (remainingVisitsAfter + 1);
    }

    durations.push(round1(Math.max(0, assigned)));
    remaining = round1(remaining - assigned);
  }

  return durations;
}

/** Flat even split — every visit gets totalHours/freq, any 0.1h-step
    rounding remainder folded into the last visit so the total stays
    exactly conserved (same convention as rescaleVendasDayToStandard). */
function computeVendasEvenVisitDurations(freq, totalHours) {
  var evenShare = round1(totalHours / freq);
  var durations = [];
  for (var i = 0; i < freq; i++) {
    durations.push(evenShare);
  }

  var total = durations.reduce(function (sum, d) { return sum + d; }, 0);
  var diff = round1(totalHours - total);
  if (diff !== 0) {
    durations[durations.length - 1] = round1(durations[durations.length - 1] + diff);
  }

  return durations;
}

/**
 * Runs the full Roteirização Vendas sectorization. Mutates every row in
 * `pdvRows` with the computed fields (__CLUSTER, __MACRO, __LAT, __LON,
 * __SEM_COORD, __EXCLUIDA_ESTOQUE, FREQ_SEMANAL, TEMPO_VISITA_CALC,
 * CARGA_SEMANAL, SETOR_VENDAS) and returns { sectors, excludedStockCount,
 * unmappedMacroCount }.
 */
function runVendasSectorization(pdvRows, colaboradorRows, rotaRows, premissas) {
  var excludedStockCount = 0;
  var unmappedMacroCount = 0;

  pdvRows.forEach(function (row) {
    var coords = parseCoordenadas(row["Coordenadas"]);
    row.__LAT = coords ? coords.lat : null;
    row.__LON = coords ? coords.lon : null;
    row.__SEM_COORD = !coords;

    row.__CLUSTER = normalizeCluster(row["Cluster"]) || "D";
    row.__MACRO = normalizeMacroRegiao(row["Macro Regiao"]);
    // Perfil é da LOJA (Agentes = VT, Hunter = KM), não do colaborador —
    // a vaga que atende aquela loja pode estar em aberto no momento do
    // estudo, então não dá pra depender de quem está alocado.
    row.__PERFIL = normalizeVendasPerfil(row["Perfil"]);
    if (row.__MACRO === VENDAS_UNMAPPED_MACRO) {
      unmappedMacroCount++;
    }

    var estoqueTotal = isFilled(row["Estoque total"]) ? row["Estoque total"] : 0;
    // Loja com mesa instalada é atendida mesmo sem estoque — a mesa é o que
    // justifica a visita, não o estoque.
    row.__EXCLUIDA_ESTOQUE = Boolean(premissas.ignorarEstoqueZero) && estoqueTotal === 0 && !isSimNao(row["Possui mesa?"]);
    if (row.__EXCLUIDA_ESTOQUE) {
      excludedStockCount++;
    }

    // "Frequência" e "Tempo Total Semana" são overrides INDEPENDENTES —
    // cada uma vale sozinha quando preenchida, sem exigir a outra. Uma
    // planilha que só informa a frequência (sem recalcular as horas) não
    // pode cair de volta no cálculo cheio do Cluster só porque a segunda
    // coluna ficou em branco: isso derrubava silenciosamente o total de
    // visitas roteirizadas abaixo do que a planilha realmente pedia.
    var clusterCfg = premissas.clusters[row.__CLUSTER] || { freqMin: 1, freqMax: 1, tempoMin: 0.5, tempoMax: 0.5 };
    var w = VENDAS_CLUSTER_WEIGHT[row.__CLUSTER];
    var clusterFreq = Math.max(1, Math.round(clusterCfg.freqMin + (clusterCfg.freqMax - clusterCfg.freqMin) * w));
    var clusterTempo = round1(clusterCfg.tempoMin + (clusterCfg.tempoMax - clusterCfg.tempoMin) * w);

    var freq = isFilled(row["Frequência"]) ? Math.max(1, Math.round(row["Frequência"])) : clusterFreq;
    var totalHours = isFilled(row["Tempo Total Semana"]) ? row["Tempo Total Semana"] : round1(freq * clusterTempo);

    row.FREQ_SEMANAL = freq;
    row.CARGA_SEMANAL = round1(totalHours);
    row.VISIT_DURATIONS = computeVendasVisitDurations(freq, row.CARGA_SEMANAL, row.__CLUSTER);
    row.TEMPO_VISITA_CALC = round1(row.CARGA_SEMANAL / freq);
    row.SETOR_VENDAS = null;

    // CARGA_SEMANAL_PESO é o peso usado SÓ para agrupamento/sobrecarga de
    // setor (sumGroupWeight) — começa igual a CARGA_SEMANAL, mas uma loja
    // Cluster D pode ter o seu reduzido pela metade (ver
    // applyQuinzenalComplemento) sem mexer no plano de visita real
    // (CARGA_SEMANAL/VISIT_DURATIONS/TEMPO_VISITA_CALC), que continua
    // representando a visita completa de uma semana em que ela acontece.
    row.CARGA_SEMANAL_PESO = row.CARGA_SEMANAL;
    row.__CICLO_VENDAS = "Semanal";
    row.__SEMANA_CICLO = null;
  });

  var consideredRows = pdvRows.filter(function (row) {
    return !row.__EXCLUIDA_ESTOQUE;
  });

  var sectors = [];
  var sectorNumber = 1;
  var colorIndex = 0;

  /* Lojas que já vêm com a coluna "Setor" preenchida na planilha têm seu
     setor replicado exatamente como está — sem setorização geográfica,
     sem HC, sem raio — só a roteirização (frequência/tempo por cluster +
     dias) é calculada para elas. As demais seguem a setorização automática
     normal, por macro regional. */
  var manualRows = consideredRows.filter(function (row) {
    return isFilled(row["Setor"]);
  });
  var autoRows = consideredRows.filter(function (row) {
    return !isFilled(row["Setor"]);
  });

  var manualBuild = buildVendasManualSectors(manualRows, sectorNumber, colorIndex, premissas);
  sectors = sectors.concat(manualBuild.sectors);
  sectorNumber = manualBuild.nextSectorNumber;
  colorIndex = manualBuild.nextColorIndex;

  var macroKeys = VENDAS_MACRO_KEYS.concat([VENDAS_UNMAPPED_MACRO]);

  macroKeys.forEach(function (macro) {
    var macroRows = autoRows.filter(function (row) {
      return row.__MACRO === macro;
    });
    if (macroRows.length === 0) {
      return;
    }

    var hc = (premissas.hcPorMacro && premissas.hcPorMacro[macro]) || 0;
    var sectorCount = hc;
    var flagSemHc = false;
    var flagHcAcima = false;
    var flagHcInsuficiente = false;

    if (sectorCount === 0) {
      sectorCount = 1;
      flagSemHc = true;
    }
    if (sectorCount > macroRows.length) {
      sectorCount = macroRows.length;
      flagHcAcima = true;
    }

    var groups = buildMacroGroups(macroRows, sectorCount, premissas);
    if (groups.length < sectorCount) {
      // Folding a near-empty lone-store sector into a neighbor (see
      // mergeTinyLoneGroups) means this macro needed fewer real sectors
      // than the HC declared for it.
      flagHcAcima = true;
    } else if (groups.length > sectorCount) {
      // Breaking an over-radius, multi-city sector apart by city (see
      // splitRaioExcedidoGroupsByCity) means this macro actually needed
      // MORE promoters than the HC declared for it, to keep every
      // route within raioMaximoAtendimento.
      flagHcInsuficiente = true;
    }

    groups.forEach(function (groupRows) {
      if (groupRows.length === 0) {
        return;
      }

      var hoursTotal = round1(sumGroupWeight(groupRows));
      var radiusKm = computeGroupRadiusKm(groupRows);
      groupRows.forEach(function (row) {
        row.SETOR_VENDAS = sectorNumber;
      });

      sectors.push({
        number: sectorNumber,
        label: "Setor " + sectorNumber,
        rota: "Setor " + sectorNumber,
        colaborador: "",
        macro: macro,
        uf: mostCommonUfFromVendasRows(groupRows),
        color: VENDAS_SECTOR_COLORS[colorIndex % VENDAS_SECTOR_COLORS.length],
        hoursTotal: hoursTotal,
        storeCount: groupRows.length,
        radiusKm: radiusKm,
        overloaded: computeVendasOverloaded(groupRows, hoursTotal, premissas.cargaHorariaMaxSetor),
        raioExcedido: computeVendasRaioExcedido(radiusKm, premissas.raioMaximoAtendimento),
        semHcDeclarado: flagSemHc,
        hcAcimaNecessario: flagHcAcima,
        hcInsuficiente: flagHcInsuficiente,
        cargaAumentada: groupRows.some(function (row) { return row.__FREQ_AUMENTADA || row.__TEMPO_AUMENTADO; }),
        escalaEspecialML: sectorHasMagazineLuiza(groupRows),
        perfil: mostCommonVendasPerfilFromRows(groupRows),
        temQuinzenal: false
      });

      colorIndex++;
      sectorNumber++;
    });
  });

  applyTinyClusterDQuinzenal(pdvRows);
  applyQuinzenalComplemento(sectors, pdvRows, premissas);
  assignColaboradoresERotas(sectors, pdvRows, colaboradorRows, rotaRows);

  return {
    sectors: sectors,
    excludedStockCount: excludedStockCount,
    unmappedMacroCount: unmappedMacroCount
  };
}

/**
 * Splits one macro's rows into exactly `sectorCount` groups: rows with
 * valid coordinates are grown into geographically-compact groups whose
 * COUNT follows each geographic pocket's share of the total weight (see
 * growBalancedSectors); rows without coordinates can't be placed
 * geographically, so they're handed out afterwards, one at a time, to
 * whichever group currently carries the least weekly load — every row
 * still ends up in a sector. Then any single-store group that doesn't
 * carry a full sector's worth of hours on its own gets folded into its
 * nearest neighbor (see mergeTinyLoneGroups). Any sector that's still
 * over raioMaximoAtendimento AND spans more than one Cidade is then
 * broken apart one sector per city (see splitRaioExcedidoGroupsByCity)
 * — the one case allowed to exceed the declared HC, since keeping
 * every route within the configured travel radius takes priority once
 * the exact-HC split alone can't achieve it. Finally, whatever
 * single-store group remains (genuinely isolated, no safe neighbor to
 * merge into) gets its visit frequency/duration boosted instead of
 * being left with a near-idle route (see boostIsolatedLoneStores).
 */
function buildMacroGroups(macroRows, sectorCount, premissas) {
  var geoRows = macroRows.filter(function (row) {
    return !row.__SEM_COORD;
  });
  var flatRows = macroRows.filter(function (row) {
    return row.__SEM_COORD;
  });

  var groups = [];
  if (geoRows.length > 0) {
    var geoGroupCount = Math.min(sectorCount, geoRows.length);
    groups = growBalancedSectors(geoRows, geoGroupCount, function (row) {
      return row.CARGA_SEMANAL;
    }, premissas.raioMaximoAtendimento);
  }
  while (groups.length < sectorCount) {
    groups.push([]);
  }

  distributeFlatRowsRoundRobin(groups, flatRows);

  var mergedGroups = mergeTinyLoneGroups(groups, premissas.cargaHorariaMaxSetor, premissas.raioMaximoAtendimento);
  var citySplitGroups = splitRaioExcedidoGroupsByCity(mergedGroups, premissas.raioMaximoAtendimento);
  boostIsolatedLoneStores(citySplitGroups, premissas);
  return citySplitGroups;
}

/**
 * A sector that still ends up over raioMaximoAtendimento despite the
 * exact-HC split (e.g. the declared HC for this macro is genuinely too
 * low to give every city its own route within range) is broken apart
 * by Cidade — one new sector per distinct city inside it — instead of
 * staying a single route that travels farther than allowed. This is
 * the one place sector count is allowed to exceed the declared HC:
 * respecting the travel radius takes priority once splitting is the
 * only way left to achieve it. A sector within range, or one that's a
 * single city all by itself (nothing left to break apart), is left
 * untouched.
 */
function splitRaioExcedidoGroupsByCity(groups, raioMaximoAtendimento) {
  if (!raioMaximoAtendimento) {
    return groups;
  }

  var result = [];

  groups.forEach(function (group) {
    if (group.length <= 1) {
      result.push(group);
      return;
    }

    var radiusKm = computeGroupRadiusKm(group);
    if (radiusKm <= raioMaximoAtendimento) {
      result.push(group);
      return;
    }

    var byCity = {};
    var cityOrder = [];
    group.forEach(function (row) {
      var city = normalizeHeader(row["Cidade"] || "");
      if (!byCity[city]) {
        byCity[city] = [];
        cityOrder.push(city);
      }
      byCity[city].push(row);
    });

    if (cityOrder.length <= 1) {
      result.push(group);
      return;
    }

    cityOrder.forEach(function (city) {
      result.push(byCity[city]);
    });
  });

  return result;
}

/** Every working day of the 6x1 escala — how often a genuinely isolated
    lone store gets visited once its frequency is boosted. */
var VENDAS_ISOLATED_VISIT_FREQ = 6;

/**
 * A single store left completely alone (no neighbor it could safely
 * merge into — see mergeTinyLoneGroups) shouldn't sit on a near-idle
 * cluster-driven schedule when its dedicated promoter has nothing else
 * to do: its visit frequency is raised to every working day, and its
 * visit duration is stretched to use up the sector's whole weekly
 * capacity — even past what its Cluster's own tempoMax would normally
 * allow. Both increases are recorded (__FREQ_AUMENTADA /
 * __TEMPO_AUMENTADO) so the Resumo can show plainly that this store's
 * schedule was boosted beyond what its cluster alone would prescribe.
 * A store that already reaches cargaHorariaMaxSetor on its own (the
 * same bar that exempts it from "overloaded") is left untouched.
 */
function boostIsolatedLoneStores(groups, premissas) {
  var maxHours = premissas.cargaHorariaMaxSetor || VENDAS_DEFAULT_CARGA_HORARIA_SEMANAL;

  groups.forEach(function (group) {
    if (group.length !== 1) {
      return;
    }

    var row = group[0];
    if (row.CARGA_SEMANAL >= maxHours) {
      return;
    }

    var clusterCfg = premissas.clusters[row.__CLUSTER] || { freqMin: 1, freqMax: 1, tempoMin: 0.5, tempoMax: 0.5 };
    var boostedFreq = VENDAS_ISOLATED_VISIT_FREQ;
    var boostedCarga = round1(maxHours);

    if (boostedCarga <= row.CARGA_SEMANAL) {
      return;
    }

    row.FREQ_SEMANAL = boostedFreq;
    row.CARGA_SEMANAL = boostedCarga;
    row.VISIT_DURATIONS = computeVendasVisitDurations(boostedFreq, boostedCarga);
    row.TEMPO_VISITA_CALC = round1(boostedCarga / boostedFreq);
    row.__FREQ_AUMENTADA = boostedFreq > clusterCfg.freqMax;
    row.__TEMPO_AUMENTADO = row.TEMPO_VISITA_CALC > clusterCfg.tempoMax;
  });
}

/** A lone-store sector below this many hours is treated as a wasted,
    near-idle HC slot rather than a legitimate dedicated route. */
var VENDAS_LONE_SECTOR_MIN_HOURS = 4;

/**
 * A single-store group is only a residual, wasted HC slot when its one
 * store barely has any hours (below VENDAS_LONE_SECTOR_MIN_HOURS) — a
 * lone store with a real, substantial workload (even well under
 * cargaHorariaMaxSetor) is a legitimate dedicated route on its own.
 * Every genuinely residual lone store is folded into whichever OTHER
 * group is geographically nearest, as long as (a) the merge itself
 * doesn't push that group over cargaHorariaMaxSetor (never trading one
 * violation for another), and (b) that group already covers the SAME
 * Cidade as the lone store — merging never crosses a city boundary,
 * because each city is its own market with its own promoter, even when
 * that city's only store has very few hours on its own (e.g. three
 * different one-store cities 90km apart along a highway must stay
 * three separate routes, not get folded into one just because each is
 * individually under VENDAS_LONE_SECTOR_MIN_HOURS). A store whose
 * Cidade is blank falls back to a plain nearest-neighbor merge, since
 * there's no city to protect. (c) the merge target's nearest member is
 * within raioMaximoAtendimento of the lone store — never trading a
 * near-idle route for a route that now travels farther than the
 * declared maximum. When no such safe, same-city, in-range neighbor
 * exists, the lone group is left as-is — boostIsolatedLoneStores then
 * gives it a fuller schedule instead of leaving it near-idle.
 */
function mergeTinyLoneGroups(groups, cargaHorariaMaxSetor, raioMaximoAtendimento) {
  var maxHours = cargaHorariaMaxSetor || Infinity;
  var maxRadius = raioMaximoAtendimento || Infinity;
  var result = groups.slice();

  var mergedSomething = true;
  while (mergedSomething) {
    mergedSomething = false;

    for (var i = 0; i < result.length; i++) {
      var loneGroup = result[i];
      if (loneGroup.length !== 1) {
        continue;
      }
      var loneHours = sumGroupWeight(loneGroup);
      if (loneHours >= VENDAS_LONE_SECTOR_MIN_HOURS) {
        continue;
      }
      var loneCity = normalizeHeader(loneGroup[0]["Cidade"] || "");

      var bestIndex = -1;
      var bestDistance = Infinity;
      for (var j = 0; j < result.length; j++) {
        if (j === i || result[j].length === 0) {
          continue;
        }
        if (sumGroupWeight(result[j]) + loneHours > maxHours) {
          continue;
        }
        if (loneCity && !groupHasCity(result[j], loneCity)) {
          continue;
        }
        var distance = nearestGroupDistanceSafe(result[j], loneGroup[0]);
        if (distance > maxRadius) {
          continue;
        }
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = j;
        }
      }

      if (bestIndex !== -1) {
        result[bestIndex] = result[bestIndex].concat(loneGroup);
        result.splice(i, 1);
        mergedSomething = true;
        break;
      }
    }
  }

  return result;
}

function groupHasCity(group, normalizedCity) {
  return group.some(function (row) {
    return normalizeHeader(row["Cidade"] || "") === normalizedCity;
  });
}

/** Like nearestMemberDistanceKm, but tolerant of rows without coordinates
    (treated as distance 0 — no geographic preference to apply). */
function nearestGroupDistanceSafe(memberRows, candidateRow) {
  if (candidateRow.__SEM_COORD) {
    return 0;
  }
  var geoMembers = memberRows.filter(function (row) { return !row.__SEM_COORD; });
  if (geoMembers.length === 0) {
    return 0;
  }
  return nearestMemberDistanceKm(geoMembers, candidateRow);
}

/** Hands out rows without coordinates one at a time to whichever group
    currently carries the least weekly load, so every row still lands
    somewhere even though it can't be placed geographically. */
function distributeFlatRowsRoundRobin(groups, flatRows) {
  flatRows.forEach(function (row) {
    var target = groups[0];
    var targetWeight = sumGroupWeight(target);
    for (var i = 1; i < groups.length; i++) {
      var weight = sumGroupWeight(groups[i]);
      if (weight < targetWeight) {
        target = groups[i];
        targetWeight = weight;
      }
    }
    target.push(row);
  });
}

/** Whether any row in the group belongs to the Magazine Luiza bandeira. */
function sectorHasMagazineLuiza(groupRows) {
  return groupRows.some(function (row) {
    return normalizeHeader(row["Bandeira"] || "") === VENDAS_MAGAZINE_LUIZA_BANDEIRA;
  });
}

/**
 * Builds one "setor replicado" per distinct "Setor" column value among
 * `manualRows` — grouped and labeled exactly as the spreadsheet says, no
 * geography/HC/radius recalculated. Shared by the main
 * runVendasSectorization pass (via the manual/auto split above) and by
 * "Replicar Setor" (re-applying just the manual grouping later, without
 * touching any auto sector — see runVendasReplicarSetorClick in
 * js/roteirizacao-vendas.js), which is why sector numbering/coloring
 * starts wherever the caller says instead of always at 1 — a partial
 * rebuild must not collide with sector numbers already in use.
 */
function buildVendasManualSectors(manualRows, startingSectorNumber, startingColorIndex, premissas) {
  var manualGroups = {};
  var manualOrder = [];
  manualRows.forEach(function (row) {
    var key = String(row["Setor"]);
    if (!manualGroups[key]) {
      manualGroups[key] = [];
      manualOrder.push(key);
    }
    manualGroups[key].push(row);
  });

  var sectors = [];
  var sectorNumber = startingSectorNumber;
  var colorIndex = startingColorIndex;

  manualOrder.forEach(function (setorLabel) {
    var groupRows = manualGroups[setorLabel];
    var hoursTotal = round1(sumGroupWeight(groupRows));
    var radiusKm = computeGroupRadiusKm(groupRows);
    groupRows.forEach(function (row) {
      row.SETOR_VENDAS = sectorNumber;
    });

    sectors.push({
      number: sectorNumber,
      label: setorLabel,
      rota: setorLabel,
      colaborador: "",
      macro: mostCommonVendasMacroFromRows(groupRows),
      uf: mostCommonUfFromVendasRows(groupRows),
      color: VENDAS_SECTOR_COLORS[colorIndex % VENDAS_SECTOR_COLORS.length],
      hoursTotal: hoursTotal,
      storeCount: groupRows.length,
      radiusKm: radiusKm,
      overloaded: computeVendasOverloaded(groupRows, hoursTotal, premissas.cargaHorariaMaxSetor),
      raioExcedido: computeVendasRaioExcedido(radiusKm, premissas.raioMaximoAtendimento),
      semHcDeclarado: false,
      hcAcimaNecessario: false,
      hcInsuficiente: false,
      setorReplicado: true,
      cargaAumentada: groupRows.some(function (row) { return row.__FREQ_AUMENTADA || row.__TEMPO_AUMENTADO; }),
      escalaEspecialML: sectorHasMagazineLuiza(groupRows),
      perfil: mostCommonVendasPerfilFromRows(groupRows),
      temQuinzenal: false
    });

    colorIndex++;
    sectorNumber++;
  });

  return { sectors: sectors, nextSectorNumber: sectorNumber, nextColorIndex: colorIndex };
}

/**
 * Re-applies ONLY the manual "Setor" column grouping — rebuilds a fresh
 * "setor replicado" for every row whose "Setor" cell is filled, discarding
 * whatever sector those rows currently sit in (even if a manual Desenhar/
 * Atribuir/Dividir edit had since moved them elsewhere), WITHOUT touching
 * any other (auto-generated) sector. This is the "undo my manual map edits
 * for these specific stores, go back to exactly what the spreadsheet said"
 * button — not a full re-Setorizar.
 *
 * A non-manual row that had been manually Atribuído INTO a sector that
 * gets rebuilt here loses that ad-hoc placement (SETOR_VENDAS reset to
 * null, unassigned) — it was never part of the spreadsheet's own grouping,
 * so there's nothing authoritative to restore it to; the user re-assigns
 * it with "Atribuir ao setor" if needed. Sector numbers/colors for the
 * rebuilt groups continue after the highest number already in use, so
 * they never collide with an existing auto sector.
 *
 * Returns `{ sectors, manualRowCount, orphanedCount }` — the study's full,
 * updated sector list plus a couple of counts for the caller's own
 * confirmation message. Returns `null` when there's nothing to do (no row
 * has "Setor" filled).
 */
function replicarVendasSetorDaPlanilha(pdvRows, existingSectors, premissas) {
  var manualRows = pdvRows.filter(function (row) {
    return !row.__EXCLUIDA_ESTOQUE && isFilled(row["Setor"]);
  });
  if (manualRows.length === 0) {
    return null;
  }

  var oldReplicatedNumbers = {};
  var keptSectors = existingSectors.filter(function (sector) {
    if (sector.setorReplicado) {
      oldReplicatedNumbers[sector.number] = true;
      return false;
    }
    return true;
  });

  var orphanedCount = 0;
  pdvRows.forEach(function (row) {
    if (oldReplicatedNumbers[row.SETOR_VENDAS] && !isFilled(row["Setor"])) {
      row.SETOR_VENDAS = null;
      orphanedCount++;
    }
  });

  var nextSectorNumber = keptSectors.reduce(function (max, sector) {
    return Math.max(max, sector.number);
  }, 0) + 1;
  var nextColorIndex = keptSectors.length;

  var manualBuild = buildVendasManualSectors(manualRows, nextSectorNumber, nextColorIndex, premissas);

  return {
    sectors: keptSectors.concat(manualBuild.sectors),
    manualRowCount: manualRows.length,
    orphanedCount: orphanedCount
  };
}

/**
 * A Cluster D store left with only a tiny weekly workload (<=
 * VENDAS_TINY_CLUSTER_D_HOURS) is too small to justify a dedicated weekly
 * stop, so its 2 weeks' worth of hours are combined into a SINGLE biweekly
 * visit instead — e.g. 1h/week becomes one 2h visit every other week,
 * never two separate 1h visits. Unlike applyQuinzenalComplemento (which
 * only POSTPONES the same unchanged visit to free up sector capacity),
 * this one actually DOUBLES the visit's own duration — the two weeks'
 * hours are genuinely summed into one sitting, not skipped. The average
 * weekly capacity (CARGA_SEMANAL_PESO) ends up unchanged by this, since
 * doubling the hours and halving the frequency cancel out — this isn't a
 * capacity relief, just concentrating a too-small-to-bother-with-weekly
 * visit into a single stop.
 *
 * Runs AFTER sectors are fully built (sectorization/boostIsolatedLoneStores
 * already decided), specifically so it does NOT fire for a store that
 * ended up alone in its own HC-driven sector and got boosted to a full
 * daily schedule instead (boostIsolatedLoneStores already raised its
 * CARGA_SEMANAL well past the tiny threshold by the time this runs, so the
 * 2 rules never fight over the same store) — a dedicated promoter with
 * nothing else to do needs a full day's worth of visits, not a biweekly
 * 2h stop. A manually-replicated single-store "Setor" has no such boost
 * competing for it, so this rule still applies there if the store's own
 * declared hours are tiny.
 */
function applyTinyClusterDQuinzenal(pdvRows) {
  pdvRows.forEach(function (row) {
    if (row.__EXCLUIDA_ESTOQUE || row.__CLUSTER !== "D" || row.__CICLO_VENDAS === "Quinzenal") {
      return;
    }
    if (row.CARGA_SEMANAL > VENDAS_TINY_CLUSTER_D_HOURS) {
      return;
    }

    row.FREQ_SEMANAL = 1;
    row.CARGA_SEMANAL = round1(row.CARGA_SEMANAL * 2);
    row.VISIT_DURATIONS = [row.CARGA_SEMANAL];
    row.TEMPO_VISITA_CALC = row.CARGA_SEMANAL;
    row.CARGA_SEMANAL_PESO = round1(row.CARGA_SEMANAL / 2);
    row.__CICLO_VENDAS = "Quinzenal";
    // __SEMANA_CICLO fica null por enquanto — só dá pra alternar de forma
    // equilibrada entre as lojas quinzenais de um MESMO setor, o que só é
    // possível depois que elas já estão agrupadas (ver
    // applyQuinzenalComplemento, chamada logo em seguida).
  });
}

/**
 * Cluster D is the "complemento": in a MIXED sector (also has A+/A/B/C
 * stores) that doesn't fit cargaHorariaMaxSetor, Cluster D stores are the
 * ones allowed to go quinzenal (attended every other week) instead of every
 * week, freeing up capacity for the higher-priority clusters. A sector
 * that's 100% Cluster D is left alone — nothing to prioritize over, so it
 * keeps the normal cluster-weight frequency calc (computed earlier in this
 * function) untouched; that's the "divisão ajustada" the user described.
 *
 * Only CARGA_SEMANAL_PESO (the grouping/overload-accounting weight) is
 * halved for a store flipped to quinzenal — CARGA_SEMANAL, VISIT_DURATIONS,
 * TEMPO_VISITA_CALC and FREQ_SEMANAL are left exactly as computed, since the
 * week that store IS visited still gets its full, normal visit. Only the
 * AVERAGE weekly burden on the sector drops, which is the whole point of
 * making it biweekly in the first place. Manually-replicated sectors
 * ("Setor" column filled in the spreadsheet) are exempt from THIS overload-
 * driven conversion — the user already told the tool exactly how those are
 * grouped — but every sector (replicated or not, 100% Cluster D or mixed)
 * still gets its "Semana 1"/"Semana 2" bookkeeping here for any store
 * ALREADY flagged Quinzenal by the unconditional tiny-Cluster-D rule in
 * runVendasSectorization's per-row loop, since that rule runs before
 * sectors even exist and can't alternate weeks on its own.
 */
function applyQuinzenalComplemento(sectors, pdvRows, premissas) {
  var maxHours = premissas.cargaHorariaMaxSetor || VENDAS_DEFAULT_CARGA_HORARIA_SEMANAL;

  sectors.forEach(function (sector) {
    var members = pdvRows.filter(function (row) {
      return row.SETOR_VENDAS === sector.number;
    });
    if (members.length === 0) {
      return;
    }

    var semanaCounter = 0;
    members.forEach(function (row) {
      if (row.__CICLO_VENDAS === "Quinzenal" && !isFilled(row.__SEMANA_CICLO)) {
        row.__SEMANA_CICLO = (semanaCounter % 2) + 1;
        semanaCounter++;
      }
    });

    var isAllClusterD = members.every(function (row) { return row.__CLUSTER === "D"; });

    if (!sector.setorReplicado && !isAllClusterD) {
      var currentWeight = sumGroupWeight(members);

      while (currentWeight > maxHours) {
        var candidates = members.filter(function (row) {
          return row.__CLUSTER === "D" && row.__CICLO_VENDAS !== "Quinzenal";
        });
        if (candidates.length === 0) {
          break;
        }

        var chosen = candidates.reduce(function (biggest, row) {
          return row.CARGA_SEMANAL_PESO > biggest.CARGA_SEMANAL_PESO ? row : biggest;
        }, candidates[0]);

        var before = chosen.CARGA_SEMANAL_PESO;
        chosen.__CICLO_VENDAS = "Quinzenal";
        chosen.__SEMANA_CICLO = (semanaCounter % 2) + 1;
        semanaCounter++;
        chosen.CARGA_SEMANAL_PESO = round1(before / 2);
        currentWeight -= (before - chosen.CARGA_SEMANAL_PESO);
      }
    }

    sector.hoursTotal = round1(sumGroupWeight(members));
    sector.overloaded = computeVendasOverloaded(members, sector.hoursTotal, premissas.cargaHorariaMaxSetor);
    sector.temQuinzenal = members.some(function (row) { return row.__CICLO_VENDAS === "Quinzenal"; });
  });
}

function sumGroupWeight(group) {
  return group.reduce(function (sum, row) {
    return sum + row.CARGA_SEMANAL_PESO;
  }, 0);
}

/**
 * A single-store sector is never "overloaded", whatever its hours —
 * there's no second store to split off, so flagging it would just be
 * noise the user can't act on. Every other sector (2+ stores) that
 * exceeds cargaHorariaMaxSetor is real overload.
 */
function isVendasSectorExempt(groupRows) {
  return groupRows.length === 1;
}

function computeVendasOverloaded(groupRows, hoursTotal, cargaHorariaMaxSetor) {
  if (isVendasSectorExempt(groupRows)) {
    return false;
  }
  return hoursTotal > (cargaHorariaMaxSetor || Infinity);
}

/** Max distance from the group's own centroid to any of its (geo-located) members, in km. */
function computeGroupRadiusKm(groupRows) {
  var geoRows = groupRows.filter(function (row) { return !row.__SEM_COORD; });
  if (geoRows.length === 0) {
    return 0;
  }

  var centroidLat = geoRows.reduce(function (sum, row) { return sum + row.__LAT; }, 0) / geoRows.length;
  var centroidLon = geoRows.reduce(function (sum, row) { return sum + row.__LON; }, 0) / geoRows.length;

  var maxDistance = 0;
  geoRows.forEach(function (row) {
    var distance = haversineDistanceKm(centroidLat, centroidLon, row.__LAT, row.__LON);
    if (distance > maxDistance) {
      maxDistance = distance;
    }
  });

  return round1(maxDistance);
}

function computeVendasRaioExcedido(radiusKm, raioMaximoAtendimento) {
  return radiusKm > (raioMaximoAtendimento || Infinity);
}

/**
 * Builds exactly `groupCount` geographically compact groups out of
 * `rows` (groupCount <= rows.length) via recursive weighted bisection:
 *
 * 1. Splits `rows` in two along whichever axis (latitude or longitude)
 *    has the widest spread. If there's a genuine natural boundary along
 *    that axis — one gap between consecutive sorted rows that stands
 *    out as far larger than the typical gap (e.g. the empty distance
 *    between two different cities) — it cuts exactly there, regardless
 *    of how lopsided the two resulting sides are, so a small isolated
 *    pocket never gets forced into an unrelated, far-away one. When
 *    nothing stands out that way (a fairly uniform spread, e.g. one
 *    dense city on its own), it cuts at the weighted median instead —
 *    the point where each side carries about half the total weight —
 *    so the split stays balanced instead of arbitrarily peeling off a
 *    sliver at whichever tied gap happens to be scanned first.
 * 2. Divides the `groupCount` sectors between the two sides IN
 *    PROPORTION TO EACH SIDE'S TOTAL WEIGHT (not its row count) — a
 *    161h pocket gets roughly 4x the sectors of a 19h-away one out of
 *    the same shared budget, instead of both being treated as "one
 *    geographic area = one sector" regardless of how much workload
 *    each actually carries.
 * 3. Recurses on each side with its own (rounded, clamped so neither
 *    side asks for more sectors than it has rows) share of groupCount,
 *    until a side is down to 1 sector, which stops and keeps
 *    everything it was given as a single group.
 *
 * A gap is treated as a real geographic boundary in TWO independent
 * ways: (a) it clearly stands out from the typical spacing along this
 * axis (a relative test — catches city-to-city gaps even when the
 * configured max radius is generous or unset), or (b) the gap's actual
 * real-world distance already reaches maxRadiusKm on its own (an
 * absolute test — e.g. two towns 90km apart must never end up in the
 * same sector once the max radius is 30km, even if every other gap in
 * this macro happens to be a similar size, which would otherwise make
 * "stands out from the typical spacing" never fire). The caller still
 * computes each resulting group's actual radius afterward and flags it
 * "raioExcedido" if it's over the max — a pocket that is both isolated
 * AND doesn't carry enough weight to justify its own sector under this
 * macro's declared HC will still get flagged rather than spawn an
 * extra sector beyond that HC.
 */
function growBalancedSectors(rows, groupCount, getWeight, maxRadiusKm) {
  if (groupCount <= 1 || rows.length <= 1) {
    return [rows];
  }
  if (groupCount >= rows.length) {
    return rows.map(function (row) {
      return [row];
    });
  }

  var radiusGate = maxRadiusKm || Infinity;
  var axis = pickWidestAxis(rows);
  var sorted = rows.slice().sort(function (a, b) {
    return a[axis] - b[axis];
  });

  var totalWeight = sumGroupWeight(sorted);

  var gapsKm = [];
  var largestGap = -1;
  var largestGapIndex = 1;
  for (var i = 1; i < sorted.length; i++) {
    var gapKm = haversineDistanceKm(sorted[i - 1].__LAT, sorted[i - 1].__LON, sorted[i].__LAT, sorted[i].__LON);
    gapsKm.push(gapKm);
    if (gapKm > largestGap) {
      largestGap = gapKm;
      largestGapIndex = i;
    }
  }
  var averageGap = gapsKm.reduce(function (sum, g) { return sum + g; }, 0) / gapsKm.length;

  var cumulativeWeights = [];
  var running = 0;
  for (var c = 0; c < sorted.length; c++) {
    running += getWeight(sorted[c]);
    cumulativeWeights.push(running);
  }

  var splitIndex;
  if (largestGap > averageGap * 3 || largestGap >= radiusGate) {
    splitIndex = largestGapIndex;
  } else {
    splitIndex = 1;
    for (var m = 1; m < sorted.length; m++) {
      if (cumulativeWeights[m - 1] >= totalWeight / 2) {
        splitIndex = m;
        break;
      }
    }
  }

  var leftRows = sorted.slice(0, splitIndex);
  var rightRows = sorted.slice(splitIndex);

  var leftWeight = sumGroupWeight(leftRows);
  var rightWeight = totalWeight - leftWeight;

  var desiredLeftCount = totalWeight > 0
    ? Math.round(groupCount * (leftWeight / totalWeight))
    : Math.round(groupCount / 2);

  var minLeftCount = Math.max(1, groupCount - rightRows.length);
  var maxLeftCount = Math.min(groupCount - 1, leftRows.length);
  var leftCount = Math.min(Math.max(desiredLeftCount, minLeftCount), maxLeftCount);
  var rightCount = groupCount - leftCount;

  return growBalancedSectors(leftRows, leftCount, getWeight, maxRadiusKm).concat(
    growBalancedSectors(rightRows, rightCount, getWeight, maxRadiusKm)
  );
}

/** Whichever of latitude/longitude has the widest spread across `rows`. */
function pickWidestAxis(rows) {
  var minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  rows.forEach(function (row) {
    if (row.__LAT < minLat) minLat = row.__LAT;
    if (row.__LAT > maxLat) maxLat = row.__LAT;
    if (row.__LON < minLon) minLon = row.__LON;
    if (row.__LON > maxLon) maxLon = row.__LON;
  });
  return (maxLat - minLat) >= (maxLon - minLon) ? "__LAT" : "__LON";
}

function nearestMemberDistanceKm(memberRows, candidateRow) {
  var nearest = Infinity;
  memberRows.forEach(function (member) {
    var distance = haversineDistanceKm(member.__LAT, member.__LON, candidateRow.__LAT, candidateRow.__LON);
    if (distance < nearest) {
      nearest = distance;
    }
  });
  return nearest;
}

function mostCommonUfFromVendasRows(rows) {
  var counts = {};
  rows.forEach(function (row) {
    var uf = row["Estado"];
    if (isFilled(uf)) {
      counts[uf] = (counts[uf] || 0) + 1;
    }
  });
  var ufs = Object.keys(counts);
  if (ufs.length === 0) {
    return "";
  }
  return ufs.sort(function (a, b) {
    return counts[b] - counts[a];
  })[0];
}

/** Same idea as mostCommonUfFromVendasRows, but for __MACRO — used to
    label a sector replicated from a manually-given "Setor" column,
    since those sectors aren't built one-macro-at-a-time like the
    automatic ones and may even mix macros if the spreadsheet says so. */
function mostCommonVendasMacroFromRows(rows) {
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
  return macros.sort(function (a, b) {
    return counts[b] - counts[a];
  })[0];
}

/** Same idea as mostCommonVendasMacroFromRows, but for __PERFIL — a setor
    normally has every store on the same Perfil (it's a property of the
    route/area the stores sit in), but a manually-replicated "Setor" or a
    mixed geographic group could, in principle, disagree, so this picks
    whichever Perfil most of the setor's stores actually declare. */
function mostCommonVendasPerfilFromRows(rows) {
  var counts = {};
  rows.forEach(function (row) {
    if (isFilled(row.__PERFIL)) {
      counts[row.__PERFIL] = (counts[row.__PERFIL] || 0) + 1;
    }
  });
  var perfis = Object.keys(counts);
  if (perfis.length === 0) {
    return "";
  }
  return perfis.sort(function (a, b) {
    return counts[b] - counts[a];
  })[0];
}

/**
 * Optional step: if a Colaborador base was imported, assigns each
 * sector the nearest still-unused active colaborador (by home address
 * vs. the sector's own store centroid), and pulls a human-friendly
 * route name from the Rota tab by matching the colaborador's name.
 * Without a Colaborador base, sectors simply keep their "Setor N" label.
 */
function assignColaboradoresERotas(sectors, pdvRows, colaboradorRows, rotaRows) {
  if (!colaboradorRows || colaboradorRows.length === 0) {
    return;
  }

  var rotaByColaborador = {};
  (rotaRows || []).forEach(function (rotaRow) {
    if (isFilled(rotaRow["Colaborador"]) && isFilled(rotaRow["Rota"])) {
      rotaByColaborador[normalizeHeader(rotaRow["Colaborador"])] = rotaRow["Rota"];
    }
  });

  var pool = colaboradorRows.filter(function (colaborador) {
    var ativo = !isFilled(colaborador["Está ativo?"]) || isSimNao(colaborador["Está ativo?"]);
    return ativo && isFilled(colaborador["Latitude"]) && isFilled(colaborador["Longitude"]);
  });

  sectors.forEach(function (sector) {
    if (pool.length === 0) {
      return;
    }

    var members = pdvRows.filter(function (row) {
      return row.SETOR_VENDAS === sector.number && !row.__SEM_COORD;
    });
    if (members.length === 0) {
      return;
    }

    var centroidLat = members.reduce(function (sum, row) { return sum + row.__LAT; }, 0) / members.length;
    var centroidLon = members.reduce(function (sum, row) { return sum + row.__LON; }, 0) / members.length;

    var bestIndex = -1;
    var bestDistance = Infinity;
    pool.forEach(function (colaborador, index) {
      var distance = haversineDistanceKm(centroidLat, centroidLon, colaborador["Latitude"], colaborador["Longitude"]);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    });

    var chosen = pool.splice(bestIndex, 1)[0];
    sector.colaborador = chosen["Colaborador"];
    sector.rota = rotaByColaborador[normalizeHeader(chosen["Colaborador"])] || sector.label;
  });
}
