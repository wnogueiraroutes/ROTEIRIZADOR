/* =========================================================
   EVER Routing System - Camada de dados (Supabase)

   Substitui o antigo IndexedDB. As telas continuam chamando as
   MESMAS funções (addStudy, getStudyById, updateStudy...), mas os
   dados agora ficam no Supabase, em tabelas normalizadas:

     estudos        1 linha por estudo (+ parâmetros/resultados em "dados")
     pdvs           1 linha por loja      (colunas principais + "dados")
     colaboradores  1 linha por colaborador
     clientes       clientes digitados pelo usuário

   Um "estudo" no código continua sendo o mesmo objeto de antes
   ({ id, type, client, studyName, rows|pdvRows, employees, sectors... }).
   sbStudyToRecord / sbRecordToStudy convertem nos dois sentidos.

   Gravação incremental: updateStudy só envia as lojas/colaboradores
   que mudaram desde a última leitura/gravação, então editar direto no
   painel do Supabase uma linha que o app não tocou não é sobrescrito.

   Depende de js/auth.js (cliente `sb` e Promise `sbReady`).
   ========================================================= */

var SB_CHUNK = 400;
var SB_PAGE = 1000;
var SB_CONCURRENCY = 3;

/* [coluna SQL, nome normalizado da chave na planilha, tipo] */
var SB_PDV_FIELDS = [
  ["codigo_pdv", "CODIGO PDV", "text"],
  ["uf", "UF", "text"],
  ["cidade", "CIDADE", "text"],
  ["setor", "SETOR", "text"],
  ["cnpj", "CNPJ", "text"],
  ["rede", "REDE", "text"],
  ["nome_pdv", "NOME PDV", "text"],
  ["priorizacao", "PRIORIZACAO", "text"],
  ["cluster", "CLUSTER", "text"],
  ["frequencia", "FREQUENCIA", "num"],
  ["deslocamento", "DESLOCAMENTO", "num"],
  ["tempo_visita", "TEMPO VISITA", "num"],
  ["endereco", "ENDERECO", "text"],
  ["latitude", "LATITUDE", "num"],
  ["longitude", "LONGITUDE", "num"],
  ["setor_sistema", "SETOR SISTEMA", "num"],
  ["tipo_contratacao", "TIPO DE CONTRATACAO", "text"],
  ["modal", "MODAL", "text"],
  ["raio", "RAIO", "num"]
];

var SB_COLAB_FIELDS = [
  ["codigo", "CODIGO", "text"],
  ["nome", "NOME COLABORADOR", "text"],
  ["uf", "UF", "text"],
  ["cidade", "CIDADE", "text"],
  ["logradouro", "LOGRADOURO", "text"],
  ["bairro", "BAIRRO", "text"],
  ["contrato", "CONTRATO", "text"],
  ["modal", "MODAL", "text"],
  ["latitude", "LATITUDE", "num"],
  ["longitude", "LONGITUDE", "num"]
];

var SB_LIGHT_COLUMNS =
  "id,tipo,cliente,nome,arquivo,colunas,mapa_colunas,total_pdvs,total_colabs,lixeira,lixeira_em,criado_em";

/** Cópia (por estudo) do que já está no banco, para gravar só o que mudou. */
var sbCache = {};

/** Fila única de gravações: evita duas gravações do mesmo estudo se atropelarem. */
var sbWriteQueue = Promise.resolve();

/* ---------- Utilidades ---------- */

