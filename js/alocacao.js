/* =========================================================
   EVER Routing System - Alocação de equipe
   Matches each collaborator to at most one attended sector, one-to-
   one: both must share the same Contrato (Full Time/Part Time) and
   the same Modal (VT/Motorizado — the sectorization stores this as
   "Motorizado" internally, shown as "KM" everywhere in the UI, while
   collaborators are imported with "KM" directly, so both are
   normalized before comparing), and the collaborator's home must be
   within a maximum radius of the sector's nearest store. The result
   is stored on the sector itself (colaboradorId/colaboradorNome), so
   an employee's assigned sector is found by scanning for a match.
   ========================================================= */

/** "Motorizado"/"KM" (any case/spacing) both become "MOTORIZADO"; "VT" stays "VT". */
function normalizeModalValue(value) {
  var normalized = String(value || "").trim().toUpperCase();
  return normalized === "KM" || normalized === "MOTORIZADO" ? "MOTORIZADO" : normalized;
}

/** Tolerates case/spacing differences between the sector's "Full Time"/"Part Time" and the collaborator's own text. */
function normalizeContratoValue(value) {
  var normalized = String(value || "").trim().toUpperCase();
  if (normalized.indexOf("FULL") !== -1) {
    return "FULL TIME";
  }
  if (normalized.indexOf("PART") !== -1) {
    return "PART TIME";
  }
  return normalized;
}

/** The match rule shared by automatic allocation and the manual assignment list: same Contrato AND same Modal. */
function isMatchingContratoModal(employee, sector) {
  return (
    normalizeContratoValue(employee.CONTRATO) === normalizeContratoValue(sector.contrato) &&
    normalizeModalValue(employee.MODAL) === normalizeModalValue(sector.modal)
  );
}

function getEmployeeAssignedSector(study, employee) {
  return (study.sectors || []).filter(function (sector) {
    return sector.colaboradorId === employee.CODIGO;
  })[0] || null;
}

/** Distance from the employee's home to the nearest store currently in the sector. */
function nearestStoreDistanceKm(study, employee, sector) {
  var sectorRows = study.rows.filter(function (row) {
    return row["SETOR SISTEMA"] === sector.number && isFilled(row.LATITUDE) && isFilled(row.LONGITUDE);
  });

  var nearest = Infinity;
  sectorRows.forEach(function (row) {
    var distance = haversineDistanceKm(employee.LATITUDE, employee.LONGITUDE, row.LATITUDE, row.LONGITUDE);
    if (distance < nearest) {
      nearest = distance;
    }
  });
  return nearest;
}

/** Attended sectors matching this employee's own Contrato/Modal, for the manual assignment dropdown. */
function getEligibleSectorsForEmployee(study, employee) {
  return (study.sectors || []).filter(function (sector) {
    return sector.attended && isMatchingContratoModal(employee, sector);
  });
}

/** Manually assigns one employee to one sector, freeing up any previous pairing on either side. */
function assignEmployeeToSector(study, employee, sectorNumber) {
  clearEmployeeAssignment(study, employee);

  var targetSector = (study.sectors || []).filter(function (sector) { return sector.number === sectorNumber; })[0];
  if (!targetSector) {
    return;
  }
  targetSector.colaboradorId = employee.CODIGO;
  targetSector.colaboradorNome = employee["NOME COLABORADOR"];
}

function clearEmployeeAssignment(study, employee) {
  (study.sectors || []).forEach(function (sector) {
    if (sector.colaboradorId === employee.CODIGO) {
      sector.colaboradorId = null;
      sector.colaboradorNome = null;
    }
  });
}

/**
 * Runs the automatic one-to-one allocation: builds every valid
 * (employee, sector) pair — same Contrato, same Modal, employee's
 * home within maxRadiusKm of the sector's nearest store — then
 * assigns them greedily, closest pair first, skipping any employee
 * or sector already taken by a closer match. Replaces any previous
 * automatic/manual allocation.
 */
function runAlocacaoAutomatica(study, maxRadiusKm) {
  var employees = (study.employees || []).filter(function (employee) {
    return isFilled(employee.LATITUDE) && isFilled(employee.LONGITUDE);
  });
  var sectors = (study.sectors || []).filter(function (sector) { return sector.attended; });

  sectors.forEach(function (sector) {
    sector.colaboradorId = null;
    sector.colaboradorNome = null;
  });

  var candidates = [];
  employees.forEach(function (employee) {
    sectors.forEach(function (sector) {
      if (!isMatchingContratoModal(employee, sector)) {
        return;
      }
      var distance = nearestStoreDistanceKm(study, employee, sector);
      if (distance <= maxRadiusKm) {
        candidates.push({ employee: employee, sector: sector, distance: distance });
      }
    });
  });

  candidates.sort(function (a, b) { return a.distance - b.distance; });

  var allocatedEmployees = {};
  var allocatedSectors = {};
  var allocatedCount = 0;

  candidates.forEach(function (candidate) {
    if (allocatedEmployees[candidate.employee.CODIGO] || allocatedSectors[candidate.sector.number]) {
      return;
    }
    candidate.sector.colaboradorId = candidate.employee.CODIGO;
    candidate.sector.colaboradorNome = candidate.employee["NOME COLABORADOR"];
    allocatedEmployees[candidate.employee.CODIGO] = true;
    allocatedSectors[candidate.sector.number] = true;
    allocatedCount++;
  });

  return {
    allocatedCount: allocatedCount,
    skippedCount: employees.length - allocatedCount
  };
}
