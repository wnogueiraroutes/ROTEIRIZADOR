/* =========================================================
   EVER Routing System - Modelos de importação
   Gera a planilha em branco (só os cabeçalhos) a partir das MESMAS
   listas de colunas que a importação valida, para o modelo nunca
   ficar diferente do que o sistema aceita.
   ========================================================= */

/** abas: [{ nome: "Aba", colunas: [{ key }] }] */
function baixarModelo(nomeArquivo, abas) {
  var workbook = XLSX.utils.book_new();

  abas.forEach(function (aba) {
    var cabecalhos = aba.colunas.map(function (coluna) {
      return coluna.key;
    });
    var worksheet = XLSX.utils.aoa_to_sheet([cabecalhos]);
    worksheet["!cols"] = cabecalhos.map(function (cabecalho) {
      return { wch: Math.max(12, cabecalho.length + 2) };
    });
    XLSX.utils.book_append_sheet(workbook, worksheet, aba.nome);
  });

  XLSX.writeFile(workbook, nomeArquivo);
}

/** Base de lojas de um estudo do Menu Clientes (Operacional, Comercial ou Downtrade). */
function baixarModeloLojas(tipo) {
  var colunas = tipo === "Downtrade"
    ? DOWNTRADE_PDV_COLUMNS.concat(DOWNTRADE_PDV_OPTIONAL_COLUMNS)
    : STORE_COLUMNS;
  baixarModelo("EVER - Modelo Lojas - " + tipo + ".xlsx", [{ nome: "Lojas", colunas: colunas }]);
}

/** Roteirização Vendas: as 3 abas que a importação lê. */
function baixarModeloVendas() {
  baixarModelo("EVER - Modelo Vendas.xlsx", [
    { nome: "Pontos de Venda", colunas: VENDAS_PDV_COLUMNS.concat(VENDAS_PDV_OPTIONAL_COLUMNS) },
    { nome: "Rota", colunas: VENDAS_ROTA_COLUMNS },
    { nome: "Colaborador", colunas: VENDAS_COLABORADOR_COLUMNS }
  ]);
}

/** Colaboradores de um estudo. */
function baixarModeloColaboradores() {
  baixarModelo("EVER - Modelo Colaboradores.xlsx", [{ nome: "Colaboradores", colunas: EMPLOYEE_COLUMNS }]);
}