function sbNorm(text) {
  return String(text)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

function sbUnwrap(result) {
  if (result && result.error) {
    throw new Error(result.error.message);
  }
  return result ? result.data : null;
}

/** Roda `work` (que devolve uma query do supabase-js) depois que o login foi validado. */
function sbRun(work) {
  return sbReady.then(work).then(sbUnwrap);
}

function sbEnqueueWrite(work) {
  var next = sbWriteQueue.then(work, work);
  sbWriteQueue = next.catch(function () {});
  return next;
}

function sbRunInGroups(tasks, size) {
  var index = 0;
  function nextGroup() {
    if (index >= tasks.length) {
      return Promise.resolve();
    }
    var group = tasks.slice(index, index + size);
    index += size;
    return Promise.all(
      group.map(function (task) {
        return task();
      })
    ).then(nextGroup);
  }
  return nextGroup();
}

/**
 * Texto para o usuário quando uma gravação falha: traduz os motivos mais comuns
 * e, nos demais, mostra a mensagem do banco (sem isso o erro vira "tente novamente").
 */
function sbExplainError(error) {
  var detail = String((error && error.message) || error || "").trim();
  var lower = detail.toLowerCase();
  var reason;

  if (lower.indexOf("limite de") !== -1 && lower.indexOf("por semana") !== -1) {
    reason = "Seu acesso atingiu o limite semanal de estudos (" + detail + ") Peça ao administrador para ajustar.";
  } else if (lower.indexOf("row-level security") !== -1 || lower.indexOf("permission denied") !== -1) {
    reason = "Seu acesso não permite salvar estudos deste cliente. Confira com o administrador a restrição de cliente do seu acesso.";
  } else if (lower.indexOf("jwt") !== -1 || lower.indexOf("not authenticated") !== -1) {
    reason = "Sua sessão expirou. Entre novamente e repita a importação.";
  } else if (lower.indexOf("timeout") !== -1 || lower.indexOf("timed out") !== -1) {
    reason = "O banco demorou demais para gravar (base muito grande). Tente dividir a planilha em partes menores.";
  } else if (lower.indexOf("failed to fetch") !== -1 || lower.indexOf("networkerror") !== -1 || lower.indexOf("load failed") !== -1) {
    reason = "Sem conexão com o banco (rede instável ou bloqueio do navegador/firewall). Tente novamente.";
  } else if (lower.indexOf("payload") !== -1 || lower.indexOf("too large") !== -1 || lower.indexOf("413") !== -1) {
    reason = "A planilha é grande demais para enviar de uma vez. Tente dividir em partes menores.";
  } else {
    reason = "Não foi possível salvar o estudo.";
  }
  return detail && reason.indexOf(detail) === -1 ? reason + " (Detalhe: " + detail + ")" : reason;
}

/** Compatibilidade com o código antigo, que "abria" o banco. */
function openDatabase() {
  return sbReady.then(function () {
    return { version: "supabase" };
  });
}

/* ---------- Linhas (planilha) <-> registros ---------- */

/**
 * Separa as linhas da planilha em registros com colunas tipadas (as que
 * existem na tabela) + "dados" (todo o resto). `meta` guarda a ordem e o
 * nome original das chaves para reconstruir a linha idêntica depois.
 */
function sbSplitItems(items, fields) {
  items = items || [];
  var meta = { ordem: [], campos: {} };

  var keyByNorm = {};
  var seenOrder = {};
  items.forEach(function (item) {
    Object.keys(item || {}).forEach(function (key) {
      if (!seenOrder[key]) {
        seenOrder[key] = true;
        meta.ordem.push(key);
      }
      var norm = sbNorm(key);
      if (keyByNorm[norm] === undefined) {
        keyByNorm[norm] = key;
      }
    });
  });

  fields.forEach(function (field) {
    var key = keyByNorm[field[1]];
    if (key === undefined) {
      return;
    }
    var holdsNumbers = false;
    if (field[2] === "text") {
      holdsNumbers = items.some(function (item) {
        return typeof item[key] === "number";
      });
    }
    meta.campos[field[0]] = { key: key, num: holdsNumbers };
  });

  var records = items.map(function (item, position) {
    var record = { posicao: position, dados: {} };
    var typedKeys = {};
    var absent = [];

    fields.forEach(function (field) {
      var campo = meta.campos[field[0]];
      if (!campo) {
        return;
      }
      var value = item[campo.key];
      record[field[0]] = null;

      if (value === undefined || value === null) {
        typedKeys[campo.key] = true;
        /* Chave que nem existia nesta linha (≠ existir com null): lembrada para a linha voltar idêntica. */
        if (!(campo.key in item)) {
          absent.push(campo.key);
        }
        return;
      }
      if (field[2] === "num") {
        if (typeof value === "number" && isFinite(value)) {
          record[field[0]] = value;
          typedKeys[campo.key] = true;
        }
      } else if (typeof value === "string" || (typeof value === "number" && isFinite(value))) {
        record[field[0]] = String(value);
        typedKeys[campo.key] = true;
      }
    });

    Object.keys(item).forEach(function (key) {
      if (!typedKeys[key]) {
        record.dados[key] = item[key];
      }
    });
    if (absent.length > 0) {
      record.dados.__ausentes = absent;
    }
    return record;
  });

  return { records: records, meta: meta };
}

/** Operação inversa de sbSplitItems. */
function sbJoinItems(records, fields, meta) {
  meta = meta || { ordem: [], campos: {} };

  return records.map(function (record) {
    var dados = record.dados || {};
    var typed = {};
    var absent = {};
    (dados.__ausentes || []).forEach(function (key) {
      absent[key] = true;
    });

    fields.forEach(function (field) {
      var campo = meta.campos && meta.campos[field[0]];
      if (!campo) {
        return;
      }
      var value = record[field[0]];

      if (value === null || value === undefined) {
        if (!(campo.key in dados) && !absent[campo.key]) {
          typed[campo.key] = field[2] === "num" || campo.num ? null : "";
        }
        return;
      }
      if (field[2] === "text" && campo.num) {
        var asNumber = Number(value);
        typed[campo.key] = isNaN(asNumber) ? value : asNumber;
      } else {
        typed[campo.key] = value;
      }
    });

    var item = {};
    (meta.ordem || []).forEach(function (key) {
      if (key in typed) {
        item[key] = typed[key];
      } else if (key in dados) {
        item[key] = dados[key];
      }
    });
    Object.keys(typed).forEach(function (key) {
      if (!(key in item)) {
        item[key] = typed[key];
      }
    });
    Object.keys(dados).forEach(function (key) {
      if (key !== "__ausentes" && !(key in item)) {
        item[key] = dados[key];
      }
    });
    return item;
  });
}

/* ---------- Estudo (objeto do app) <-> registros ---------- */

var SB_STUDY_OWN_KEYS = {
  id: 1, type: 1, client: 1, studyName: 1, nome: 1, fileName: 1, columns: 1,
  createdAt: 1, trashed: 1, trashedAt: 1, rows: 1, pdvRows: 1, employees: 1
};

function sbStudyToRecord(study, forcedType) {
  var nomeKey = "studyName" in study ? "studyName" : "nome";
  var pdvKey = Array.isArray(study.pdvRows) ? "pdvRows" : Array.isArray(study.rows) ? "rows" : null;
  var hasEmployees = Array.isArray(study.employees);

  var pdvSplit = sbSplitItems(pdvKey ? study[pdvKey] : [], SB_PDV_FIELDS);
  var colabSplit = sbSplitItems(hasEmployees ? study.employees : [], SB_COLAB_FIELDS);

  var dados = {};
  Object.keys(study).forEach(function (key) {
    if (!SB_STUDY_OWN_KEYS[key]) {
      dados[key] = study[key];
    }
  });

  var mapa = {
    nomeKey: nomeKey,
    pdvKey: pdvKey,
    hasEmployees: hasEmployees,
    pdv: pdvSplit.meta,
    colab: colabSplit.meta
  };

  var estudo = {
    tipo: forcedType || study.type,
    cliente: forcedType === "Vendas" ? null : study.client === undefined ? null : study.client,
    nome: study[nomeKey] === undefined ? null : study[nomeKey],
    arquivo: study.fileName === undefined ? null : study.fileName,
    colunas: study.columns === undefined ? null : study.columns,
    mapa_colunas: mapa,
    dados: dados,
    total_pdvs: pdvSplit.records.length,
    total_colabs: colabSplit.records.length,
    lixeira: Boolean(study.trashed),
    lixeira_em: study.trashedAt || null
  };
  if (study.createdAt) {
    estudo.criado_em = study.createdAt;
  }

  return { estudo: estudo, pdvs: pdvSplit.records, colabs: colabSplit.records };
}

/** Monta o objeto de estudo. Em modo leve (listas) as linhas viram vetores vazios só com o tamanho certo. */
function sbRecordToStudy(row, pdvRecords, colabRecords) {
  var mapa = row.mapa_colunas || {};
  var study = Object.assign({}, row.dados || {});

  study.id = row.id;
  study.fileName = row.arquivo;
  study.createdAt = row.criado_em;
  if (row.colunas !== null && row.colunas !== undefined) {
    study.columns = row.colunas;
  }
  study[mapa.nomeKey || "studyName"] = row.nome;

  if (row.tipo !== "Vendas") {
    study.type = row.tipo;
    study.client = row.cliente;
    study.trashed = row.lixeira;
    study.trashedAt = row.lixeira_em;
  }

  if (mapa.pdvKey) {
    study[mapa.pdvKey] = pdvRecords
      ? sbJoinItems(pdvRecords, SB_PDV_FIELDS, mapa.pdv)
      : new Array(row.total_pdvs || 0);
  }
  if (mapa.hasEmployees) {
    study.employees = colabRecords
      ? sbJoinItems(colabRecords, SB_COLAB_FIELDS, mapa.colab)
      : new Array(row.total_colabs || 0);
  }
  return study;
}

/* ---------- Leitura e gravação dos filhos (pdvs / colaboradores) ---------- */

function sbFetchChildren(table, estudoId) {
  var all = [];
  function page(from) {
    return sbRun(function () {
      return sb
        .from(table)
        .select("*")
        .eq("estudo_id", estudoId)
        .order("posicao", { ascending: true })
        .range(from, from + SB_PAGE - 1);
    }).then(function (rows) {
      all = all.concat(rows);
      return rows.length === SB_PAGE ? page(from + SB_PAGE) : all;
    });
  }
  return page(0);
}

/**
 * Grava só os registros que mudaram em relação a `cached` (JSONs da última
 * sincronização) e apaga os que sobraram além do novo tamanho.
 * Devolve os novos JSONs, para virarem o próximo `cached`.
 */
function sbSyncChildren(table, estudoId, records, cached, forceAll) {
  var jsons = records.map(function (record) {
    return JSON.stringify(record);
  });

  var chunks = [];
  var current = [];
  records.forEach(function (record, index) {
    if (forceAll || !cached || cached[index] !== jsons[index]) {
      current.push(Object.assign({ estudo_id: estudoId }, record));
      if (current.length >= SB_CHUNK) {
        chunks.push(current);
        current = [];
      }
    }
  });
  if (current.length > 0) {
    chunks.push(current);
  }

  var tasks = chunks.map(function (chunk) {
    return function () {
      return sbRun(function () {
        return sb.from(table).upsert(chunk, { onConflict: "estudo_id,posicao" });
      });
    };
  });

  return sbRunInGroups(tasks, SB_CONCURRENCY)
    .then(function () {
      if (!cached || forceAll || cached.length > records.length) {
        return sbRun(function () {
          return sb.from(table).delete().eq("estudo_id", estudoId).gte("posicao", records.length);
        });
      }
    })
    .then(function () {
      return jsons;
    });
}

function sbSyncStudyChildren(estudoId, parts) {
  var cache = sbCache[estudoId];
  var metaJson = JSON.stringify(parts.estudo.mapa_colunas);
  var force = !cache || cache.meta !== metaJson;

  return sbSyncChildren("pdvs", estudoId, parts.pdvs, cache && cache.pdvs, force)
    .then(function (pdvJsons) {
      return sbSyncChildren("colaboradores", estudoId, parts.colabs, cache && cache.colabs, force).then(
        function (colabJsons) {
          sbCache[estudoId] = { meta: metaJson, pdvs: pdvJsons, colabs: colabJsons };
        }
      );
    });
}

/** Guarda no cache o que acabou de ser lido do banco (para a próxima gravação ser incremental). */
function sbRememberLoaded(study, forcedType) {
  var parts = sbStudyToRecord(study, forcedType);
  sbCache[study.id] = {
    meta: JSON.stringify(parts.estudo.mapa_colunas),
    pdvs: parts.pdvs.map(function (record) { return JSON.stringify(record); }),
    colabs: parts.colabs.map(function (record) { return JSON.stringify(record); })
  };
}

/* ---------- Estudos: criar / ler / atualizar / excluir ---------- */

function sbInsertStudy(study, forcedType) {
  var parts = sbStudyToRecord(study, forcedType);

  return sbEnqueueWrite(function () {
    return sbRun(function () {
      return sb.from("estudos").insert(parts.estudo).select("id").single();
    }).then(function (created) {
      var id = created.id;
      return sbSyncStudyChildren(id, parts)
        .then(function () {
          return id;
        })
        .catch(function (error) {
          delete sbCache[id];
          return sbRun(function () {
            return sb.from("estudos").delete().eq("id", id);
          }).then(
            function () { throw error; },
            function () { throw error; }
          );
        });
    });
  });
}

function sbLoadStudy(id) {
  return sbRun(function () {
    return sb.from("estudos").select("*").eq("id", id).maybeSingle();
  }).then(function (row) {
    if (!row) {
      return undefined;
    }
    return Promise.all([sbFetchChildren("pdvs", id), sbFetchChildren("colaboradores", id)]).then(function (lists) {
      var study = sbRecordToStudy(row, lists[0], lists[1]);
      sbRememberLoaded(study, row.tipo === "Vendas" ? "Vendas" : undefined);
      return study;
    });
  });
}

function sbUpdateStudy(study, forcedType) {
  if (typeof isReadOnlyMode !== "undefined" && isReadOnlyMode) {
    return Promise.resolve(study);
  }
  if (study.id === undefined || study.id === null) {
    return Promise.reject(new Error("Estudo sem id."));
  }

  var parts = sbStudyToRecord(study, forcedType);
  var patch = Object.assign({}, parts.estudo, { atualizado_em: new Date().toISOString() });
  delete patch.criado_em;

  return sbEnqueueWrite(function () {
    return sbRun(function () {
      return sb.from("estudos").update(patch).eq("id", study.id);
    }).then(function () {
      return sbSyncStudyChildren(study.id, parts);
    });
  });
}

function sbListStudies(filter) {
  return sbRun(function () {
    var query = sb.from("estudos").select(SB_LIGHT_COLUMNS + (filter.withDados ? ",dados" : ""));
    if (filter.tipo) {
      query = query.eq("tipo", filter.tipo);
    }
    if (filter.tipos) {
      query = query.in("tipo", filter.tipos);
    }
    query = query.eq("lixeira", Boolean(filter.lixeira));
    return query.order(filter.lixeira ? "lixeira_em" : "criado_em", { ascending: false });
  }).then(function (rows) {
    return rows.map(function (row) {
      return sbRecordToStudy(row, null, null);
    });
  });
}

/**
 * Salva um novo estudo (importação de planilha) e devolve o id gerado.
 * study = { type, client, studyName, fileName, columns, rows | pdvRows, createdAt }
 */
function addStudy(study) {
  return sbInsertStudy(study);
}

/** Estudos NÃO enviados à lixeira de uma classificação, do mais recente ao mais antigo (modo leve: sem as linhas). */
function getStudiesByType(type) {
  return sbListStudies({ tipo: type });
}

/** Todos os estudos fora da lixeira, em modo leve (use getStudyById para carregar as linhas). */
function getAllStudies() {
  return sbListStudies({ tipos: ["Operacional", "Comercial", "Downtrade"] });
}

/** Estudos na lixeira, do mais recente ao mais antigo. */
function getTrashedStudies() {
  return sbListStudies({ lixeira: true, tipos: ["Operacional", "Comercial", "Downtrade"] });
}

function sbSetTrash(id, trashed) {
  return sbEnqueueWrite(function () {
    return sbRun(function () {
      return sb
        .from("estudos")
        .update({ lixeira: trashed, lixeira_em: trashed ? new Date().toISOString() : null })
        .eq("id", id);
    });
  });
}

/** Envia para a lixeira em vez de apagar. */
function trashStudy(id) {
  return sbSetTrash(id, true);
}

/** Tira da lixeira. */
function restoreStudy(id) {
  return sbSetTrash(id, false);
}

/** Estudo completo (com lojas, colaboradores, setores...) ou undefined. */
function getStudyById(id) {
  return sbLoadStudy(id);
}

/**
 * Grava alterações de um estudo existente (precisa ter id).
 *
 * `isReadOnlyMode` é definido por js/mapa.js quando a página foi aberta por
 * link externo; nesse modo nada é gravado.
 */
function updateStudy(study) {
  return sbUpdateStudy(study);
}

/** Exclui definitivamente (lojas e colaboradores vão junto, por cascata). */
function deleteStudy(id) {
  return sbEnqueueWrite(function () {
    delete sbCache[id];
    return sbRun(function () {
      return sb.from("estudos").delete().eq("id", id);
    });
  });
}

/* ---------- Clientes digitados pelo usuário ---------- */

function addCustomClient(name) {
  return sbRun(function () {
    return sb.from("clientes").upsert({ nome: name }, { onConflict: "nome" });
  }).then(function () {});
}

function getCustomClients() {
  return sbRun(function () {
    return sb.from("clientes").select("nome").order("nome", { ascending: true });
  }).then(function (rows) {
    return rows.map(function (row) {
      return row.nome;
    });
  });
}
