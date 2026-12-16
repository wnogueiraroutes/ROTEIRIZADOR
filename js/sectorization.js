/* =========================================================
   EVER Routing System - Sectorization engine
   Groups nearby stores into sectors, respecting a weekly
   workload target and a maximum radius, following the
   priority order: Full Time VT -> Part Time VT ->
   Full Time Motorizado -> Sem Setor.

   This is a greedy nearest-neighbor heuristic (not a
   mathematically optimal solver): it builds one cluster at a
   time, always growing it towards the closest still-reachable
   store, and only accepts the cluster once it hits the minimum
   workload. It gives good, fast, "good enough" territories,
   and can be manually adjusted afterwards on the map.
   ========================================================= */

var UNASSIGNED_PIN_COLOR = "#515151";

/* Quanto um setor pode passar da carga máxima para encaixar uma loja. */
var MARGEM_ENCAIXE = 0.05;

/**
 * Divisão de uma seleção em `quantidade` setores. Cada um fica em torno de
 * total ÷ quantidade e nunca passa da carga máxima + 5%; só passa quando foram
 * pedidos menos setores do que o total exige. O que ficar abaixo da carga
 * mínima é encaixado nos vizinhos que tiverem espaço.
 */
function dividirSelecao(rows, quantidade, params) {
  var total = rows.reduce(function (soma, row) { return soma + computeWeeklyHours(row); }, 0);
  var teto = Math.max(params.maxFullTime, total / quantidade) * (1 + MARGEM_ENCAIXE);
  var opcoes = {
    quantidade: quantidade,
    peso: computeWeeklyHours,
    posicao: function (row) { return { lat: row.LATITUDE, lon: row.LONGITUDE }; },
    regiao: function (row) { return chaveMesorregiao(row.UF, row.CIDADE); },
    raioKm: params.radiusMotorizado,
    pesoMax: teto,
    pesoMinimo: params.minHours
  };

  var cheios = [];
  var pequenos = [];
  formarBlocos(rows, opcoes).forEach(function (bloco) {
    var horas = bloco.reduce(function (soma, row) { return soma + computeWeeklyHours(row); }, 0);
    (horas >= params.minHours ? cheios : pequenos).push(bloco);
  });

  var soltas = [];
  pequenos.forEach(function (bloco) { soltas = soltas.concat(bloco); });
  var fora = cheios.length ? absorverSobras(cheios, soltas, opcoes) : soltas;

  /* O que não coube em nenhum vizinho continua nos grupos de origem. */
  pequenos.forEach(function (bloco) {
    var resto = bloco.filter(function (row) { return fora.indexOf(row) !== -1; });
    if (resto.length) {
      cheios.push(resto);
    }
  });

  return { grupos: cheios, teto: teto };
}

/* Sector color palette, built from the set of colors given by the
   business (red, blue, orange, green, yellow, purple, brown, pink
   families), but reordered by interleaving one color from each family
   at a time instead of listing each family back-to-back. Sectors are
   handed out colors in array order, and clusters built one after
   another tend to be geographically close, so this spacing keeps
   consecutive sectors visually distinct on the map instead of
   producing several near-identical greens (or reds, etc.) in a row.

   CONTRAST CONSTRAINT: the basemap is CARTO Positron, which is nearly
   white, and renderMapPins() draws each pin with the stroke set to the
   SAME color as the fill — so any color whose tone leans toward light
   gray (pale, low-contrast pastels and tints — a light sky blue, a light
   pink, a peach, a mint green, lavender, etc.) has no outline to hold it
   together and just reads as a faint smudge, barely visible against the
   near-white tiles. Every entry here has to read as a solid dot against
   near-white, so these never belong in this list — keep new colors
   saturated and mid-to-dark instead. "#E6E6FA" (lavender), "#87CEEB"
   (sky blue), "#FFB6C1" (light pink), "#FFCBA4" (peach) and "#98FF98"
   (mint green) were all removed for exactly this reason, each replaced
   by a deeper, equally-saturated tone from the same color family so the
   family cadence below is unchanged. */
var SECTOR_COLORS = [
  "#FF2400", "#4169E1", "#FFA500", "#50C878", "#FFD700", "#8F00FF", "#7B3F00", "#FF1493",
  "#960018", "#0288D1", "#CC5500", "#32CD32", "#E1AD01", "#6A1B9A", "#4B3621", "#AD1457",
  "#FF4040", "#000080", "#E65100", "#556B2F", "#673147", "#8B4513", "#960674",
  "#800020", "#40E0D0", "#FF7518", "#808000", "#4B0082",
  "#f01f0c", "#005F6A", "#f0ac0c", "#1B5E20", "#140696",
  "#96061c", "#0c50f0", "#23f00c", "#5a0696",
  "#0cf07e",
  /* Added for Positron contrast: saturated, mid-to-dark tones that also
     fill the gaps the original set left — dark cyan, forest green and a
     dark yellow, families that were previously only present as light
     tints. Same family cadence as the rows above. */
  "#D84315", "#1565C0", "#00838F", "#2E7D32", "#827717", "#C2185B", "#00BFA5"
];

function isFilled(value) {
  return value !== null && value !== undefined && value !== "";
}

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

/** Great-circle distance between two coordinates, in kilometers. */
function haversineDistanceKm(lat1, lon1, lat2, lon2) {
  var earthRadiusKm = 6371;
  var dLat = toRadians(lat2 - lat1);
  var dLon = toRadians(lon2 - lon1);
  var a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
}

/** Weekly hours a store demands: FREQUENCIA x (TEMPO VISITA + DESLOCAMENTO). */
function computeWeeklyHours(row) {
  var frequencia = row.FREQUENCIA || 0;
  var tempoVisita = row["TEMPO VISITA"] || 0;
  var deslocamento = row.DESLOCAMENTO || 0;
  return frequencia * (tempoVisita + deslocamento);
}

/** Weekly visit-only hours (excludes travel time). */
function computeVisitHours(row) {
  var frequencia = row.FREQUENCIA || 0;
  var tempoVisita = row["TEMPO VISITA"] || 0;
  return frequencia * tempoVisita;
}

function computeCentroid(rows, indices) {
  var sumLat = 0;
  var sumLon = 0;
  indices.forEach(function (index) {
    sumLat += rows[index].LATITUDE;
    sumLon += rows[index].LONGITUDE;
  });
  return { lat: sumLat / indices.length, lon: sumLon / indices.length };
}

