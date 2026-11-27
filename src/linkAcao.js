// Links de ação (confirmar/cancelar) enviados nos botões do template de confirmação.
//
// O link é aberto também por robôs (crawler do WhatsApp/Meta, antivírus, pré-carregamento
// do navegador). Por isso o GET nunca altera o agendamento: ele só mostra uma página
// pedindo que a pessoa confirme a ação, e a alteração acontece no POST do formulário.
//
// Cada link carrega uma assinatura HMAC sobre codigo|celular|action, impedindo que alguém
// troque o código para cancelar o agendamento de outro paciente ou transforme um link de
// confirmação em cancelamento.

const crypto = require("crypto");
const config = require("./config");
const { extrairDiaMes } = require("./helpers");

const ACOES = new Set(["confirmar", "cancelar"]);

function calcularAssinatura(codigo, celular, action) {
  return crypto
    .createHmac("sha256", config.links.secret)
    .update(`${codigo}|${celular}|${action}`)
    .digest("base64url");
}

function assinaturaValida(codigo, celular, action, sig) {
  if (typeof sig !== "string" || !sig) return false;
  const esperada = Buffer.from(calcularAssinatura(codigo, celular, action));
  const recebida = Buffer.from(sig);
  return esperada.length === recebida.length && crypto.timingSafeEqual(esperada, recebida);
}

// Monta a query string usada como parâmetro dinâmico do botão (a URL base é fixa no template).
function montarUrlParams(action, { codigo, celular, nome, data, horario, prof, proc }) {
  const params = new URLSearchParams({
    codigo: String(codigo ?? ""),
    celular: String(celular ?? ""),
    nome: nome || "",
    data: data || "",
    horario: horario || "",
    prof: prof || "",
    proc: proc || "",
    action,
  });
  if (config.links.secret) params.set("sig", calcularAssinatura(codigo, celular, action));
  return `?${params.toString()}`;
}

// Atalho para os itens de ListagemAgendamentoData (lote e scheduler).
function montarUrlParamsAgendamento(action, ag, DataAgendamento) {
  const { dia, mes } = extrairDiaMes(DataAgendamento);
  return montarUrlParams(action, {
    codigo: ag.Codigo,
    celular: ag.NumeroTelefone,
    nome: ag.NomePaciente,
    data: `${dia}/${mes}`,
    horario: ag.Horario,
    prof: ag.NomeProfissional,
    proc: ag.NomeProcedimento,
  });
}

// Valida os parâmetros recebidos pelo link. Retorna { ok: true } ou { ok: false, motivo }.
function validarLink({ codigo, celular, action, sig }) {
  if (!ACOES.has(action)) return { ok: false, motivo: "acao_invalida" };
  if (!codigo || !/^\d+$/.test(String(codigo))) return { ok: false, motivo: "codigo_invalido" };
  if (!celular) return { ok: false, motivo: "celular_ausente" };

  if (!config.links.secret) return { ok: true };
  if (assinaturaValida(codigo, celular, action, sig)) return { ok: true };
  // Período de transição: links enviados antes da assinatura existir não têm `sig`.
  if (!sig && config.links.aceitarSemAssinatura) return { ok: true, semAssinatura: true };
  return { ok: false, motivo: "assinatura_invalida" };
}

module.exports = { montarUrlParams, montarUrlParamsAgendamento, validarLink };
