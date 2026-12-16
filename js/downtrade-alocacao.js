/* =========================================================
   EVER Routing System - Downtrade (coleta de pedidos)
   Sector <-> colaborador 1-para-1 allocation — same shape as
   js/alocacao.js (operational tool), simplified since there is
   no Contrato/Modal duality in this model: the only
   eligibility gate is distance (home to the sector's nearest
   store, within a configured radius). Reuses `study.employees`
   AS-IS (colaboradores.html/js/colaboradores.js are not
   touched at all — EMPLOYEE_COLUMNS from js/schema.js: CODIGO,
   "NOME COLABORADOR", LATITUDE, LONGITUDE, etc.), so
   `sector.colaboradorId` stores `employee.CODIGO` (an integer),
   exactly like the operational tool does.
   ========================================================= */

function getDowntradeEmployeeAssignedSector(sectors, employee) {
  return (sectors || []).filter(function (sector) {
    return sector.colaboradorId === employee.CODIGO;
  })[0] || null;
}

function clearDowntradeEmployeeAssignment(sectors, employee) {
  (sectors || []).forEach(function (sector) {
    if (sector.colaboradorId === employee.CODIGO) {
      sector.colaboradorId = null;
      sector.colaboradorNome = "";
    }
  });
}

function assignDowntradeEmployeeToSector(sectors, employee, sectorNumber) {
  clearDowntradeEmployeeAssignment(sectors, employee);
  var sector = (sectors || []).filter(function (s) { return s.number === sectorNumber; })[0];
  if (!sector) {
    return;
  }
  sector.colaboradorId = employee.CODIGO;
  sector.colaboradorNome = employee["NOME COLABORADOR"];
}

/** Distance from the colaborador's home to the NEAREST store currently in
    the sector (not the sector centroid) — same approach as the
    operational tool's nearestStoreDistanceKm. */
function downtradeNearestStoreDistanceKm(pdvRows, employee, sector) {
  var sectorRows = pdvRows.filter(function (row) {
    return row.SETOR_DOWNTRADE === sector.number && !row.__SEM_COORD;
  });
  if (sectorRows.length === 0 || !isFilled(employee.LATITUDE) || !isFilled(employee.LONGITUDE)) {
    return Infinity;
  }

  var nearest = Infinity;
  sectorRows.forEach(function (row) {
    var distance = haversineDistanceKm(employee.LATITUDE, employee.LONGITUDE, row.Latitude, row.Longitude);
    if (distance < nearest) {
      nearest = distance;
    }
  });
  return nearest;
}

function getEligibleDowntradeSectorsForEmployee(pdvRows, sectors, employee, maxRadiusKm) {
  return (sectors || []).filter(function (sector) {
    if (!sector.attended) {
      return false;
    }
    return downtradeNearestStoreDistanceKm(pdvRows, employee, sector) <= (maxRadiusKm || Infinity);
  });
}

/**
 * Greedy nearest-first 1-to-1 matching between colaboradores (with home
 * coordinates) and attended sectors, within maxRadiusKm — same algorithm
 * as the operational tool's runAlocacaoAutomatica, just without the
 * Contrato/Modal eligibility gate (every pair within radius is eligible).
 */
function runDowntradeAlocacaoAutomatica(pdvRows, sectors, employees, maxRadiusKm) {
  var eligibleEmployees = (employees || []).filter(function (e) {
    return isFilled(e.LATITUDE) && isFilled(e.LONGITUDE);
  });
  var attendedSectors = (sectors || []).filter(function (s) { return s.attended; });

  attendedSectors.forEach(function (sector) {
    sector.colaboradorId = null;
    sector.colaboradorNome = "";
  });

  var candidates = [];
  eligibleEmployees.forEach(function (employee) {
    attendedSectors.forEach(function (sector) {
      var distance = downtradeNearestStoreDistanceKm(pdvRows, employee, sector);
      if (distance <= (maxRadiusKm || Infinity)) {
        candidates.push({ employee: employee, sector: sector, distance: distance });
      }
    });
  });
  candidates.sort(function (a, b) { return a.distance - b.distance; });

  var usedEmployees = {};
  var usedSectors = {};
  var allocatedCount = 0;

  candidates.forEach(function (candidate) {
    if (usedEmployees[candidate.employee.CODIGO] || usedSectors[candidate.sector.number]) {
      return;
    }
    candidate.sector.colaboradorId = candidate.employee.CODIGO;
    candidate.sector.colaboradorNome = candidate.employee["NOME COLABORADOR"];
    usedEmployees[candidate.employee.CODIGO] = true;
    usedSectors[candidate.sector.number] = true;
    allocatedCount++;
  });

  return { allocatedCount: allocatedCount, skippedCount: eligibleEmployees.length - allocatedCount };
}