function computeClusterRadiusKm(rows, indices) {
  var centroid = computeCentroid(rows, indices);
  var maxDistance = 0;
  indices.forEach(function (index) {
    var row = rows[index];
    var distance = haversineDistanceKm(centroid.lat, centroid.lon, row.LATITUDE, row.LONGITUDE);
    if (distance > maxDistance) {
      maxDistance = distance;
    }
  });
  return maxDistance;
}

/** Distance from `candidateRow` to whichever member of `memberRows` is closest to it. */
function computeNearestMemberDistanceKm(memberRows, candidateRow) {
  var nearest = Infinity;
  memberRows.forEach(function (memberRow) {
    var distance = haversineDistanceKm(memberRow.LATITUDE, memberRow.LONGITUDE, candidateRow.LATITUDE, candidateRow.LONGITUDE);
    if (distance < nearest) {
      nearest = distance;
    }
  });
  return nearest;
}

/**
 * Groups row INDICES by "same physical PDV receiving more than one
 * service line": same CNPJ, same "NOME PDV" and same coordinates. Each
 * such group represents one store that more than one promoter attends
 * (one row per line), and the business rule is that no two rows in the
 * same group may ever land in the same sector — each line needs a
 * different sector/collaborator, or the store would just be double-
 * covered by the same person's route instead of by two different
 * people. Only returns groups with 2+ members; a row with no match is
 * left out entirely (nothing to separate it from). Coordinates are
 * rounded to ~1cm (7 decimal places) before comparing, so two imports
 * of the same address don't fail to match over harmless float noise.
 */
function findDuplicateStoreGroups(rows) {
  var byKey = {};
  rows.forEach(function (row, index) {
    if (!isFilled(row.CNPJ) || !isFilled(row["NOME PDV"]) || !isFilled(row.LATITUDE) || !isFilled(row.LONGITUDE)) {
      return;
    }
    var key = row.CNPJ + "|" + row["NOME PDV"] + "|" + row.LATITUDE.toFixed(7) + "|" + row.LONGITUDE.toFixed(7);
    if (!byKey[key]) {
      byKey[key] = [];
    }
    byKey[key].push(index);
  });

  var groups = [];
  Object.keys(byKey).forEach(function (key) {
    if (byKey[key].length > 1) {
      groups.push(byKey[key]);
    }
  });
  return groups;
}

/**
 * Builds exactly `groupCount` geographically compact groups out of
 * `items` (groupCount <= items.length) via recursive weighted
 * bisection — the same rationale Roteirização Vendas' own Setorização
 * uses (growBalancedSectors there), ported here for the map's
 * "Dividir" tool so both follow one proximity rationale:
 *
 * 1. Splits `items` in two along whichever axis (latitude or
 *    longitude) has the widest spread, almost always at the weighted
 *    median — the point where each side carries about half the total
 *    weight — so the split stays balanced instead of arbitrarily
 *    peeling off a sliver. The ONLY exception is a gap between
 *    consecutive sorted items that is BOTH a clear outlier versus this
 *    selection's own typical spacing AND already as large as
 *    maxRadiusKm on its own — e.g. one store 400km from the rest of
 *    the selection; cutting exactly at that gap keeps it from being
 *    folded into a group just to hit the target weight, which would
 *    drag that group's whole footprint out to match it.
 * 2. Divides `groupCount` between the two sides IN PROPORTION TO EACH
 *    SIDE'S TOTAL WEIGHT (not its item count) — a heavy pocket gets
 *    roughly its fair share of groups out of the same shared budget.
 *    Since an integer group count can't always match that ratio
 *    exactly, both the floor and the ceiling of the ideal split are
 *    tried and whichever leaves the WORSE-OFF side closer to the
 *    shared per-group target wins — plain rounding can otherwise
 *    "lock in" a side with too few groups for how much weight it
 *    carries, which is exactly what used to produce one 10h sector
 *    right next to another at 80h+: that side bottoms out at 1 group
 *    (see step 3) and is never revisited, so a bad rounding here was
 *    final.
 * 3. Recurses on each side with its own share of groupCount, until a
 *    side is down to 1 group, which stops and keeps everything it was
 *    given as a single group.
 *
 * Requiring BOTH gap tests together (not either alone) is what tells
 * a real geographic boundary apart from "the largest of a handful of
 * randomly spaced gaps" — which is frequently 2-3x the average purely
 * by chance once the sample is modest in size. Trusting either test
 * alone used to misfire on an ordinary, continuous selection, forcing
 * a cut at an essentially random point with no regard for weight.
 *
 * Guarantees exactly `groupCount` non-empty groups for ANY groupCount
 * the caller asks for (1..items.length) — "Dividir" is never limited
 * to some "ideal" count derived from the selection; only "Divisão
 * exata" computes its own fixed count, from hours ÷ teto. Used by the
 * map's "Dividir" tool.
 *
 * This recursive split only ever optimizes balance WITHIN one split at
 * a time, independently on each side — it has no way to notice that a
 * sibling several splits away ended up heavy. On a big selection
 * divided into many groups (a whole metro region into a dozen-plus
 * sectors), that per-split rounding compounds into real residual
 * imbalance (two ~58h sectors next to several ~37h ones, even though
 * every individual split along the way looked reasonable). The public
 * growProximityGroups wrapper below runs this, then a global rebalance
 * pass (rebalanceGroupsByWeight) across the finished groups to catch
 * exactly that.
 */
