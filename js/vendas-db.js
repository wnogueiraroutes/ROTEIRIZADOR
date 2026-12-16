/* =========================================================
   EVER Routing System - Roteirização Vendas (dados)

   Os estudos de Vendas ficam na MESMA tabela `estudos` do Supabase,
   com tipo = 'Vendas' (veja js/db.js, que é carregado junto). Os
   nomes das funções continuam os de antes.
   ========================================================= */

var VENDAS_TYPE = "Vendas";

function openVendasDatabase() {
  return openDatabase();
}

function addVendasStudy(study) {
  return sbInsertStudy(study, VENDAS_TYPE);
}

function updateVendasStudy(study) {
  return sbUpdateStudy(study, VENDAS_TYPE);
}

function getVendasStudyById(id) {
  return sbLoadStudy(id);
}

/** Lista leve: traz setores (para a contagem) e o tamanho de pdvRows, sem as lojas. */
function getAllVendasStudies() {
  return sbListStudies({ tipo: VENDAS_TYPE, withDados: true });
}

function deleteVendasStudy(id) {
  return deleteStudy(id);
}
