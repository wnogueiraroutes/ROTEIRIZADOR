/* =========================================================
   EVER Routing System - Downtrade (coleta de pedidos)
   Sectorization engine: computes each store's monthly visit
   frequency/duration from its (pre-applied) Cluster, then
   builds geographically-compact sectors by greedy nearest-
   neighbor growth bounded by a monthly workload cap + a
   travel radius — the SAME algorithm shape as
   js/sectorization.js's buildClustersForPhase (operational
   tool), ported here as its own copy since Downtrade is a
   fully independent engine, with only ONE phase (motorized —
   there is no VT/Motorizado duality in this model) instead of
   the operational engine's Full Time VT / Part Time VT / Full
   Time Motorizado sequence. There is also no "Macro Regiao"
   concept here (unlike Roteirização Vendas) — every store is
   grown into sectors purely by geography across the whole
   study at once, same as the operational engine.
   ========================================================= */

var DOWNTRADE_SECTOR_COLORS = [
  "#FF2400", "#4169E1", "#FFA500", "#50C878", "#FFD700", "#8F00FF", "#7B3F00", "#FF1493",
  "#960018", "#0288D1", "#CC5500", "#32CD32", "#E1AD01", "#6A1B9A", "#4B3621", "#AD1457",
  "#FF4040", "#000080", "#E65100", "#556B2F", "#673147", "#8B4513", "#960674",
  "#800020", "#40E0D0", "#FF7518", "#808000", "#4B0082"
];

var DOWNTRADE_UNASSIGNED_COLOR = "#515151";

function downtradeRound1(value) {
  return Math.round(value * 10) / 10;
}

/**
 * Runs the full Downtrade sectorization. Mutates every row in `pdvRows`
 * with the computed fields (__CLUSTER, __SEM_COORD, FREQ_MENSAL,
 * CARGA_MENSAL, CARGA_MENSAL_PESO, TEMPO_VISITA_CALC, SETOR_DOWNTRADE) and
 * returns { sectors, skippedCount }.
 */
