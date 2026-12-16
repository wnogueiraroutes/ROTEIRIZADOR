/* =========================================================
   EVER Routing System - Memória de trechos (Mobilidade)

   Antes de cada chamada paga ao Google Routes, procura no Supabase
   (tabela trechos_cache) se aquele trecho já foi consultado. Só chama a
   API quando não encontra, e então grava o resultado para a próxima vez.

   O que define "o mesmo trecho":
     modo (TRANSIT ou TWO_WHEELER) + latitude/longitude da origem +
     latitude/longitude do destino, arredondadas para N casas decimais
     (parâmetro "Precisão das coordenadas"). Origem e destino iguais nessa
     precisão => resposta vem do banco. Opcionalmente também entra o
     horário de partida (faixa da hora + dia útil/sábado), já que o
     transporte público muda com o horário.

   Só o resultado BRUTO do Google é guardado (linhas, tarifa do Google,
   duração, distância). Tarifa de reserva (planilha consolidada), regra de
   trecho curto e R$/km são recalculados na hora, então mudar a planilha de
   tarifas ou o R$/km não deixa a memória desatualizada. Respostas com erro
   nunca são gravadas.

   LGPD: se uma ponta é a casa de um colaborador, as coordenadas não vão
   para o banco: só o hash da chave (ver supabase/mobilidade.sql).

   Se a tabela ainda não existir ou o banco falhar, o cálculo segue normal,
   consultando o Google (a memória é desligada só para aquela execução).
   ========================================================= */

var MEM_STORAGE_KEY = "ever-mobilidade-memoria";
var MEM_DEFAULTS = { modo: "usar", casas: 5, validadeDias: 90, porHorario: "nao" };
var MEM_BATCH = 40;

/* chave -> resultado (acerto) ou null (já se sabe que não está no banco) */
var memSession = {};
var memRefreshed = {}; /* trechos já reconsultados no modo "atualizar" */
var memStats = { memoria: 0, api: 0, salvos: 0 };
var memDisabledReason = null;

function memFilled(value) {
  return value !== null && value !== undefined && value !== "";
}

/* ---------- Parâmetros (tela + localStorage) ---------- */

function getMemoriaConfig() {
  var stored = {};
  try {
    stored = JSON.parse(window.localStorage.getItem(MEM_STORAGE_KEY) || "{}");
  } catch (error) {
    stored = {};
  }
  var cfg = Object.assign({}, MEM_DEFAULTS, stored);

  var modo = document.getElementById("mob-mem-modo");
  var casas = document.getElementById("mob-mem-casas");
  var validade = document.getElementById("mob-mem-validade");
  var horario = document.getElementById("mob-mem-horario");

  if (modo) { cfg.modo = modo.value; }
  if (casas) { cfg.casas = parseInt(casas.value, 10); }
  if (validade) { cfg.validadeDias = parseInt(validade.value, 10); }
  if (horario) { cfg.porHorario = horario.value; }

  if (isNaN(cfg.casas)) { cfg.casas = MEM_DEFAULTS.casas; }
  cfg.casas = Math.min(7, Math.max(3, cfg.casas));
  if (isNaN(cfg.validadeDias) || cfg.validadeDias < 0) { cfg.validadeDias = MEM_DEFAULTS.validadeDias; }
  return cfg;
}

function initMemoriaConfig() {
  var stored = {};
  try {
    stored = JSON.parse(window.localStorage.getItem(MEM_STORAGE_KEY) || "{}");
  } catch (error) {
    stored = {};
  }
  var cfg = Object.assign({}, MEM_DEFAULTS, stored);

  var fields = {
    "mob-mem-modo": cfg.modo,
    "mob-mem-casas": cfg.casas,
    "mob-mem-validade": cfg.validadeDias,
    "mob-mem-horario": cfg.porHorario
  };
  Object.keys(fields).forEach(function (id) {
    var element = document.getElementById(id);
    if (!element) {
      return;
    }
    element.value = fields[id];
    element.addEventListener("change", function () {
      try {
        window.localStorage.setItem(MEM_STORAGE_KEY, JSON.stringify(getMemoriaConfig()));
      } catch (error) {}
    });
  });
}

/* ---------- Chave do trecho ---------- */

/** Casa de colaborador = ponta sem UF, cidade nem código de PDV (só latitude/longitude). */
function memIsResidencial(row) {
  return !memFilled(row.UF) && !memFilled(row.CIDADE) && !memFilled(row["CODIGO PDV"]) && !memFilled(row["Codigo PDV"]);
}