function growProximityGroupsSplit(items, groupCount, getWeight, maxRadiusKm) {
  if (groupCount <= 1 || items.length <= 1) {
    return [items.slice()];
  }
  if (groupCount >= items.length) {
    return items.map(function (item) {
      return [item];
    });
  }

  var radiusGate = maxRadiusKm || Infinity;
  var axis = pickWidestAxis(items);
  var sorted = items.slice().sort(function (a, b) {
    return a[axis] - b[axis];
  });

  var totalWeight = sumWeight(sorted, getWeight);

  var gapsKm = [];
  var largestGap = -1;
  var largestGapIndex = 1;
  for (var i = 1; i < sorted.length; i++) {
    var gapKm = haversineDistanceKm(sorted[i - 1].LATITUDE, sorted[i - 1].LONGITUDE, sorted[i].LATITUDE, sorted[i].LONGITUDE);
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

  var target = totalWeight / groupCount;

  /* For one candidate cut point, the best achievable balance: integer
     group counts can't always match the weight ratio exactly, so both
     the floor and the ceiling of the ideal (weight-proportional) split
     are tried and whichever leaves the WORSE-OFF side closer to the
     shared per-group target wins — plain rounding can otherwise "lock
     in" a side with too few groups for how much weight it carries,
     which is exactly what used to produce one 10h sector right next to
     another at 80h+: that side bottoms out at 1 group and is never
     revisited, so a bad rounding here was final. */
  function evaluateCut(splitIndex) {
    var leftN = splitIndex;
    var rightN = sorted.length - splitIndex;
    var leftWeight = cumulativeWeights[splitIndex - 1];
    var rightWeight = totalWeight - leftWeight;

    var minLeftCount = Math.max(1, groupCount - rightN);
    var maxLeftCount = Math.min(groupCount - 1, leftN);
    var idealLeftCount = totalWeight > 0 ? groupCount * (leftWeight / totalWeight) : groupCount / 2;

    var best = null;
    [Math.floor(idealLeftCount), Math.ceil(idealLeftCount)].forEach(function (candidate) {
      var clamped = Math.min(Math.max(candidate, minLeftCount), maxLeftCount);
      var rightCount = groupCount - clamped;
      var score = Math.max(Math.abs(leftWeight / clamped - target), Math.abs(rightWeight / rightCount - target));
      if (!best || score < best.score) {
        best = { splitIndex: splitIndex, leftCount: clamped, rightCount: rightCount, score: score };
      }
    });
    return best;
  }

  var best;
  if (largestGap >= radiusGate && largestGap > averageGap * 3) {
    /* A real geographic boundary: cut exactly there, regardless of how
       lopsided the two sides are, so an isolated outlier never gets
       folded into a group just to hit its target weight. */
    best = evaluateCut(largestGapIndex);
  } else {
    /* Otherwise balance drives the cut: the weighted median is the
       natural starting point, but it isn't always the best achievable
       integer split once group counts have to be whole numbers, so a
       small window of nearby cut points is tried too and whichever
       scores best overall wins. */
    var medianIndex = 1;
    for (var m = 1; m < sorted.length; m++) {
      if (cumulativeWeights[m - 1] >= totalWeight / 2) {
        medianIndex = m;
        break;
      }
    }

    var windowRadius = Math.min(3, Math.floor(sorted.length / 4));
    for (var w = -windowRadius; w <= windowRadius; w++) {
      var candidateIndex = medianIndex + w;
      if (candidateIndex < 1 || candidateIndex > sorted.length - 1) {
        continue;
      }
      var candidateBest = evaluateCut(candidateIndex);
      if (!best || candidateBest.score < best.score) {
        best = candidateBest;
      }
    }
  }

  var leftItems = sorted.slice(0, best.splitIndex);
  var rightItems = sorted.slice(best.splitIndex);

  return growProximityGroupsSplit(leftItems, best.leftCount, getWeight, maxRadiusKm).concat(
    growProximityGroupsSplit(rightItems, best.rightCount, getWeight, maxRadiusKm)
  );
}

/**
 * Drains every over-target group's surplus into its geographic
 * neighbors until every group is as close to the shared target as
 * possible without crossing any one group's own radius limit — a
 * global post-pass over growProximityGroupsSplit's recursive result,
 * which only balances WITHIN one split at a time and can leave real
 * residual imbalance once many splits compound (e.g. a 41h sector
 * sitting right next to a 63,9h one, with several ~39h sectors
 * further down the same area).
 *
 * Each pass, every group still above target tries to give stores away
 * to its OWN nearest neighbors, nearest first — but NOT only the
 * single closest one: if that neighbor fills up (the next candidate
 * would push ITS radius past `maxRadiusKm`) before the over-target
 * group reaches target, it moves on and keeps draining into the
 * SECOND-nearest neighbor, then the third, and so on, until either it
 * reaches target or it runs out of neighbors willing to take more.
 * This is what lets one unusually dense group's large surplus spread
 * THIN across several nearby groups (a few stores to each) instead of
 * forcing it all through a single channel — funneling everything into
 * just the nearest neighbor is what used to either stall completely
 * (capped at a modest radius, the first neighbor fills up fast and
 * nothing else is ever tried) or, with the radius opened back up,
 * dump an entire sector's worth of surplus into that one neighbor and
 * inflate its footprint far past what the data's own density called
 * for. Spreading it keeps every individual move local AND lets the
 * group as a whole still reach target.
 *
 * Every candidate move is still checked against `maxRadiusKm` before
 * it's taken, and only kept if it actually narrows the giving group's
 * own distance to target — proximity is never traded away for
 * balance; a store only ever moves to a group it could plausibly be
 * routed from. Repeats whole passes until one makes no change at all,
 * or until `maxPasses` is reached. Mutates `groups` in place.
 */
function rebalanceGroupsByWeight(groups, getWeight, maxRadiusKm, maxPasses) {
  if (groups.length <= 1) {
    return;
  }

  var radiusGate = maxRadiusKm || Infinity;
  var totalWeight = groups.reduce(function (sum, group) {
    return sum + sumWeight(group, getWeight);
  }, 0);
  var target = totalWeight / groups.length;

  function groupCentroid(group) {
    var sumLat = 0;
    var sumLon = 0;
    group.forEach(function (item) {
      sumLat += item.LATITUDE;
      sumLon += item.LONGITUDE;
    });
    return { lat: sumLat / group.length, lon: sumLon / group.length };
  }

  /* Would adding `candidate` push ANY member of `group` (candidate
     included) beyond radiusGate from the resulting group's own
     (recomputed) centroid? */
  function wouldExceedRadius(group, candidate) {
    var combined = group.concat([candidate]);
    var centroid = groupCentroid(combined);
    return combined.some(function (item) {
      return haversineDistanceKm(item.LATITUDE, item.LONGITUDE, centroid.lat, centroid.lon) > radiusGate;
    });
  }

  /* Moves single stores out of `fromGroup` into `toGroup` for as long
     as fromGroup is still above target AND toGroup is still below
     target AND a viable candidate exists. At each step, candidates
     are tried in order of distance to toGroup's own centroid
     (closest first, so a store only ever moves to a group it could
     plausibly be routed from) — but closest isn't automatically
     good enough: a candidate is only taken if it ALSO keeps both
     sides' distance to target from getting worse — narrows
     fromGroup's own deviation, and doesn't push toGroup past roughly
     twice as far above target as it started below it. That receiving-
     side check is what stops a single large store from overshooting a
     nearly-full neighbor far past target in one hop (which, left
     unchecked, let a big store ping-pong forever: shoved into a
     neighbor that overflows from it, shoved right back out next pass,
     net progress zero) while still leaving enough slack for a real
     move to go through — capping it at the exact deficit, with no
     slack at all, blocked almost every realistic transfer, since
     store weights rarely divide evenly into exactly what a neighbor
     is short by. When the single closest candidate doesn't fit either
     check, the next ones are tried before giving up on toGroup
     entirely — a big donor can still often find a smaller, equally-
     local store to give away even when its single closest item is too
     large. Only once NO candidate at all works does the caller move
     on to try fromGroup's next-nearest neighbor instead. */
  function flow(fromGroup, toGroup) {
    var changed = false;
    while (sumWeight(fromGroup, getWeight) > target && sumWeight(toGroup, getWeight) < target && fromGroup.length > 1) {
      var toCentroid = groupCentroid(toGroup);
      var candidateOrder = fromGroup
        .map(function (item, index) { return index; })
        .sort(function (x, y) {
          var dx = haversineDistanceKm(fromGroup[x].LATITUDE, fromGroup[x].LONGITUDE, toCentroid.lat, toCentroid.lon);
          var dy = haversineDistanceKm(fromGroup[y].LATITUDE, fromGroup[y].LONGITUDE, toCentroid.lat, toCentroid.lon);
          return dx - dy;
        });

      var fromWeight = sumWeight(fromGroup, getWeight);
      var toWeight = sumWeight(toGroup, getWeight);
      var bestIndex = -1;
      var candidate = null;
      for (var ci = 0; ci < candidateOrder.length; ci++) {
        var tryCandidate = fromGroup[candidateOrder[ci]];
        if (wouldExceedRadius(toGroup, tryCandidate)) {
          continue;
        }
        var newFromWeight = fromWeight - getWeight(tryCandidate);
        if (Math.abs(newFromWeight - target) >= Math.abs(fromWeight - target)) {
          continue;
        }
        /* toWeight < target is guaranteed by the while-loop condition,
           so this deficit is always positive: it's how far below
           target toGroup started. Capping the overshoot at that same
           amount means toGroup can end up as far ABOVE target as it
           started BELOW it, but no further — the receiving side's
           deviation from target never gets worse than the giving
           side's was. */
        var toDeficit = target - toWeight;
        var newToWeight = toWeight + getWeight(tryCandidate);
        if (newToWeight - target > toDeficit * 2) {
          continue;
        }
        bestIndex = candidateOrder[ci];
        candidate = tryCandidate;
        break;
      }

      if (candidate === null) {
        break;
      }

      fromGroup.splice(bestIndex, 1);
      toGroup.push(candidate);
      changed = true;
    }
    return changed;
  }

  for (var pass = 0; pass < maxPasses; pass++) {
    var centroids = groups.map(groupCentroid);
    var changedThisPass = false;

    /* Most-over-target groups drain first, so a genuinely oversized
       group gets first claim on its neighbors' remaining room each
       pass, instead of smaller overages using it up first. */
    var overOrder = groups
      .map(function (group, index) { return index; })
      .filter(function (index) { return sumWeight(groups[index], getWeight) > target && groups[index].length > 1; })
      .sort(function (x, y) {
        return sumWeight(groups[y], getWeight) - sumWeight(groups[x], getWeight);
      });

    overOrder.forEach(function (a) {
      if (sumWeight(groups[a], getWeight) <= target) {
        return;
      }

      var neighborOrder = groups
        .map(function (group, index) { return index; })
        .filter(function (index) { return index !== a; })
        .sort(function (x, y) {
          var dx = haversineDistanceKm(centroids[a].lat, centroids[a].lon, centroids[x].lat, centroids[x].lon);
          var dy = haversineDistanceKm(centroids[a].lat, centroids[a].lon, centroids[y].lat, centroids[y].lon);
          return dx - dy;
        });

      for (var ni = 0; ni < neighborOrder.length; ni++) {
        if (sumWeight(groups[a], getWeight) <= target) {
          break;
        }
        var b = neighborOrder[ni];
        if (sumWeight(groups[b], getWeight) >= target) {
          continue;
        }
        if (flow(groups[a], groups[b])) {
          changedThisPass = true;
          centroids[a] = groupCentroid(groups[a]);
          centroids[b] = groupCentroid(groups[b]);
        }
      }
    });

    if (!changedThisPass) {
      break;
    }
  }
}

/**
 * Public entry point for the map's "Dividir" tool: growProximityGroupsSplit
 * builds the initial geographically compact split, then
 * rebalanceGroupsByWeight squeezes out whatever residual hour imbalance
 * that recursive process left behind (see both functions' own doc
 * comments for why each step alone isn't enough).
 *
 * The rebalance pass is handed the same `maxRadiusKm` the split itself
 * used — the sidebar's own "never straddle two different cities" limit
 * — rather than some artificially tighter cap. That limit IS the real
 * proximity constraint the user configured; rebalancing is allowed to
 * use as much of it as it genuinely needs to reach a fair split. What
 * used to force a tighter cap here was a single-neighbor rebalance
 * that could only dump a whole group's surplus into one fixed
 * neighbor, inflating that one neighbor's footprint far past what the
 * data's own density called for. rebalanceGroupsByWeight now spreads
 * surplus thinly across AS MANY nearby neighbors as it takes (nearest
 * first, moving on once one fills up) and stops giving to any one
 * neighbor the moment that neighbor itself reaches target — so letting
 * it see the full configured radius no longer means one sector balloons
 * to fill it; it means the excess has room to actually find a home.
 */
function growProximityGroups(items, groupCount, getWeight, maxRadiusKm) {
  var groups = growProximityGroupsSplit(items, groupCount, getWeight, maxRadiusKm);

  if (groups.length > 1) {
    rebalanceGroupsByWeight(groups, getWeight, maxRadiusKm, 300);
  }

  return groups;
}

/** Whichever of latitude/longitude has the widest spread across `items`. */
function pickWidestAxis(items) {
  var minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  items.forEach(function (item) {
    if (item.LATITUDE < minLat) minLat = item.LATITUDE;
    if (item.LATITUDE > maxLat) maxLat = item.LATITUDE;
    if (item.LONGITUDE < minLon) minLon = item.LONGITUDE;
    if (item.LONGITUDE > maxLon) maxLon = item.LONGITUDE;
  });
  return (maxLat - minLat) >= (maxLon - minLon) ? "LATITUDE" : "LONGITUDE";
}

function sumWeight(items, getWeight) {
  return items.reduce(function (sum, item) { return sum + getWeight(item); }, 0);
}

/**
 * Returns `items` ordered by their position along the selection's dominant
 * spatial axis (PCA on local planar km coordinates, closed-form for a 2x2
 * covariance matrix). Shared by the proportional split above and the
 * exact-hours split below, so both cut the same geographic ordering.
 */
function sortItemsAlongPrincipalAxis(items) {
  var centroidLat = items.reduce(function (sum, item) { return sum + item.LATITUDE; }, 0) / items.length;
  var centroidLon = items.reduce(function (sum, item) { return sum + item.LONGITUDE; }, 0) / items.length;

  var kmPerDegLat = 111.32;
  var kmPerDegLon = 111.32 * Math.cos(toRadians(centroidLat));

  var points = items.map(function (item) {
    return {
      item: item,
      x: (item.LONGITUDE - centroidLon) * kmPerDegLon,
      y: (item.LATITUDE - centroidLat) * kmPerDegLat
    };
  });

  var varX = points.reduce(function (sum, p) { return sum + p.x * p.x; }, 0) / points.length;
  var varY = points.reduce(function (sum, p) { return sum + p.y * p.y; }, 0) / points.length;
  var covXY = points.reduce(function (sum, p) { return sum + p.x * p.y; }, 0) / points.length;

  /* Angle of the principal axis (direction of greatest spread) of the
     2x2 covariance matrix — the same math behind PCA, solved directly
     since a 2x2 symmetric matrix's eigenvectors have a closed form. */
  var angle = 0.5 * Math.atan2(2 * covXY, varX - varY);
  var dirX = Math.cos(angle);
  var dirY = Math.sin(angle);

  points.forEach(function (p) {
    p.projection = p.x * dirX + p.y * dirY;
  });
  points.sort(function (a, b) { return a.projection - b.projection; });

  return points.map(function (p) { return p.item; });
}

/* How far, in hours, a total may sit from a multiple of the cap and still be
   accepted by the exact mode — STRICTLY less than this. Inside the window the
   mode does not refuse: it takes the nearest whole number of sectors and
   rebalances them around total / N instead of around the cap itself (e.g.
   219,9h over 5 sectors targets 43,98h each, not 44). From this distance on it
   refuses, because a bigger gap means the selection really isn't N sectors
   and silently squeezing or stretching them would hide that. */
var EXACT_DIVISION_ACCEPT_HOURS = 0.2;

/* Rounding slack, in hours, used only to JUDGE a finished split: hours are
   shown to one decimal in the UI, so a sector at 44,04h reads as 44,0h and must
   not be flagged as over the cap. Deliberately much tighter than the acceptance
   window above, which is about whether to divide at all. */
var EXACT_DIVISION_DISPLAY_HOURS = 0.05;

/* A remainder below this is float noise (219,99999 for 220), not a real
   adjustment, so it must not make the UI announce a "rebalance". */
var EXACT_DIVISION_NOISE_HOURS = 0.005;

/**
 * Decides whether a selection can be divided into whole sectors of `capHours`.
 * Returns { exact, adjusted, groupCount, remainderHours }:
 *  - exact: totalHours / capHours lands within EXACT_DIVISION_ACCEPT_HOURS of a
 *    whole number >= 1, so the exact split may run
 *  - adjusted: exact, but not perfectly — the per-sector target is total / N
 *    rather than the cap, and the caller should say so
 *  - groupCount: that whole number when exact, otherwise the nearest one
 *  - remainderHours: signed distance from the nearest multiple, so the
 *    caller can say how much is missing or in excess
 */
function resolveExactDivision(totalHours, capHours) {
  if (!(capHours > 0)) {
    return { exact: false, adjusted: false, groupCount: 0, remainderHours: totalHours };
  }
  var groupCount = Math.round(totalHours / capHours);
  /* Rounded to the millihour before comparing: 220,2 - 220 evaluates to
     0.19999999999998863, which would slip under a strict "< 0.2" even though
     the gap is exactly 0,2h and has to be refused. */
  var remainderHours = Math.round((totalHours - groupCount * capHours) * 1000) / 1000;
  var exact = groupCount >= 1 && Math.abs(remainderHours) < EXACT_DIVISION_ACCEPT_HOURS;
  return {
    exact: exact,
    adjusted: exact && Math.abs(remainderHours) >= EXACT_DIVISION_NOISE_HOURS,
    groupCount: groupCount,
    remainderHours: remainderHours
  };
}

/**
 * Splits `items` into `groupCount` geographically contiguous groups whose
 * weights sit as close as possible to totalWeight / groupCount each — the
 * "exact division" mode of the Dividir tool.
 *
 * Why the proportional split above can't do this: it closes a band the first
 * time currentWeight >= target, never asking whether stopping one store EARLIER
 * would land closer. Every band therefore overshoots by up to one store's
 * weight and the error compounds (42 / 50 / 44 / 38 / 46 instead of 44 x 5).
 *
 * Two stages, both keeping bands local to the shared borders so a sector stays
 * drivable:
 *  1. Dynamic programming over the principal-axis ordering picks the cut
 *     points that minimise the sum of squared deviations from the target —
 *     the best possible contiguous partition, not a greedy one.
 *  2. refineBoundaryWeights() trades SUBSETS of stores between neighbouring
 *     bands, near their shared border, sweeping the borders so a surplus or
 *     shortfall flows down the chain until every band sits on the target.
 *
 * Landing on exactly the target is not always possible: store weights are
 * discrete, and partitioning them into equal sums is NP-hard. Measured on
 * regions whose total IS a multiple of the ceiling (weights on a 0,25h grid),
 * stage 2 reaches it in ~97-100% of cases from 30 stores up. With few, large
 * stores it mostly can't: for 15 stores into 5 sectors an exact partition
 * exists, in ANY geography, in only ~14% of cases. The caller reports the real
 * per-group totals instead of claiming a precision it didn't reach.
 *
 * Guarantees exactly `groupCount` non-empty groups (caller checks
 * items.length >= groupCount).
 */
function growExactWeightGroups(items, groupCount, getWeight) {
  if (groupCount <= 1 || items.length === 0) {
    return [items.slice()];
  }

  /* Each store is wrapped once with its axis position and weight. The
     refinement below re-sorts bands and re-sums weights thousands of times,
     and doing that through getWeight / indexOf on the raw rows would make it
     quadratic on large selections; the wrapper makes both a property read. */
  var entries = sortItemsAlongPrincipalAxis(items).map(function (item, index) {
    return { item: item, rank: index, weight: getWeight(item) };
  });
  var count = entries.length;

  /* prefix[i] = total weight of the first i stores in axis order, so the
     weight of any contiguous run is two lookups. */
  var prefix = [0];
  for (var p = 0; p < count; p++) {
    prefix.push(prefix[p] + entries[p].weight);
  }
  var target = prefix[count] / groupCount;

  /* cost[k][i]: best sum of squared deviations splitting the first i stores
     into k bands. cut[k][i]: where band k starts in that best split. */
  var cost = [];
  var cut = [];
  for (var k = 0; k <= groupCount; k++) {
    cost.push([]);
    cut.push([]);
    for (var i = 0; i <= count; i++) {
      cost[k].push(Infinity);
      cut[k].push(0);
    }
  }
  cost[0][0] = 0;

  for (var band = 1; band <= groupCount; band++) {
    /* Band `band` needs at least `band` stores in front of it and leaves at
       least (groupCount - band) behind, so every band stays non-empty. */
    for (var end = band; end <= count - (groupCount - band); end++) {
      for (var start = band - 1; start < end; start++) {
        if (cost[band - 1][start] === Infinity) {
          continue;
        }
        var deviation = prefix[end] - prefix[start] - target;
        var candidate = cost[band - 1][start] + deviation * deviation;
        if (candidate < cost[band][end]) {
          cost[band][end] = candidate;
          cut[band][end] = start;
        }
      }
    }
  }

  var groups = [];
  var boundary = count;
  for (var b = groupCount; b >= 1; b--) {
    var from = cut[b][boundary];
    groups.unshift(entries.slice(from, boundary));
    boundary = from;
  }

  refineBoundaryWeights(groups, target);

  return groups.map(function (group) {
    return group.map(function (entry) { return entry.item; });
  });
}

/* Border-window sizes tried by the refinement, smallest first. A window of W
   stores per side means 2^W subsets per side; exchangeAcrossBorder() matches
   them by sorting + binary search (2^W log 2^W), so these stay affordable, but
   the cost still doubles per store — the wider ones only run when the cheaper
   ones left the split short of exact. */
var EXACT_REFINE_WINDOWS = [6, 11, 14];

/* Safety cap on improvement passes per window size. Every accepted exchange
   strictly lowers the total squared deviation, so it would terminate anyway;
   this just bounds the worst case. */
var EXACT_REFINE_MAX_PASSES = 40;

/* Total squared deviation below which a split counts as already exact (float
   noise on weights that sit on a 0,25h grid is ~1e-14). */
var EXACT_REFINE_DONE = 1e-6;

/**
 * Stage 2 of growExactWeightGroups. `groups` are arrays of entries
 * { item, rank, weight } in axis order; they are modified in place.
 *
 * At each border between neighbouring bands it looks at the last W stores of
 * the earlier one and the first W of the later one, and tries EVERY way of
 * trading a subset of the first for a subset of the second (k stores for m
 * stores, not just 1 for 1).
 *
 * The objective matters as much as the move set. Borders are swept in
 * sequence and each one pushes ONE band onto `target` — left to right it fixes
 * the earlier band and lets the remainder flow into the next, then right to
 * left the mirror image. An earlier version balanced each PAIR against each
 * other instead (both at pairTotal / 2), and that deadlocks: with deviations
 * +0,5 / -0,25 / -0,25 the first pair settles at +0,25 / 0, the second pair
 * then sees only a tie, and it stops short of 0 / 0 / 0 because the surplus
 * has to travel THROUGH the middle band, which no single-pair move expresses.
 * Fixing one band per border makes that flow explicit.
 *
 * Sweeps can transiently worsen a band that is about to be fixed at the next
 * border, so the best configuration seen is snapshotted and restored at the
 * end; the result is never worse than the DP's own split.
 *
 * Only stores nearest the shared border are candidates, so a trade moves
 * stores that were already neighbours — it can't drag one across the city the
 * way an unconstrained search would, which is what keeps bands drivable. Bands
 * are re-sorted by axis rank after each trade so the next border's window is
 * again its true edge. Each band always keeps at least one store.
 */
function refineBoundaryWeights(groups, target) {
  function totalDeviation() {
    return groups.reduce(function (sum, group) {
      var weight = group.reduce(function (acc, entry) { return acc + entry.weight; }, 0);
      return sum + (weight - target) * (weight - target);
    }, 0);
  }

  function snapshot() {
    return groups.map(function (group) { return group.slice(); });
  }

  function bandWeight(group) {
    return group.reduce(function (acc, entry) { return acc + entry.weight; }, 0);
  }

  var lastBorder = groups.length - 2;
  var best = snapshot();
  var bestDeviation = totalDeviation();

  function keepIfBetter() {
    var deviation = totalDeviation();
    if (deviation < bestDeviation - 1e-9) {
      best = snapshot();
      bestDeviation = deviation;
      return true;
    }
    return false;
  }

  for (var w = 0; w < EXACT_REFINE_WINDOWS.length && bestDeviation >= EXACT_REFINE_DONE; w++) {
    for (var pass = 0; pass < EXACT_REFINE_MAX_PASSES && bestDeviation >= EXACT_REFINE_DONE; pass++) {
      var improvedThisPass = false;

      /* Left to right: bring the earlier band of each border onto the target.
         The last border has no "next" band to hand the remainder to, so it
         balances the final pair against each other instead. */
      for (var g = 0; g <= lastBorder; g++) {
        var aimLeft = g === lastBorder
          ? (bandWeight(groups[g]) + bandWeight(groups[g + 1])) / 2
          : target;
        exchangeAcrossBorder(groups, g, EXACT_REFINE_WINDOWS[w], aimLeft);
      }
      if (keepIfBetter()) {
        improvedThisPass = true;
      }

      /* Right to left: the mirror image, bringing the LATER band onto target. */
      for (var r = lastBorder; r >= 0; r--) {
        var pairWeight = bandWeight(groups[r]) + bandWeight(groups[r + 1]);
        var aimLeftForRight = r === 0 ? pairWeight / 2 : pairWeight - target;
        exchangeAcrossBorder(groups, r, EXACT_REFINE_WINDOWS[w], aimLeftForRight);
      }
      if (keepIfBetter()) {
        improvedThisPass = true;
      }

      if (!improvedThisPass) {
        break;
      }
    }
  }

  /* Hand back the best configuration seen, in place. */
  for (var index = 0; index < groups.length; index++) {
    groups[index] = best[index];
  }
}

/**
 * One border of refineBoundaryWeights: finds the subset-for-subset trade
 * between groups[g] and groups[g + 1] that leaves the EARLIER band closest to
 * `aimLeftWeight`, and applies it. The later band simply takes whatever is
 * left, which is how a surplus or shortfall flows down the chain of bands.
 * Returns whether it changed anything. Ties between equally good trades go to
 * the one that moves fewer stores, so a band that is already on its aim is
 * never shuffled for nothing.
 */
function exchangeAcrossBorder(groups, g, windowSize, aimLeftWeight) {
  var left = groups[g];
  var right = groups[g + 1];

  /* A window never covers a whole band: at least one store stays put on each
     side, so no trade can empty a band and no length bookkeeping is needed. */
  var leftSize = Math.max(0, Math.min(windowSize, left.length - 1));
  var rightSize = Math.max(0, Math.min(windowSize, right.length - 1));
  if (leftSize < 1 && rightSize < 1) {
    return false;
  }

  var leftFrom = left.length - leftSize;
  var leftWindow = left.slice(leftFrom);
  var rightWindow = right.slice(0, rightSize);

  var leftSubsets = buildSubsetTable(leftWindow);
  var rightSubsets = buildSubsetTable(rightWindow);

  /* Right-side subsets collapsed to one entry per distinct total (keeping the
     one that moves fewest stores) and sorted, so "which right subset balances
     this left subset best" is a binary search instead of a scan. This is the
     meet-in-the-middle step: 2^W log 2^W work instead of 4^W for trying every
     pair, which is what makes windows of 14 stores per side affordable. */
  var byTotal = {};
  for (var rm = 0; rm < rightSubsets.sums.length; rm++) {
    var key = Math.round(rightSubsets.sums[rm] * 1e6);
    var existing = byTotal[key];
    if (!existing || rightSubsets.counts[rm] < existing.count) {
      byTotal[key] = { sum: rightSubsets.sums[rm], count: rightSubsets.counts[rm], mask: rm };
    }
  }
  var rightOptions = Object.keys(byTotal).map(function (totalKey) { return byTotal[totalKey]; });
  rightOptions.sort(function (a, b) { return a.sum - b.sum; });

  var leftWeight = left.reduce(function (acc, entry) { return acc + entry.weight; }, 0);

  function sideCost(newLeftWeight) {
    return (newLeftWeight - aimLeftWeight) * (newLeftWeight - aimLeftWeight);
  }

  var startCost = sideCost(leftWeight);
  var bestCost = startCost;
  var bestLeftMask = 0;
  var bestRightMask = 0;
  var bestMoved = Infinity;

  function consider(leftMask, option) {
    if (leftMask === 0 && option.mask === 0) {
      return;
    }
    var cost = sideCost(leftWeight - leftSubsets.sums[leftMask] + option.sum);
    var moved = leftSubsets.counts[leftMask] + option.count;
    var strictlyBetter = cost < bestCost - 1e-9;
    var sameButSmaller = Math.abs(cost - bestCost) <= 1e-9 && bestCost < startCost - 1e-9 && moved < bestMoved;
    if (strictlyBetter || sameButSmaller) {
      bestCost = cost;
      bestLeftMask = leftMask;
      bestRightMask = option.mask;
      bestMoved = moved;
    }
  }

  /* After the trade the earlier band weighs leftWeight - leftSubsetSum +
     rightSubsetSum, so for each left subset the ideal right subset is the one
     whose total lands closest to wanted = aimLeftWeight - leftWeight +
     leftSubsetSum. The cost is convex in that total, so the nearest option on
     each side of the insertion point is enough. */
  for (var lm = 0; lm < leftSubsets.sums.length; lm++) {
    var wanted = aimLeftWeight - leftWeight + leftSubsets.sums[lm];

    var low = 0;
    var high = rightOptions.length;
    while (low < high) {
      var mid = (low + high) >> 1;
      if (rightOptions[mid].sum < wanted) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }

    if (low < rightOptions.length) {
      consider(lm, rightOptions[low]);
    }
    if (low > 0) {
      consider(lm, rightOptions[low - 1]);
    }
  }

  if (bestLeftMask === 0 && bestRightMask === 0) {
    return false;
  }

  var movingRight = [];
  var movingLeft = [];
  var keptLeft = left.slice(0, leftFrom);
  leftWindow.forEach(function (entry, bit) {
    if (bestLeftMask & (1 << bit)) {
      movingRight.push(entry);
    } else {
      keptLeft.push(entry);
    }
  });
  var keptRight = [];
  rightWindow.forEach(function (entry, bit) {
    if (bestRightMask & (1 << bit)) {
      movingLeft.push(entry);
    } else {
      keptRight.push(entry);
    }
  });
  keptRight = keptRight.concat(right.slice(rightWindow.length));

  function byRank(a, b) { return a.rank - b.rank; }
  groups[g] = keptLeft.concat(movingLeft).sort(byRank);
  groups[g + 1] = keptRight.concat(movingRight).sort(byRank);
  return true;
}

/**
 * Total weight and store count of every subset of `window` (an array of
 * entries), indexed by bitmask: bit i set = window[i] is in the subset. Built
 * incrementally from the subset with the lowest bit cleared, so it is one
 * addition per subset rather than a loop over the window.
 */
function buildSubsetTable(window) {
  var sums = [0];
  var counts = [0];
  for (var mask = 1; mask < (1 << window.length); mask++) {
    var lowestBit = mask & -mask;
    var index = 31 - Math.clz32(lowestBit);
    sums.push(sums[mask ^ lowestBit] + window[index].weight);
    counts.push(counts[mask ^ lowestBit] + 1);
  }
  return { sums: sums, counts: counts };
}

function mostCommonUf(rows, indices) {
  var counts = {};
  indices.forEach(function (index) {
    var uf = rows[index].UF;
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

/**
 * Runs the full sectorization: Full Time VT, then Part Time VT, then
 * Full Time Motorizado, then whatever is left becomes "Sem Setor".
 * Mutates the store rows (SETOR SISTEMA, TIPO DE CONTRAÇÃO, MODAL, RAIO)
 * and returns the per-sector summary used by the Resumo table and the
 * count of stores skipped for not having coordinates.
 */
function runSectorization(rows, params) {
  var candidateIndices = [];
  rows.forEach(function (row, index) {
    if (isFilled(row.LATITUDE) && isFilled(row.LONGITUDE)) {
      candidateIndices.push(index);
    }
  });

  /* Blocos por mesorregião e raio (js/blocos.js). Primeiro VT; o que não
     fecha a carga mínima tenta o raio motorizado. Antes de virar "Sem
     Setor", cada loja ainda tenta entrar num bloco vizinho. */
  function opcoesBlocos(raioKm) {
    return {
      peso: function (index) { return computeWeeklyHours(rows[index]); },
      posicao: function (index) { return { lat: rows[index].LATITUDE, lon: rows[index].LONGITUDE }; },
      regiao: function (index) { return chaveMesorregiao(rows[index].UF, rows[index].CIDADE); },
      raioKm: raioKm,
      pesoMax: params.maxFullTime
    };
  }

  function somaHoras(bloco) {
    return bloco.reduce(function (soma, index) { return soma + computeWeeklyHours(rows[index]); }, 0);
  }

  function montarFase(indices, raioKm) {
    var aceitos = [];
    var sobra = indices;
    var encaixe = opcoesBlocos(raioKm);
    encaixe.pesoMax = params.maxFullTime * (1 + MARGEM_ENCAIXE);
    /* As sobras são reagrupadas entre si até não sair mais nenhum bloco com a
       carga mínima: nada que atinja o mínimo pode terminar como "Sem Setor". */
    var formou = true;
    while (formou && sobra.length) {
      formou = false;
      var resto = [];
      formarBlocos(sobra, opcoesBlocos(raioKm)).forEach(function (bloco) {
        if (somaHoras(bloco) >= params.minHours) {
          aceitos.push(bloco);
          formou = true;
        } else {
          resto = resto.concat(bloco);
        }
      });
      sobra = absorverSobras(aceitos, resto, encaixe);
    }
    return {
      clusters: aceitos.map(function (bloco) {
        return {
          indices: bloco,
          hours: bloco.reduce(function (soma, index) { return soma + computeWeeklyHours(rows[index]); }, 0)
        };
      }),
      leftover: sobra
    };
  }

  var faseVT = montarFase(candidateIndices, params.radiusVT);
  var faseMotorizado = montarFase(faseVT.leftover, params.radiusMotorizado);

  /* "Sem Setor" é agrupado por UF. Se algum desses grupos atingir a carga
     mínima, ele vira setor atendido. */
  var porUfSobra = {};
  faseMotorizado.leftover.forEach(function (index) {
    var uf = rows[index].UF || "—";
    (porUfSobra[uf] = porUfSobra[uf] || []).push(index);
  });
  var semSetorIndices = [];
  var gruposSemSetor = [];
  Object.keys(porUfSobra).sort(function (a, b) {
    return a.localeCompare(b, "pt-BR");
  }).forEach(function (uf) {
    formarBlocos(porUfSobra[uf], opcoesBlocos(params.radiusMotorizado)).forEach(function (bloco) {
      var grupo = { uf: uf, indices: bloco, hours: somaHoras(bloco) };
      if (grupo.hours >= params.minHours) {
        faseMotorizado.clusters.push(grupo);
      } else {
        gruposSemSetor.push(grupo);
        semSetorIndices = semSetorIndices.concat(bloco);
      }
    });
  });

  var sectors = [];
  var sectorNumber = 1;
  var colorIndex = 0;

  function commitClusters(clusters, modal) {
    clusters.forEach(function (cluster) {
      var color = SECTOR_COLORS[colorIndex % SECTOR_COLORS.length];
      colorIndex++;

      var radiusKm = computeClusterRadiusKm(rows, cluster.indices);
      var hoursVisit = 0;

      /* The contract tier reflects the cluster's actual accumulated
         hours, not which phase built it — a "Full Time VT" attempt
         can still stall out at, say, 26.8h if there simply aren't
         enough nearby stores to reach 44h, and that should be labeled
         Part Time, not locked to whatever phase produced it. A
         Motorizado (KM) radius is the exception: it always implies
         Full Time, regardless of accumulated hours. */
      var contrato = modal === "Motorizado" ? "Full Time" : (cluster.hours <= params.maxPartTime ? "Part Time" : "Full Time");

      cluster.indices.forEach(function (index) {
        var row = rows[index];
        hoursVisit += computeVisitHours(row);
        row["SETOR SISTEMA"] = sectorNumber;
        row["TIPO DE CONTRAÇÃO"] = contrato;
        row.MODAL = modal;
        row.RAIO = Math.round(radiusKm * 10) / 10;
      });

      sectors.push({
        number: sectorNumber,
        label: String(sectorNumber),
        uf: mostCommonUf(rows, cluster.indices),
        modal: modal,
        contrato: contrato,
        color: color,
        hoursTotal: cluster.hours,
        hoursVisit: hoursVisit,
        storeCount: cluster.indices.length,
        radiusKm: Math.round(radiusKm * 10) / 10,
        attended: true
      });

      sectorNumber++;
    });
  }

  commitClusters(faseVT.clusters, "VT");
  commitClusters(faseMotorizado.clusters, "Motorizado");

  /* Stores that never reached the minimum workload are still split by
     UF and by the motorized radius, instead of one single catch-all
     bucket, so the report shows where each unattended cluster actually is. */
  gruposSemSetor.forEach(function (cluster) {
    var uf = cluster.uf;
    var radiusKm = computeClusterRadiusKm(rows, cluster.indices);
    var hoursVisit = 0;

    /* These stores never reached the minimum workload to become a
       real, staffed sector, but the report still shows the modal
       and contract tier they resemble (based on the same radius
       and workload bands used for the real sectors) so it's clear
       how close each unattended group is to being viable:
       - below the minimum workload: still genuinely unattended,
         no contract tier suggested;
       - between the minimum and the Part Time cap: Part Time;
         (unless the radius is already Motorizado, which always
         suggests Full Time);
       - above the Part Time cap (up to Full Time): Full Time. */
    var suggestedModal = radiusKm <= params.radiusVT ? "VT" : "Motorizado";
    var suggestedContrato;
    if (cluster.hours < params.minHours) {
      suggestedContrato = "";
    } else if (suggestedModal === "Motorizado") {
      suggestedContrato = "Full Time";
    } else if (cluster.hours <= params.maxPartTime) {
      suggestedContrato = "Part Time";
    } else {
      suggestedContrato = "Full Time";
    }

    cluster.indices.forEach(function (index) {
      var row = rows[index];
      hoursVisit += computeVisitHours(row);
      row["SETOR SISTEMA"] = sectorNumber;
      row["TIPO DE CONTRAÇÃO"] = "";
      row.MODAL = "";
      row.RAIO = Math.round(radiusKm * 10) / 10;
    });

    sectors.push({
      number: sectorNumber,
      label: String(sectorNumber),
      uf: uf,
      modal: suggestedModal,
      contrato: suggestedContrato,
      color: UNASSIGNED_PIN_COLOR,
      hoursTotal: cluster.hours,
      hoursVisit: hoursVisit,
      storeCount: cluster.indices.length,
      radiusKm: Math.round(radiusKm * 10) / 10,
      attended: false
    });

    sectorNumber++;
  });

  return {
    sectors: sectors,
    skippedCount: rows.length - candidateIndices.length
  };
}