function runDowntradeSectorization(pdvRows, premissas) {
  var skippedCount = 0;

  pdvRows.forEach(function (row) {
    row.__SEM_COORD = !isFilled(row["Latitude"]) || !isFilled(row["Longitude"]);

    row.__CLUSTER = normalizeDowntradeCluster(row["Cluster"]) || "Ferro";

    var clusterCfg = premissas.clusters[row.__CLUSTER] || { freqMin: 0.25, freqMax: 0.25, tempoMin: 0.5, tempoMax: 0.5 };
    var w = DOWNTRADE_CLUSTER_WEIGHT[row.__CLUSTER];
    var clusterFreqWeekEquiv = clusterCfg.freqMin + (clusterCfg.freqMax - clusterCfg.freqMin) * w;
    var clusterFreqMensal = Math.max(1, Math.round(clusterFreqWeekEquiv * 4));
    var clusterTempo = downtradeRound1(clusterCfg.tempoMin + (clusterCfg.tempoMax - clusterCfg.tempoMin) * w);

    // "Frequência" e "Tempo Total Mensal" são overrides INDEPENDENTES, igual
    // à Vendas — cada uma vale sozinha quando preenchida.
    var freqMensal = isFilled(row["Frequência"]) ? Math.max(1, Math.round(row["Frequência"])) : clusterFreqMensal;
    var cargaMensal = isFilled(row["Tempo Total Mensal"]) ? row["Tempo Total Mensal"] : downtradeRound1(freqMensal * clusterTempo);

    row.FREQ_MENSAL = freqMensal;
    row.CARGA_MENSAL = downtradeRound1(cargaMensal);
    row.TEMPO_VISITA_CALC = downtradeRound1(row.CARGA_MENSAL / freqMensal);
    row.SETOR_DOWNTRADE = null;

    // Peso usado só pro agrupamento geográfico/teto de setor — carga de
    // VISITA apenas (o deslocamento entre lojas depende de quem mais entra
    // no mesmo dia/setor, então só é estimado depois, na roteirização).
    row.CARGA_MENSAL_PESO = row.CARGA_MENSAL;
  });

  var sectors = [];
  var sectorNumber = 1;
  var colorIndex = 0;

  /* Lojas que já vêm com a coluna "Setor" preenchida na planilha têm seu
     setor replicado exatamente como está — sem clusterização geográfica,
     sem carga mín/máx, sem raio — só a roteirização (frequência/tempo por
     cluster + dias) é calculada para elas depois. As demais seguem a
     clusterização geográfica automática normal. Mesmo padrão da coluna
     "Setor" na Vendas (js/vendas-sectorization.js). */
  var manualRows = pdvRows.filter(function (row) {
    return isFilled(row["Setor"]);
  });
  var autoRows = pdvRows.filter(function (row) {
    return !isFilled(row["Setor"]) && !row.__SEM_COORD;
  });

  // Loja sem Latitude/Longitude só é "pulada" (skippedCount) quando também
  // não tem Setor manual — com Setor preenchido ela ainda ganha um setor,
  // só não aparece no mapa (mesmo aviso de "sem coordenadas" de sempre).
  skippedCount = pdvRows.filter(function (row) {
    return row.__SEM_COORD && !isFilled(row["Setor"]);
  }).length;

  var manualBuild = downtradeBuildManualSectors(manualRows, sectorNumber, colorIndex, premissas);
  sectors = sectors.concat(manualBuild.sectors);
  sectorNumber = manualBuild.nextSectorNumber;
  colorIndex = manualBuild.nextColorIndex;

  var result = downtradeBuildClusters(autoRows, premissas.cargaMensalMax, premissas.cargaMensalMin, premissas.raioKm);

  result.clusters.forEach(function (cluster) {
    var groupRows = cluster.rows;
    var radiusKm = downtradeComputeGroupRadiusKm(groupRows);

    groupRows.forEach(function (row) {
      row.SETOR_DOWNTRADE = sectorNumber;
    });

    sectors.push({
      number: sectorNumber,
      label: "Setor " + sectorNumber,
      rota: "Setor " + sectorNumber,
      colaborador: "",
      colaboradorId: null,
      uf: downtradeMostCommonUf(groupRows),
      color: DOWNTRADE_SECTOR_COLORS[colorIndex % DOWNTRADE_SECTOR_COLORS.length],
      cargaMensalTotal: downtradeRound1(cluster.weight),
      storeCount: groupRows.length,
      radiusKm: radiusKm,
      attended: true,
      overloaded: groupRows.length > 1 && cluster.weight > premissas.cargaMensalMax
    });

    colorIndex++;
    sectorNumber++;
  });

  // Lojas que não atingiram a carga mínima (leftover) caem num bucket "sem
  // atendimento" por UF, mesmo padrão do motor operacional — ainda assim
  // viram "setores" pra aparecerem no mapa/Resumo, só marcados attended:false.
  if (result.leftover.length > 0) {
    var byUf = {};
    var ufOrder = [];
    result.leftover.forEach(function (row) {
      var uf = row["UF"] || "—";
      if (!byUf[uf]) {
        byUf[uf] = [];
        ufOrder.push(uf);
      }
      byUf[uf].push(row);
    });

    ufOrder.sort(function (a, b) { return a.localeCompare(b, "pt-BR"); }).forEach(function (uf) {
      var ufResult = downtradeBuildClusters(byUf[uf], Infinity, 0, premissas.raioKm);
      ufResult.clusters.forEach(function (cluster) {
        var groupRows = cluster.rows;
        var radiusKm = downtradeComputeGroupRadiusKm(groupRows);

        groupRows.forEach(function (row) {
          row.SETOR_DOWNTRADE = sectorNumber;
        });

        sectors.push({
          number: sectorNumber,
          label: "Setor " + sectorNumber,
          rota: "Setor " + sectorNumber,
          colaborador: "",
          colaboradorId: null,
          uf: uf,
          color: DOWNTRADE_UNASSIGNED_COLOR,
          cargaMensalTotal: downtradeRound1(cluster.weight),
          storeCount: groupRows.length,
          radiusKm: radiusKm,
          attended: false,
          overloaded: false
        });

        sectorNumber++;
      });
    });
  }

  return { sectors: sectors, skippedCount: skippedCount };
}