function memRound(value, casas) {
  var factor = Math.pow(10, casas);
  return (Math.round(Number(value) * factor) / factor).toFixed(casas);
}

function memTimeBand(mode, departureTime, cfg) {
  if (cfg.porHorario !== "sim" || mode !== "TRANSIT" || !departureTime) {
    return "";
  }
  var date = new Date(departureTime);
  if (isNaN(date.getTime())) {
    return "";
  }
  var hour = date.getHours();
  return (date.getDay() === 6 ? "sab" : "util") + "-h" + (hour < 10 ? "0" : "") + hour;
}

function memSha256(text) {
  if (!window.crypto || !window.crypto.subtle) {
    return Promise.reject(new Error("crypto.subtle indisponível"));
  }
  return window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(function (buffer) {
    return Array.prototype.map
      .call(new Uint8Array(buffer), function (byte) {
        return (byte < 16 ? "0" : "") + byte.toString(16);
      })
      .join("");
  });
}

/** Monta a chave (hash) e os campos do registro para um trecho. */
function memBuildKey(mode, originRow, destRow, departureTime, cfg) {
  if (!memFilled(originRow.LATITUDE) || !memFilled(originRow.LONGITUDE) || !memFilled(destRow.LATITUDE) || !memFilled(destRow.LONGITUDE)) {
    return Promise.reject(new Error("trecho sem coordenadas"));
  }

  var band = memTimeBand(mode, departureTime, cfg);
  var coords = [
    memRound(originRow.LATITUDE, cfg.casas), memRound(originRow.LONGITUDE, cfg.casas),
    memRound(destRow.LATITUDE, cfg.casas), memRound(destRow.LONGITUDE, cfg.casas)
  ];
  var residencial = memIsResidencial(originRow) || memIsResidencial(destRow);

  return memSha256([mode, band, coords.join(",")].join("|")).then(function (hash) {
    return {
      chave: hash,
      modo: mode,
      faixa_horaria: band,
      casas: cfg.casas,
      residencial: residencial,
      origem_lat: residencial ? null : Number(coords[0]),
      origem_lon: residencial ? null : Number(coords[1]),
      destino_lat: residencial ? null : Number(coords[2]),
      destino_lon: residencial ? null : Number(coords[3])
    };
  });
}

/* ---------- Banco ---------- */

function memIsFresh(row, cfg) {
  if (cfg.validadeDias === 0) {
    return true;
  }
  var ageMs = Date.now() - new Date(row.atualizado_em).getTime();
  return ageMs <= cfg.validadeDias * 24 * 60 * 60 * 1000;
}

function memDisable(error) {
  if (!memDisabledReason) {
    memDisabledReason = (error && error.message) || "erro desconhecido";
    console.error("Memória de trechos desligada nesta execução:", memDisabledReason);
  }
}

/** Busca várias chaves de uma vez e preenche memSession (acertos e ausências). */
function memFetchKeys(keys, cfg) {
  var pending = keys.filter(function (key) {
    return !(key in memSession);
  });
  var batches = [];
  for (var i = 0; i < pending.length; i += MEM_BATCH) {
    batches.push(pending.slice(i, i + MEM_BATCH));
  }

  return batches.reduce(function (chain, batch) {
    return chain.then(function () {
      return sbRun(function () {
        return sb.from("trechos_cache").select("chave,resultado,atualizado_em").in("chave", batch);
      }).then(function (rows) {
        batch.forEach(function (key) {
          memSession[key] = null;
        });
        rows.forEach(function (row) {
          if (memIsFresh(row, cfg)) {
            memSession[row.chave] = row.resultado;
          }
        });
      });
    });
  }, Promise.resolve());
}

function memSave(key, raw) {
  var result = Object.assign({}, raw);
  delete result.origemDado;
  memSession[key.chave] = result;
  memRefreshed[key.chave] = true;

  var record = Object.assign({}, key, { resultado: result, atualizado_em: new Date().toISOString() });
  sbRun(function () {
    return sb.from("trechos_cache").upsert(record, { onConflict: "chave" });
  }).then(
    function () { memStats.salvos += 1; },
    function (error) { console.error("Não foi possível gravar o trecho na memória:", error.message); }
  );
}

