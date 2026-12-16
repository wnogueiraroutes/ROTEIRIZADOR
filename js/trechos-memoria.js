/* =========================================================
   EVER Routing System - Memória de trechos (Mobilidade)

   Antes de cada chamada paga ao Google Routes, procura no Supabase
   (tabela trechos_cache) se aquele trecho já foi consultado. Só chama a
   API quando não encontra, e então grava o resultado para a próxima vez.

   Regras FIXAS, guardadas no banco (tabela configuracoes_mobilidade, sem
   opção na tela):
     - sempre procura no banco antes da API;
     - "mesmo trecho" = mesmo modo (TRANSIT ou TWO_WHEELER) + latitude e
       longitude de origem e destino com os mesmos 6 primeiros dígitos
       (4 casas decimais, sem arredondar);
     - validade de 365 dias, ou até as tarifas serem atualizadas
       (tarifas_atualizadas_em), o que vier primeiro;
     - o horário de partida NÃO faz parte da comparação.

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

/* Mesmos valores de supabase/mobilidade.sql; usados se a tabela ainda não existir. */
var MEM_DEFAULTS = { usar: true, casas: 4, validadeDias: 365, porHorario: false, tarifasAtualizadasEm: null };
var MEM_BATCH = 40;

/* chave -> resultado (acerto) ou null (já se sabe que não está no banco) */
var memSession = {};
var memStats = { memoria: 0, api: 0, salvos: 0 };
var memDisabledReason = null;
var memConfigPromise = null;

function memFilled(value) {
  return value !== null && value !== undefined && value !== "";
}

/* ---------- Configuração (somente do banco) ---------- */

/** Lê as regras uma vez por cálculo. */
function loadMemoriaConfig() {
  if (!memConfigPromise) {
    memConfigPromise = sbRun(function () {
      return sb.from("configuracoes_mobilidade").select("*").eq("id", 1).maybeSingle();
    }).then(
      function (row) {
        if (!row) {
          return MEM_DEFAULTS;
        }
        return {
          usar: row.usar_memoria,
          casas: row.casas_decimais,
          validadeDias: row.validade_dias,
          porHorario: row.separar_por_horario,
          tarifasAtualizadasEm: row.tarifas_atualizadas_em
        };
      },
      function (error) {
        console.error("Configuração de mobilidade não lida; usando o padrão:", error.message);
        return MEM_DEFAULTS;
      }
    );
  }
  return memConfigPromise;
}

/* ---------- Chave do trecho ---------- */

/** Casa de colaborador = ponta sem UF, cidade nem código de PDV (só latitude/longitude). */
function memIsResidencial(row) {
  return !memFilled(row.UF) && !memFilled(row.CIDADE) && !memFilled(row["CODIGO PDV"]) && !memFilled(row["Codigo PDV"]);
}

/** Mantém as primeiras casas decimais SEM arredondar (compara os primeiros dígitos). */
function memCut(value, casas) {
  var text = Number(value).toFixed(10);
  return text.slice(0, text.indexOf(".") + 1 + casas);
}

function memTimeBand(mode, departureTime, cfg) {
  if (!cfg.porHorario || mode !== "TRANSIT" || !departureTime) {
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
    memCut(originRow.LATITUDE, cfg.casas), memCut(originRow.LONGITUDE, cfg.casas),
    memCut(destRow.LATITUDE, cfg.casas), memCut(destRow.LONGITUDE, cfg.casas)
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
  var savedAt = new Date(row.atualizado_em).getTime();

  if (cfg.validadeDias > 0 && Date.now() - savedAt > cfg.validadeDias * 24 * 60 * 60 * 1000) {
    return false;
  }
  /* Tarifa atualizada: só o que tem preço do próprio Google precisa ser consultado de novo;
     tarifa da planilha e R$/km já são recalculados na hora, sem custo. */
  if (cfg.tarifasAtualizadasEm && row.resultado && row.resultado.fareSource === "google") {
    return savedAt >= new Date(cfg.tarifasAtualizadasEm).getTime();
  }
  return true;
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
  memConfigPromise = null; /* relê as regras e o banco a cada cálculo */
  memSession = {};
}

/**
 * Devolve o trecho "cru". Procura no banco; se não achar (ou estiver vencido),
 * chama `fetchFn` (Google) e grava o resultado.
 */
function withTrechoMemoria(mode, originRow, destRow, departureTime, fetchFn) {
  return loadMemoriaConfig().then(function (cfg) {
    if (!cfg.usar || memDisabledReason) {
      memStats.api += 1;
      return fetchFn();
    }

    return memBuildKey(mode, originRow, destRow, departureTime, cfg)
      .then(function (key) {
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
  });
}

/**
 * Antes de confirmar o cálculo: quantos trechos distintos já estão no banco e
 * quantos precisariam de chamada paga. Não dá para saber de antemão se a regra
 * "separar por horário" for ligada no banco (o relógio define a chave).
 */
function preloadMemoria(jobs) {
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

  return loadMemoriaConfig().then(function (cfg) {
    if (!cfg.usar || memDisabledReason || cfg.porHorario) {
      return unknown;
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