/**
 * Builds one sector per distinct value of the spreadsheet's own "Setor"
 * column — grouped and labeled exactly as given, no geographic
 * clustering, no carga mín/máx gate, no raio gate (a row keeps its
 * sector even without coordinates; it just won't have a pin on the map).
 * Always `attended: true` — a manually declared sector is never demoted
 * to the "Sem Setor" leftover bucket for being under the carga mínima.
 * Same shape as Vendas' buildVendasManualSectors
 * (js/vendas-sectorization.js), ported here for the same reason the rest
 * of this engine is its own copy instead of reusing that file.
 */
function downtradeBuildManualSectors(manualRows, startingSectorNumber, startingColorIndex, premissas) {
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
    var geoRows = groupRows.filter(function (row) { return !row.__SEM_COORD; });
    var cargaMensalTotal = downtradeRound1(groupRows.reduce(function (sum, row) { return sum + row.CARGA_MENSAL_PESO; }, 0));
    var radiusKm = downtradeComputeGroupRadiusKm(geoRows);

    groupRows.forEach(function (row) {
      row.SETOR_DOWNTRADE = sectorNumber;
    });

    sectors.push({
      number: sectorNumber,
      label: setorLabel,
      rota: setorLabel,
      colaborador: "",
      colaboradorId: null,
      uf: downtradeMostCommonUf(groupRows),
      color: DOWNTRADE_SECTOR_COLORS[colorIndex % DOWNTRADE_SECTOR_COLORS.length],
      cargaMensalTotal: cargaMensalTotal,
      storeCount: groupRows.length,
      radiusKm: radiusKm,
      attended: true,
      overloaded: groupRows.length > 1 && cargaMensalTotal > premissas.cargaMensalMax
    });

    colorIndex++;
    sectorNumber++;
  });

  return { sectors: sectors, nextSectorNumber: sectorNumber, nextColorIndex: colorIndex };
}

/**
 * Builds geographically compact clusters out of `rows`, bounded by a
 * monthly workload cap (`maxWeight`) and a travel radius (`radiusKm`).
 *
 * When `maxWeight` is finite (the normal case — the sidebar's "Carga
 * mensal máxima"), this is a genuine balanced Voronoi/k-means partition
 * (`downtradeVoronoiBalancedGroups`): every store is assigned to whichever
 * of K spread-out seeds it's geographically closest to, across the WHOLE
 * selection at once, which is immune to the two failure modes a
 * sequential seed-and-grow approach falls into on real data — "chaining"
 * (many small, interleaved clusters born back-to-back in the same dense
 * pocket before ever reaching less-dense neighbors) and axis-dominated
 * banding (a recursive single-axis split that keeps picking the same
 * axis because the data's own density, not just its shape, keeps one
 * side of every cut far heavier than the other). K is derived from the
 * total workload and the cap, so the result still respects
 * `maxWeight`/`minWeight`/`radiusKm`.
 *
 * When `maxWeight` is NOT finite — only the "Sem Setor" leftover bucket,
 * grouped per UF with no workload target to size K from — falls back to
 * `downtradeBuildClustersGreedy`, a seed-and-grow pass bounded only by
 * `radiusKm` (there is no colorful "main sectors" concern there, just
 * keeping that bucket within a sane travel radius).
 */
function downtradeBuildClusters(rows, maxWeight, minWeight, radiusKm) {
  var radiusGate = radiusKm || Infinity;
  var maxGate = maxWeight || Infinity;

  if (rows.length === 0) {
    return { clusters: [], leftover: [] };
  }

  var getWeight = function (row) { return row.CARGA_MENSAL_PESO; };

  if (!isFinite(maxGate)) {
    return downtradeBuildClustersGreedy(rows, maxGate, minWeight, radiusGate);
  }

  var totalWeight = downtradeSumWeight(rows, getWeight);
  var k = Math.max(1, Math.min(rows.length, Math.ceil(totalWeight / maxGate)));

  var groups = downtradeVoronoiBalancedGroups(rows, k, maxGate, radiusGate, getWeight);

  var clusters = [];
  var leftover = [];
  groups.forEach(function (groupRows) {
    var weight = downtradeRound1(downtradeSumWeight(groupRows, getWeight));
    if (weight >= minWeight) {
      clusters.push({ rows: groupRows, weight: weight });
    } else {
      leftover = leftover.concat(groupRows);
    }
  });

  return { clusters: clusters, leftover: leftover };
}