/* ---------- API usada por mobilidade.js ---------- */

function memResetStats() {
  memStats = { memoria: 0, api: 0, salvos: 0 };
  memDisabledReason = null;
  memRefreshed = {};
}

/**
 * Devolve o trecho "cru". Procura na memória; se não achar (ou se o modo for
 * "não usar"/"atualizar"), chama `fetchFn` (Google) e grava o resultado.
 */
function withTrechoMemoria(mode, originRow, destRow, departureTime, fetchFn) {
  var cfg = getMemoriaConfig();

  if (cfg.modo === "nao" || memDisabledReason) {
    memStats.api += 1;
    return fetchFn();
  }

  return memBuildKey(mode, originRow, destRow, departureTime, cfg)
    .then(function (key) {
      if (cfg.modo === "atualizar") {
        /* Força nova consulta, mas só uma vez por trecho nesta execução. */
        return { key: key, hit: memRefreshed[key.chave] ? memSession[key.chave] : null };
      }
      if (key.chave in memSession) {
        return { key: key, hit: memSession[key.chave] };
      }
      return memFetchKeys([key.chave], cfg).then(function () {
        return { key: key, hit: memSession[key.chave] };
      });
    })
    .catch(function (error) {
      memDisable(error);
      return { key: null, hit: null };
    })
    .then(function (info) {
      if (info.hit) {
        memStats.memoria += 1;
        return Object.assign({}, info.hit, { origemDado: "memoria" });
      }

      memStats.api += 1;
      return fetchFn().then(function (raw) {
        if (info.key && !raw.error) {
          memSave(info.key, raw);
        }
        return raw;
      });
    });
}

/**
 * Antes de confirmar o cálculo: quantos trechos distintos já estão no banco e
 * quantos precisariam de chamada paga. Só dá para saber de antemão quando o
 * horário não faz parte da chave (com "separar por horário", o relógio
 * simulado define a chave durante o cálculo).
 */
function preloadMemoria(jobs) {
  var cfg = getMemoriaConfig();
  var legs = [];

  jobs.forEach(function (job) {
    var mode = isMotorizado(job.sector) ? "TWO_WHEELER" : "TRANSIT";
    for (var i = 0; i < job.legs.length; i++) {
      legs.push([mode, job.dayRows[i], job.dayRows[i + 1]]);
    }
    if (job.colaborador) {
      var home = { LATITUDE: job.colaborador.LATITUDE, LONGITUDE: job.colaborador.LONGITUDE };
      job.startLegIndices.forEach(function (index) {
        legs.push([mode, home, job.dayRows[index]]);
      });
      job.homeLegIndices.forEach(function (index) {
        legs.push([mode, job.dayRows[index], home]);
      });
    }
  });

  var unknown = { totalTrechos: legs.length, distintos: null, naMemoria: null, aConsultar: null };

  if (cfg.modo === "nao" || memDisabledReason) {
    return Promise.resolve(unknown);
  }
  if (cfg.porHorario === "sim" && jobs.some(function (job) { return !isMotorizado(job.sector); })) {
    return Promise.resolve(unknown);
  }

  return Promise.all(
    legs.map(function (leg) {
      return memBuildKey(leg[0], leg[1], leg[2], null, cfg).catch(function () {
        return null;
      });
    })
  )
    .then(function (keys) {
      var unique = {};
      keys.forEach(function (key) {
        if (key) {
          unique[key.chave] = true;
        }
      });
      var chaves = Object.keys(unique);

      if (cfg.modo === "atualizar") {
        return { totalTrechos: legs.length, distintos: chaves.length, naMemoria: 0, aConsultar: chaves.length };
      }

      return memFetchKeys(chaves, cfg).then(function () {
        var hits = chaves.filter(function (chave) {
          return memSession[chave];
        }).length;
        return { totalTrechos: legs.length, distintos: chaves.length, naMemoria: hits, aConsultar: chaves.length - hits };
      });
    })
    .catch(function (error) {
      memDisable(error);
      return unknown;
    });
}

function memSummaryText() {
  if (memDisabledReason) {
    return "Memória de trechos indisponível (" + memDisabledReason + "): tudo foi consultado no Google.";
  }
  return (
    "Memória de trechos: " + memStats.memoria + " trecho(s) vieram do banco, " +
    memStats.api + " foram consultados na API do Google (" + memStats.salvos + " novo(s) salvo(s))."
  );
}
