/* =========================================================
   EVER - Leitura do IndexedDB ANTIGO (somente para migração)

   Antes do Supabase, os dados ficavam em dois bancos do navegador:
   EverRoutingDB (studies, clients, users) e EverVendasDB (estudosVendas).
   Este arquivo só LÊ esses bancos, sem nunca criá-los nem alterá-los,
   e é usado apenas por migrar-dados.html.
   ========================================================= */

/** Lê todos os registros de uma store; devolve [] se o banco/store não existir neste endereço. */
function readLegacyStore(dbName, storeName) {
  var exists = indexedDB.databases
    ? indexedDB.databases().then(function (list) {
        return list.some(function (info) {
          return info.name === dbName;
        });
      })
    : Promise.resolve(true);

  return exists.then(function (found) {
    if (!found) {
      return [];
    }
    return new Promise(function (resolve, reject) {
      var request = indexedDB.open(dbName);
      request.onerror = function (event) {
        reject(event.target.error);
      };
      request.onsuccess = function (event) {
        var db = event.target.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.close();
          resolve([]);
          return;
        }
        var query = db.transaction(storeName, "readonly").objectStore(storeName).getAll();
        query.onsuccess = function (e) {
          db.close();
          resolve(e.target.result || []);
        };
        query.onerror = function (e) {
          db.close();
          reject(e.target.error);
        };
      };
    });
  });
}

function readLegacyAll() {
  return Promise.all([
    readLegacyStore("EverRoutingDB", "studies"),
    readLegacyStore("EverRoutingDB", "clients"),
    readLegacyStore("EverRoutingDB", "users"),
    readLegacyStore("EverVendasDB", "estudosVendas")
  ]).then(function (lists) {
    return { studies: lists[0], clients: lists[1], users: lists[2], vendas: lists[3] };
  });
}