/**
 * Fallback seed-and-grow builder used only when there's no workload cap
 * to derive a group count from (the per-UF "Sem Setor" bucket). Each
 * cluster grows from a seed by always absorbing whichever remaining row
 * is closest to the cluster's own CENTROID (keeping it round instead of
 * "chaining" toward one outlier at a time), bounded by `radiusKm`; new
 * clusters seed from whichever row is closest to the PREVIOUS cluster's
 * centroid, so clusters are grown as a geographic sweep instead of
 * starting from scattered, arbitrary positions.
 */
function downtradeBuildClustersGreedy(rows, maxGate, minWeight, radiusGate) {
  var clusters = [];
  var pool = rows.slice();
  var leftover = [];
  var lastClusterCentroid = null;

  while (pool.length > 0) {
    var seedPosition = 0;
    if (lastClusterCentroid) {
      var bestSeedDistance = Infinity;
      for (var s = 0; s < pool.length; s++) {
        var seedDistance = haversineDistanceKm(lastClusterCentroid.lat, lastClusterCentroid.lon, pool[s].Latitude, pool[s].Longitude);
        if (seedDistance < bestSeedDistance) {
          bestSeedDistance = seedDistance;
          seedPosition = s;
        }
      }
    }

    var seed = pool.splice(seedPosition, 1)[0];
    var clusterRows = [seed];
    var clusterWeight = seed.CARGA_MENSAL_PESO;

    var addedSomething = true;
    while (addedSomething && clusterWeight < maxGate) {
      addedSomething = false;
      var centroid = downtradeComputeCentroid(clusterRows);
      var bestPoolPosition = -1;
      var bestDistance = Infinity;

      for (var i = 0; i < pool.length; i++) {
        var candidate = pool[i];
        var distanceToCentroid = haversineDistanceKm(centroid.lat, centroid.lon, candidate.Latitude, candidate.Longitude);
        var weightIfAdded = clusterWeight + candidate.CARGA_MENSAL_PESO;

        if (distanceToCentroid > radiusGate || weightIfAdded > maxGate) {
          continue;
        }

        var nearestMemberDistance = downtradeNearestMemberDistanceKm(clusterRows, candidate);
        if (nearestMemberDistance > radiusGate) {
          continue;
        }

        var clusterRadiusIfAdded = downtradeComputeGroupRadiusKm(clusterRows.concat([candidate]));
        if (clusterRadiusIfAdded > radiusGate) {
          continue;
        }

        if (distanceToCentroid < bestDistance) {
          bestDistance = distanceToCentroid;
          bestPoolPosition = i;
        }
      }

      if (bestPoolPosition !== -1) {
        var added = pool.splice(bestPoolPosition, 1)[0];
        clusterRows.push(added);
        clusterWeight += added.CARGA_MENSAL_PESO;
        addedSomething = true;
      }
    }

    lastClusterCentroid = downtradeComputeCentroid(clusterRows);

    if (clusterWeight >= minWeight) {
      clusters.push({ rows: clusterRows, weight: downtradeRound1(clusterWeight) });
    } else {
      leftover = leftover.concat(clusterRows);
    }
  }

  return { clusters: clusters, leftover: leftover };
}

function downtradeSumWeight(rows, getWeight) {
  return rows.reduce(function (sum, row) { return sum + getWeight(row); }, 0);
}

/**
 * Builds `k` geographically compact groups out of `rows` via a balanced
 * Voronoi/Lloyd partition — genuinely two-dimensional (every row is
 * assigned to whichever of K centroids it's closest to, recomputed and
 * repeated across the WHOLE set each round), so it never depends on
 * picking "the" widest axis (which a recursive 1-axis split can end up
 * picking at every level on real, unevenly-dense data, producing
 * parallel bands no matter how many times it recurses) and never grows
 * one cluster to completion before starting the next (which is what
 * lets several small clusters end up born back-to-back, interleaved, in
 * the same dense pocket — the scattered look on the map).
 *
 * 1. Seeds `k` centroids via farthest-point sampling: each new seed is
 *    whichever remaining row is farthest from every seed already
 *    picked, so seeds start spread across the whole area.
 * 2. Lloyd iterations: assign every row to its nearest CURRENT centroid,
 *    recompute each centroid as the mean of its own members, repeat
 *    until assignments stop changing (or `maxIterations`).
 * 3. Balance pass (`downtradeBalanceVoronoiGroups`): Lloyd's algorithm
 *    alone doesn't guarantee every group's `getWeight` sum stays under
 *    `maxWeightPerGroup` — this moves members from over-target groups to
 *    nearby under-target ones until stable.
 * 4. Radius safety net: a plain Voronoi cell can still end up wider than
 *    `radiusGate` on very uneven density; any row left farther than that
 *    from its own group's (post-balance) centroid is pulled out into its
 *    own single-row group instead of silently breaking the configured
 *    travel radius.
 */
function downtradeVoronoiBalancedGroups(rows, k, maxWeightPerGroup, radiusGate, getWeight) {
  if (rows.length <= 1) {
    return [rows.slice()];
  }
  /* k=1 still runs the full pipeline below (not an early return): Lloyd
     trivially assigns everyone to the single centroid and the balance
     pass no-ops (nothing to balance with one group), but the RADIUS
     SAFETY NET still has to run — otherwise a small total workload that
     fits under one sector's cap would skip the radius check entirely
     and lump stores from anywhere in the study into one "sector",
     silently ignoring Raio máximo de atendimento. */
  k = Math.max(1, Math.min(k, rows.length));

  var centroids = downtradeFarthestPointSeeds(rows, k).map(function (row) {
    return { lat: row.Latitude, lon: row.Longitude };
  });

  var assignment = new Array(rows.length).fill(0);
  for (var iter = 0; iter < 15; iter++) {
    var changed = false;

    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var bestCentroidIndex = 0;
      var bestCentroidDistance = Infinity;
      for (var c = 0; c < centroids.length; c++) {
        var distance = haversineDistanceKm(centroids[c].lat, centroids[c].lon, row.Latitude, row.Longitude);
        if (distance < bestCentroidDistance) {
          bestCentroidDistance = distance;
          bestCentroidIndex = c;
        }
      }
      if (assignment[i] !== bestCentroidIndex) {
        assignment[i] = bestCentroidIndex;
        changed = true;
      }
    }

    var sums = centroids.map(function () { return { lat: 0, lon: 0, n: 0 }; });
    for (i = 0; i < rows.length; i++) {
      var bucket = sums[assignment[i]];
      bucket.lat += rows[i].Latitude;
      bucket.lon += rows[i].Longitude;
      bucket.n++;
    }
    centroids = centroids.map(function (centroid, idx) {
      return sums[idx].n > 0 ? { lat: sums[idx].lat / sums[idx].n, lon: sums[idx].lon / sums[idx].n } : centroid;
    });

    if (!changed) {
      break;
    }
  }

  var groups = centroids.map(function () { return []; });
  for (i = 0; i < rows.length; i++) {
    groups[assignment[i]].push(rows[i]);
  }
  groups = groups.filter(function (group) { return group.length > 0; });

  downtradeBalanceVoronoiGroups(groups, getWeight, maxWeightPerGroup, radiusGate);

  var safeGroups = [];
  groups.forEach(function (group) {
    if (group.length <= 1) {
      safeGroups.push(group);
      return;
    }
    var centroid = downtradeComputeCentroid(group);
    var kept = [];
    group.forEach(function (row) {
      if (haversineDistanceKm(centroid.lat, centroid.lon, row.Latitude, row.Longitude) > radiusGate) {
        safeGroups.push([row]);
      } else {
        kept.push(row);
      }
    });
    if (kept.length > 0) {
      safeGroups.push(kept);
    }
  });

  downtradeRepairFragmentedGroups(safeGroups, getWeight, maxWeightPerGroup, radiusGate);

  return safeGroups;
}

/**
 * Finds the connected components of `rows` using a K-nearest-neighbor
 * graph (two rows are linked only when one is among the other's `k`
 * closest rows in this SAME set) — a small, local notion of adjacency,
 * so a real geographic gap is still a gap even inside one dense blob,
 * but ordinary local spacing inside a legitimate single area never
 * splits it. Returns the components largest-first.
 */
function downtradeConnectedComponents(rows, k) {
  if (rows.length <= 1) {
    return [rows.slice()];
  }

  var neighborK = Math.max(1, Math.min(k, rows.length - 1));

  /* Each row's own k-nearest list is a DIRECTED relation (A can be among
     B's k nearest without B being among A's — common once local density
     varies even a little, which is exactly the case inside one real-
     world blob with random jitter). Symmetrizing it (an edge either way
     counts both ways) is what the "one is among the other's" wording
     above promises; building only the directed list and then walking
     each row's own outgoing edges — as an earlier version of this
     function did — silently drops the reverse edges, which splits a
     single genuinely-connected blob into spurious extra "components"
     wherever that asymmetry happens to fall. */
  var adjacency = rows.map(function () { return []; });
  rows.forEach(function (row, index) {
    rows
      .map(function (other, otherIndex) {
        return { index: otherIndex, distance: index === otherIndex ? Infinity : haversineDistanceKm(row.Latitude, row.Longitude, other.Latitude, other.Longitude) };
      })
      .sort(function (a, b) { return a.distance - b.distance; })
      .slice(0, neighborK)
      .forEach(function (entry) {
        adjacency[index].push(entry.index);
        adjacency[entry.index].push(index);
      });
  });
  var neighbors = adjacency;

  var visited = new Array(rows.length).fill(false);
  var components = [];
  for (var start = 0; start < rows.length; start++) {
    if (visited[start]) {
      continue;
    }
    var stack = [start];
    visited[start] = true;
    var component = [];
    while (stack.length > 0) {
      var current = stack.pop();
      component.push(rows[current]);
      neighbors[current].forEach(function (neighborIndex) {
        if (!visited[neighborIndex]) {
          visited[neighborIndex] = true;
          stack.push(neighborIndex);
        }
      });
    }
    components.push(component);
  }

  components.sort(function (a, b) { return b.length - a.length; });
  return components;
}

/**
 * A plain Voronoi cell is always a single connected region, but the
 * balance pass that follows can break that: it reassigns individual
 * STORES by distance to a receiving group's CENTROID, and once a
 * group's own shape has already bent a little from an earlier move, its
 * centroid can drift to where some unrelated, far-off store numerically
 * reads as "closest" to it — even though reaching it on the map means
 * crossing through a completely different group's territory first. That
 * is the "two disconnected blobs of the same color, with another
 * group's area in between" shape.
 *
 * This pass finds every group that has split into more than one
 * geographically connected piece (`downtradeConnectedComponents`), keeps
 * only the LARGEST piece under that group's identity, and reassigns
 * every smaller piece whole (never splitting it further) to whichever
 * OTHER group actually has a row closest to it — i.e. whichever
 * neighbor's territory the stray piece is really sitting inside of —
 * as long as that does not break `maxWeightPerGroup` or `radiusGate`.
 * When no neighbor can take it without breaking those, the piece becomes
 * its own small group instead of staying wrongly attached. Mutates
 * `groups` in place. Repeats until a full pass makes no change, or 10
 * passes, since reassigning a piece can occasionally reveal a further
 * split in its new home.
 */
function downtradeRepairFragmentedGroups(groups, getWeight, maxWeightPerGroup, radiusGate) {
  var maxGate = maxWeightPerGroup || Infinity;

  for (var pass = 0; pass < 10; pass++) {
    var changed = false;

    for (var gi = 0; gi < groups.length; gi++) {
      if (groups[gi].length <= 2) {
        continue;
      }

      var components = downtradeConnectedComponents(groups[gi], 6);
      if (components.length <= 1) {
        continue;
      }

      groups[gi] = components[0];
      changed = true;

      components.slice(1).forEach(function (orphan) {
        var orphanCentroid = downtradeComputeCentroid(orphan);
        var orphanWeight = downtradeSumWeight(orphan, getWeight);
        var bestGroupIndex = -1;
        var bestDistance = Infinity;

        for (var gj = 0; gj < groups.length; gj++) {
          if (gj === gi) {
            continue;
          }
          if (downtradeSumWeight(groups[gj], getWeight) + orphanWeight > maxGate) {
            continue;
          }
          if (downtradeComputeGroupRadiusKm(groups[gj].concat(orphan)) > radiusGate) {
            continue;
          }

          groups[gj].forEach(function (row) {
            var distance = haversineDistanceKm(orphanCentroid.lat, orphanCentroid.lon, row.Latitude, row.Longitude);
            if (distance < bestDistance) {
              bestDistance = distance;
              bestGroupIndex = gj;
            }
          });
        }

        if (bestGroupIndex !== -1) {
          groups[bestGroupIndex] = groups[bestGroupIndex].concat(orphan);
        } else {
          groups.push(orphan);
        }
      });
    }

    if (!changed) {
      break;
    }
  }
}

/** Each returned seed is whichever remaining row is farthest from every
    seed already chosen (farthest-point sampling) — spreads initial
    centroids across the whole area instead of letting them land close
    together by chance. */
function downtradeFarthestPointSeeds(rows, k) {
  var seeds = [rows[0]];
  while (seeds.length < k) {
    var bestRow = null;
    var bestMinDistance = -1;
    rows.forEach(function (row) {
      if (seeds.indexOf(row) !== -1) {
        return;
      }
      var minDistanceToSeeds = Infinity;
      seeds.forEach(function (seed) {
        var distance = haversineDistanceKm(seed.Latitude, seed.Longitude, row.Latitude, row.Longitude);
        if (distance < minDistanceToSeeds) {
          minDistanceToSeeds = distance;
        }
      });
      if (minDistanceToSeeds > bestMinDistance) {
        bestMinDistance = minDistanceToSeeds;
        bestRow = row;
      }
    });
    seeds.push(bestRow);
  }
  return seeds;
}

/**
 * Drains every over-target group's surplus into its geographic
 * neighbors (nearest centroid first) until every group's `getWeight` sum
 * is as close as possible to the shared target without exceeding
 * `maxWeightPerGroup` or pushing any group's radius past `radiusGate`.
 * Mutates `groups` in place.
 *
 * Each candidate move is checked by BOTH sides' own deviation from
 * target, not just distance — a move only happens if it actually
 * narrows the DONOR's own gap to target, and doesn't push the RECEIVER
 * past roughly twice as far above target as it started below it. Without
 * those two checks, a dense area that genuinely needs several small,
 * mutually close-together groups can start trading the same handful of
 * boundary stores back and forth across many passes (donor A gives its
 * closest-to-B store to B; a later pass makes B a donor to C; a later
 * one makes C a donor back toward A's territory...), which unravels the
 * clean convex regions Lloyd's algorithm produced into the fine-grained,
 * speckled mix of colors several small, mutually adjacent groups can end
 * up with on the map. Capping how much any single move is allowed to
 * move the needle on either side is what stops that drift from
 * compounding pass after pass. Same two checks as
 * js/sectorization.js's rebalanceGroupsByWeight.
 */
function downtradeBalanceVoronoiGroups(groups, getWeight, maxWeightPerGroup, radiusGate) {
  if (groups.length <= 1) {
    return;
  }

  var maxGate = maxWeightPerGroup || Infinity;
  var totalWeight = downtradeSumWeight([].concat.apply([], groups), getWeight);
  var target = Math.min(maxGate, totalWeight / groups.length);

  function flow(a, b, centroids) {
    var changed = false;
    while (downtradeSumWeight(groups[a], getWeight) > target && downtradeSumWeight(groups[b], getWeight) < target && groups[a].length > 1) {
      var bCentroid = centroids[b];
      var candidateOrder = groups[a]
        .map(function (row, index) { return index; })
        .sort(function (x, y) {
          return haversineDistanceKm(bCentroid.lat, bCentroid.lon, groups[a][x].Latitude, groups[a][x].Longitude) -
                 haversineDistanceKm(bCentroid.lat, bCentroid.lon, groups[a][y].Latitude, groups[a][y].Longitude);
        });

      var fromWeight = downtradeSumWeight(groups[a], getWeight);
      var toWeight = downtradeSumWeight(groups[b], getWeight);
      var bestIndex = -1;
      var candidate = null;

      for (var ci = 0; ci < candidateOrder.length; ci++) {
        var idx = candidateOrder[ci];
        var tryCandidate = groups[a][idx];

        if (downtradeSumWeight(groups[b], getWeight) + getWeight(tryCandidate) > maxGate) {
          continue;
        }
        if (downtradeComputeGroupRadiusKm(groups[b].concat([tryCandidate])) > radiusGate) {
          continue;
        }

        var newFromWeight = fromWeight - getWeight(tryCandidate);
        if (Math.abs(newFromWeight - target) >= Math.abs(fromWeight - target)) {
          continue;
        }
        var toDeficit = target - toWeight;
        var newToWeight = toWeight + getWeight(tryCandidate);
        if (newToWeight - target > toDeficit * 2) {
          continue;
        }

        bestIndex = idx;
        candidate = tryCandidate;
        break;
      }

      if (candidate === null) {
        break;
      }

      groups[a].splice(bestIndex, 1);
      groups[b].push(candidate);
      changed = true;
      centroids[a] = downtradeComputeCentroid(groups[a]);
      centroids[b] = downtradeComputeCentroid(groups[b]);
    }
    return changed;
  }

  for (var pass = 0; pass < 50; pass++) {
    var centroids = groups.map(downtradeComputeCentroid);
    var changedThisPass = false;

    var overOrder = groups
      .map(function (group, index) { return index; })
      .filter(function (index) { return downtradeSumWeight(groups[index], getWeight) > target && groups[index].length > 1; })
      .sort(function (x, y) { return downtradeSumWeight(groups[y], getWeight) - downtradeSumWeight(groups[x], getWeight); });

    overOrder.forEach(function (a) {
      if (downtradeSumWeight(groups[a], getWeight) <= target) {
        return;
      }

      var neighborOrder = groups
        .map(function (group, index) { return index; })
        .filter(function (index) { return index !== a; })
        .sort(function (x, y) {
          return haversineDistanceKm(centroids[a].lat, centroids[a].lon, centroids[x].lat, centroids[x].lon) -
                 haversineDistanceKm(centroids[a].lat, centroids[a].lon, centroids[y].lat, centroids[y].lon);
        });

      for (var ni = 0; ni < neighborOrder.length; ni++) {
        if (downtradeSumWeight(groups[a], getWeight) <= target) {
          break;
        }
        var b = neighborOrder[ni];
        if (downtradeSumWeight(groups[b], getWeight) >= target) {
          continue;
        }
        if (flow(a, b, centroids)) {
          changedThisPass = true;
        }
      }
    });

    if (!changedThisPass) {
      break;
    }
  }
}

function downtradeComputeCentroid(rows) {
  var sumLat = 0;
  var sumLon = 0;
  rows.forEach(function (row) {
    sumLat += row.Latitude;
    sumLon += row.Longitude;
  });
  return { lat: sumLat / rows.length, lon: sumLon / rows.length };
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

/** Max distance from the group's own centroid to any of its members, in km. */
function downtradeComputeGroupRadiusKm(rows) {
  if (rows.length === 0) {
    return 0;
  }
  var centroid = downtradeComputeCentroid(rows);
  var maxDistance = 0;
  rows.forEach(function (row) {
    var distance = haversineDistanceKm(centroid.lat, centroid.lon, row.Latitude, row.Longitude);
    if (distance > maxDistance) {
      maxDistance = distance;
    }
  });
  return downtradeRound1(maxDistance);
}

function downtradeMostCommonUf(rows) {
  var counts = {};
  rows.forEach(function (row) {
    var uf = row["UF"];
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
