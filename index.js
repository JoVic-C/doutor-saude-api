const express = require("express");
const config = require("./src/config");
const realclinic = require("./src/services/realclinic");
const maischat = require("./src/services/maischat");
const { buscarTemplateOrientacao, buscarOrientacaoTexto } = require("./src/services/sheets");
const scheduler = require("./src/scheduler");
const { contextoRequisicao, registrarAcaoAgendamento } = require("./src/auditoria");
const { montarUrlParams, montarUrlParamsAgendamento, validarLink } = require("./src/linkAcao");
const {
  formatarParaRealclinic,
  formatarCelular,
  extrairDiaMes,
  handleError,
  escaparHtml,
  paginaResposta,
  paginaConfirmacaoAcao,
  dividirTexto,
} = require("./src/helpers");

const app = express();
app.use(express.json());

// ─── Middleware de Log ────────────────────────────────────────────────────────
app.use((req, res, next) => {
  const inicio = Date.now();
  const timestamp = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  console.log(`\n[${timestamp}] ${req.method} ${req.path}`);
  if (req.body && Object.keys(req.body).length > 0) console.log("  Body:", JSON.stringify(req.body));
  if (req.query && Object.keys(req.query).length > 0) console.log("  Query:", JSON.stringify(req.query));
  const originalJson = res.json.bind(res);
  res.json = (data) => {
    console.log(`  Status: ${res.statusCode} | ${Date.now() - inicio}ms | sucesso: ${data?.sucesso ?? "-"}`);
    return originalJson(data);
  };
  next();
});

// ─── Rotas: básicas ──────────────────────────────────────────────────────────

app.get("/ping", (_, res) => res.json({ pong: true }));
app.get("/health", (_, res) => res.json({ status: "ok" }));

// ─── Rotas: paciente ─────────────────────────────────────────────────────────

/**
 * POST /paciente/celular
 * Body: { "NumeroCelular": "554884077687" }
 */
app.post("/paciente/celular", async (req, res) => {
  const { NumeroCelular } = req.body;
  if (!NumeroCelular) return res.status(400).json({ sucesso: false, mensagem: "O campo 'NumeroCelular' é obrigatório." });
  try {
    const paciente = await realclinic.buscarPacientePorCelular(formatarParaRealclinic(NumeroCelular));
    return res.status(200).json({ sucesso: true, paciente });
  } catch (error) {
    return handleError(error, res);
  }
});

/**
 * POST /paciente/agendamentos
 * Body: { "NumeroCelular": "554884077687" }
 */
app.post("/paciente/agendamentos", async (req, res) => {
  const { NumeroCelular } = req.body;
  if (!NumeroCelular) return res.status(400).json({ sucesso: false, mensagem: "O campo 'NumeroCelular' é obrigatório." });

  let idPaciente = null;
  try {
    const paciente = await realclinic.buscarPacientePorCelular(formatarParaRealclinic(NumeroCelular));
    idPaciente = paciente?.Id;
  } catch (e) {
    return handleError(e, res);
  }

  if (!idPaciente) return res.status(404).json({ sucesso: false, mensagem: "Paciente não encontrado." });

  try {
    const agendamentos = await realclinic.buscarAgendamentosPaciente(idPaciente);
    if (agendamentos.length === 0) return res.status(404).json({ sucesso: false, mensagem: "Nenhum agendamento encontrado." });

    const ultimo = agendamentos[agendamentos.length - 1];
    return res.status(200).json({
      sucesso: true,
      agendamento: {
        IdAgendamento: ultimo.IdAgendamento,
        Data: ultimo.Data,
        NomeProcedimento: ultimo.NomeProcedimento,
        NomeProfissional: ultimo.NomeProfissional,
        NomeEspecialidade: ultimo.NomeEspecialidade,
        NomeConvenio: ultimo.NomeConvenio,
        NomePlano: ultimo.NomePlano,
        NomeUnidade: ultimo.NomeUnidade,
      },
    });
  } catch (error) {
    return handleError(error, res);
  }
});

// ─── Rotas: agendamento ──────────────────────────────────────────────────────

/**
 * POST /agendamento/enviar-confirmacao
 * Body: { "NumeroCelular": "554884077687" }
 */
app.post("/agendamento/enviar-confirmacao", async (req, res) => {
  const { NumeroCelular } = req.body;
  if (!NumeroCelular) return res.status(400).json({ sucesso: false, mensagem: "O campo 'NumeroCelular' é obrigatório." });

  let idPaciente = null;
  try {
    const paciente = await realclinic.buscarPacientePorCelular(formatarParaRealclinic(NumeroCelular));
    idPaciente = paciente?.Id;
  } catch (e) {
    return handleError(e, res);
  }

  if (!idPaciente) return res.status(404).json({ sucesso: false, mensagem: "Paciente não encontrado." });

  let agendamento = null;
  try {
    const lista = await realclinic.buscarAgendamentosPaciente(idPaciente);
    if (lista.length === 0) return res.status(404).json({ sucesso: false, mensagem: "Nenhum agendamento encontrado." });
    agendamento = lista[lista.length - 1];
  } catch (e) {
    return handleError(e, res);
  }

  const destination     = formatarCelular(NumeroCelular);
  const nomePaciente    = agendamento.NomePaciente || "Paciente";
  const nomeProfissional = agendamento.NomeProfissional || "";
  const nomeProc        = agendamento.NomeProcedimento || "";
  const { dia, mes }    = extrairDiaMes(agendamento.Data);
  const horario         = agendamento.Data
    ? new Date(agendamento.Data).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })
    : "";
  const codigo          = agendamento.IdAgendamento || "";
  const celularDestino  = formatarParaRealclinic(NumeroCelular);

  const dadosLink = {
    codigo, celular: celularDestino, nome: nomePaciente, data: `${dia}/${mes}`, horario, prof: nomeProfissional, proc: nomeProc,
  };
  const urlParams = montarUrlParams("confirmar", dadosLink);
  const urlParamsCancelar = montarUrlParams("cancelar", dadosLink);

  try {
    const response = await maischat.enviarConfirmacao(destination, {
      nomePaciente, dia, mes, horario, nomeProfissional, urlParams, urlParamsCancelar,
    });
    return res.status(200).json({
      sucesso: true,
      mensagem: "Template de confirmação enviado!",
      destination,
      paciente: { nomePaciente, nomeProfissional, nomeProc, dia, mes, horario, codigo },
      msgId: response.data?.data?.msgId,
    });
  } catch (error) {
    return handleError(error, res);
  }
});

/**
 * POST /agendamento/enviar-confirmacoes
 * Envia template de confirmação em lote para todos os agendamentos de uma data.
 * Body: { "DataAgendamento": "2026-04-17T00:00:00Z" }
 */
app.post("/agendamento/enviar-confirmacoes", async (req, res) => {
  const { DataAgendamento } = req.body;
  if (!DataAgendamento) return res.status(400).json({ sucesso: false, mensagem: "O campo 'DataAgendamento' é obrigatório." });

  const data = new Date(DataAgendamento);
  if (isNaN(data.getTime())) return res.status(400).json({ sucesso: false, mensagem: "Formato de data inválido." });

  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  data.setHours(0, 0, 0, 0);
  if (data < hoje) return res.status(400).json({ sucesso: false, mensagem: "Não são aceitos horários retroativos." });

  let agendamentos = [];
  try {
    agendamentos = await realclinic.listarAgendamentosPorData(DataAgendamento);
  } catch (error) {
    return handleError(error, res);
  }

  if (agendamentos.length === 0) {
    return res.status(200).json({ sucesso: true, mensagem: "Nenhum agendamento encontrado.", total: 0, totalEnviados: 0, totalFalhas: 0, enviados: [], falhas: [] });
  }

  const enviados = [];
  const falhas = [];

  for (const ag of agendamentos) {
    const { NomePaciente, Horario, NomeProfissional, DataAgendamento: DataAg, Codigo, NumeroTelefone } = ag;
    try {
      if (!NumeroTelefone) { falhas.push({ Codigo, NomePaciente, motivo: "NumeroTelefone não encontrado." }); continue; }

      const destination  = formatarCelular(NumeroTelefone);
      const { dia, mes } = extrairDiaMes(DataAg || DataAgendamento);
      const urlParams         = montarUrlParamsAgendamento("confirmar", ag, DataAg || DataAgendamento);
      const urlParamsCancelar = montarUrlParamsAgendamento("cancelar", ag, DataAg || DataAgendamento);

      const resultado = await maischat.enviarConfirmacao(destination, {
        nomePaciente: NomePaciente,
        dia, mes,
        horario: Horario,
        nomeProfissional: NomeProfissional,
        urlParams,
        urlParamsCancelar,
      });

      if (resultado?.data?.data?.status === false) {
        falhas.push({ Codigo, NomePaciente, motivo: resultado.data.data.message });
      } else {
        enviados.push({ Codigo, NomePaciente, destination, msgId: resultado?.data?.data?.msgId });
      }
    } catch (err) {
      falhas.push({ Codigo, NomePaciente, motivo: err.response?.data?.message || err.message });
    }
  }

  return res.status(200).json({ sucesso: true, total: agendamentos.length, totalEnviados: enviados.length, totalFalhas: falhas.length, enviados, falhas });
});

/**
 * POST /agendamento/enviar-lembretes
 * Envia template de lembrete em lote para todos os agendamentos de uma data
 * (o lembrete sai antes da confirmação, então não filtra por Status).
 * Body: { "DataAgendamento": "2026-04-17T00:00:00Z" }
 */
app.post("/agendamento/enviar-lembretes", async (req, res) => {
  const { DataAgendamento } = req.body;
  if (!DataAgendamento) return res.status(400).json({ sucesso: false, mensagem: "O campo 'DataAgendamento' é obrigatório." });

  const data = new Date(DataAgendamento);
  if (isNaN(data.getTime())) return res.status(400).json({ sucesso: false, mensagem: "Formato de data inválido." });

  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  data.setHours(0, 0, 0, 0);
  if (data < hoje) return res.status(400).json({ sucesso: false, mensagem: "Não são aceitos horários retroativos." });

  let agendamentos = [];
  try {
    agendamentos = await realclinic.listarAgendamentosPorData(DataAgendamento);
  } catch (error) {
    return handleError(error, res);
  }

  if (agendamentos.length === 0) {
    return res.status(200).json({ sucesso: true, mensagem: "Nenhum agendamento encontrado.", total: 0, totalEnviados: 0, totalFalhas: 0, enviados: [], falhas: [] });
  }

  const enviados = [];
  const falhas = [];

  for (const ag of agendamentos) {
    const { NomePaciente, Horario, NomeProfissional, DataAgendamento: DataAg, Codigo, NumeroTelefone } = ag;
    try {
      if (!NumeroTelefone) { falhas.push({ Codigo, NomePaciente, motivo: "NumeroTelefone não encontrado." }); continue; }

      const destination = formatarCelular(NumeroTelefone);
      const { dia, mes } = extrairDiaMes(DataAg || DataAgendamento);

      const resultado = await maischat.enviarLembrete(destination, {
        nomePaciente: NomePaciente,
        dataFormatada: `${dia}/${mes}`,
        horario: Horario,
        nomeProfissional: NomeProfissional,
      });

      if (resultado?.data?.data?.status === false) {
        falhas.push({ Codigo, NomePaciente, motivo: resultado.data.data.message });
      } else {
        enviados.push({ Codigo, NomePaciente, destination, msgId: resultado?.data?.data?.msgId });
      }
    } catch (err) {
      falhas.push({ Codigo, NomePaciente, motivo: err.response?.data?.message || err.message });
    }
  }

  return res.status(200).json({ sucesso: true, total: agendamentos.length, totalEnviados: enviados.length, totalFalhas: falhas.length, enviados, falhas });
});

/**
 * POST /agendamento/listagem-por-data
 * Body: { "DataAgendamento": "2026-04-17T00:00:00Z" }
 */
app.post("/agendamento/listagem-por-data", async (req, res) => {
  const { DataAgendamento } = req.body;
  if (!DataAgendamento) return res.status(400).json({ sucesso: false, mensagem: "O campo 'DataAgendamento' é obrigatório." });
  const data = new Date(DataAgendamento);
  if (isNaN(data.getTime())) return res.status(400).json({ sucesso: false, mensagem: "Formato de data inválido." });
  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  data.setHours(0, 0, 0, 0);
  if (data < hoje) return res.status(400).json({ sucesso: false, mensagem: "Não são aceitos horários retroativos." });
  try {
    const agendamentos = await realclinic.listarAgendamentosPorData(DataAgendamento);
    return res.status(200).json({ sucesso: true, agendamentos });
  } catch (error) {
    return handleError(error, res);
  }
});

/**
 * POST /agendamento/cancelar-agendamento
 * Body: { "codigo": 398459 }
 */
app.post("/agendamento/cancelar-agendamento", async (req, res) => {
  const { codigo } = req.body;
  if (!codigo) return res.status(400).json({ sucesso: false, mensagem: "O campo 'codigo' é obrigatório." });
  try {
    await realclinic.cancelarAgendamento(codigo);
    return res.status(200).json({ sucesso: true, mensagem: "Agendamento cancelado com sucesso!", codigo });
  } catch (error) {
    return handleError(error, res);
  }
});

/**
 * POST /agendamento/confirmar-e-orientar
 * Body: { "codigo": 398459, "celular": "48984077687", "proc": "USG..." }
 */
app.post("/agendamento/confirmar-e-orientar", async (req, res) => {
  const { codigo, celular, proc } = req.body;
  if (!codigo) return res.status(400).json({ sucesso: false, mensagem: "O campo 'codigo' é obrigatório." });
  if (!celular) return res.status(400).json({ sucesso: false, mensagem: "O campo 'celular' é obrigatório." });

  try {
    await realclinic.confirmarAgendamento(codigo);
    console.log(`Agendamento ${codigo} confirmado!`);
  } catch (e) {
    console.log("Erro ao confirmar:", e.response?.data || e.message);
  }

  let templateName = null;
  try {
    templateName = await buscarTemplateOrientacao(null, proc);
  } catch (e) {
    console.log("Erro ao buscar template da orientação:", e.message);
  }
  if (!templateName) return res.status(404).json({ sucesso: false, mensagem: "Orientação não encontrada para este procedimento." });

  try {
    const destination = formatarCelular(celular);
    const response = await maischat.enviarOrientacaoTemplate(destination, templateName, {
      ...contextoRequisicao(req),
      codigo,
      procedimento: proc,
    });
    return res.status(200).json({
      sucesso: true,
      mensagem: "Agendamento confirmado e orientação enviada!",
      destination,
      templateName,
      msgId: response.data?.data?.msgId,
    });
  } catch (error) {
    return handleError(error, res);
  }
});

// ─── Rotas: confirmação/cancelamento via botão do template ───────────────────

// O GET apenas exibe uma página pedindo que a pessoa confirme a ação; a alteração no
// agendamento só acontece no POST do formulário. Isso impede que robôs que abrem o link
// (crawler do WhatsApp/Meta, antivírus, pré-carregamento) confirmem ou cancelem sozinhos.

const COR_CONFIRMAR = "#0a6e4e";
const COR_CANCELAR = "#c0392b";
const COR_ALERTA = "#f59e0b";

function lerLink(req, actionDaRota) {
  const { codigo, celular, nome, horario, prof, data, proc, sig } = req.query;
  const action = actionDaRota || req.query.action;
  return { codigo, celular, nome, horario, prof, data, proc, sig, action };
}

function descreverConsulta({ data, horario, prof }) {
  const profissional = prof ? ` com <strong>${escaparHtml(prof)}</strong>` : "";
  return `do dia <strong>${escaparHtml(data || "--")}</strong> às <strong>${escaparHtml(horario || "--")}</strong>${profissional}`;
}

function auditarLink(req, link, etapa, resultado, motivo) {
  registrarAcaoAgendamento({
    ...contextoRequisicao(req),
    etapa,
    action: link.action,
    codigo: link.codigo,
    celular: link.celular,
    resultado,
    ...(motivo ? { motivo } : {}),
  });
}

function responderLinkInvalido(res) {
  return res.status(400).send(paginaResposta("⚠️", "Link inválido", "Este link não é válido. Entre em contato com a clínica.", COR_ALERTA));
}

function exibirPaginaAcao(actionDaRota) {
  return (req, res) => {
    res.set("Cache-Control", "no-store");
    const link = lerLink(req, actionDaRota);

    if (!actionDaRota && !link.action) {
      return res.send(paginaResposta("⚠️", "Página não encontrada", "Acesse esta página apenas pelo link recebido no WhatsApp.", COR_ALERTA));
    }

    const validacao = validarLink(link);
    if (!validacao.ok) {
      auditarLink(req, link, "pagina", "rejeitado", validacao.motivo);
      return responderLinkInvalido(res);
    }
    auditarLink(req, link, "pagina", "exibida", validacao.semAssinatura ? "sem_assinatura" : undefined);

    const saudacao = `Olá, ${escaparHtml(link.nome || "paciente")}!`;
    if (link.action === "confirmar") {
      return res.send(paginaConfirmacaoAcao("🗓️", "Confirmar consulta", `${saudacao} Deseja confirmar sua consulta ${descreverConsulta(link)}?`, COR_CONFIRMAR, "Sim, confirmar consulta"));
    }
    return res.send(paginaConfirmacaoAcao("⚠️", "Cancelar consulta", `${saudacao} Deseja realmente cancelar sua consulta ${descreverConsulta(link)}?`, COR_CANCELAR, "Sim, cancelar consulta"));
  };
}

async function enviarOrientacaoAposConfirmar(req, link) {
  let texto = null;
  try {
    texto = await buscarOrientacaoTexto(null, link.proc);
  } catch (e) {
    console.log("Erro ao buscar texto da orientação:", e.message);
    return false;
  }
  if (!texto) {
    console.log(`Sem orientação cadastrada na planilha para: ${link.proc}`);
    return false;
  }
  try {
    await maischat.enviarOrientacaoComTexto(formatarCelular(link.celular), dividirTexto(texto), {
      ...contextoRequisicao(req),
      codigo: link.codigo,
      procedimento: link.proc,
    });
    return true;
  } catch (e) {
    console.log("Erro ao enviar orientação:", e.response?.data || e.message);
    return false;
  }
}

async function confirmarViaLink(req, res, link) {
  try {
    await realclinic.confirmarAgendamento(link.codigo);
  } catch (e) {
    auditarLink(req, link, "acao", "erro", e.response?.status ? `realclinic_${e.response.status}` : e.message);
    return res.status(502).send(paginaResposta("⚠️", "Não foi possível confirmar", "Tivemos um problema ao confirmar sua consulta. Por favor, entre em contato com a clínica.", COR_ALERTA));
  }
  auditarLink(req, link, "acao", "confirmado");

  const orientacaoEnviada = await enviarOrientacaoAposConfirmar(req, link);
  const complemento = orientacaoEnviada ? "<br><br>As orientações foram enviadas para o seu WhatsApp." : "";
  return res.send(paginaResposta("✅", "Consulta confirmada!", `Olá, ${escaparHtml(link.nome || "paciente")}! Sua consulta ${descreverConsulta(link)} foi confirmada.${complemento}`, COR_CONFIRMAR));
}

async function cancelarViaLink(req, res, link) {
  try {
    await realclinic.cancelarAgendamento(link.codigo);
  } catch (e) {
    auditarLink(req, link, "acao", "erro", e.response?.status ? `realclinic_${e.response.status}` : e.message);
    return res.status(502).send(paginaResposta("⚠️", "Não foi possível cancelar", "Tivemos um problema ao cancelar sua consulta. Por favor, entre em contato com a clínica.", COR_ALERTA));
  }
  auditarLink(req, link, "acao", "cancelado");
  return res.send(paginaResposta("❌", "Consulta cancelada.", `Sua consulta ${descreverConsulta(link)} foi cancelada.<br><br>Entre em contato para reagendar.`, COR_CANCELAR));
}

function executarAcao(actionDaRota) {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    const link = lerLink(req, actionDaRota);
    const validacao = validarLink(link);
    if (!validacao.ok) {
      auditarLink(req, link, "acao", "rejeitado", validacao.motivo);
      return responderLinkInvalido(res);
    }
    if (link.action === "confirmar") return confirmarViaLink(req, res, link);
    return cancelarViaLink(req, res, link);
  };
}

/**
 * GET /confirmar | /cancelar | /?action=confirmar|cancelar
 * Aberto pelo botão do template. Só exibe a página de confirmação da ação (não altera nada).
 */
app.get("/confirmar", exibirPaginaAcao("confirmar"));
app.get("/cancelar", exibirPaginaAcao("cancelar"));
app.get("/", exibirPaginaAcao(null));

/**
 * POST /confirmar | /cancelar | /?action=confirmar|cancelar
 * Enviado pelo formulário da página acima. Valida a assinatura do link e executa a ação.
 */
app.post("/confirmar", executarAcao("confirmar"));
app.post("/cancelar", executarAcao("cancelar"));
app.post("/", executarAcao(null));

// ─── Rotas: orientação ───────────────────────────────────────────────────────

/**
 * POST /orientacao/enviar
 * Envia o template de orientação (sem variáveis) para o paciente.
 * Body: { "celular": "48984077687", "proc": "USG - ABDOME TOTAL" }
 */
app.post("/orientacao/enviar", async (req, res) => {
  const { celular, proc, idProc } = req.body;
  if (!celular) return res.status(400).json({ sucesso: false, mensagem: "O campo 'celular' é obrigatório." });
  if (!proc && !idProc) return res.status(400).json({ sucesso: false, mensagem: "Informe 'proc' ou 'idProc'." });

  let templateName = null;
  try {
    templateName = await buscarTemplateOrientacao(idProc, proc);
  } catch (e) {
    console.log("Erro ao buscar template da orientação:", e.message);
  }

  if (!templateName) return res.status(404).json({ sucesso: false, mensagem: "Orientação não encontrada para este procedimento." });

  try {
    const destination = formatarCelular(celular);
    const response = await maischat.enviarOrientacaoTemplate(destination, templateName, {
      ...contextoRequisicao(req),
      procedimento: proc,
      idProcedimento: idProc,
    });
    return res.status(200).json({ sucesso: true, mensagem: "Orientação enviada!", destination, templateName, msgId: response.data?.data?.msgId });
  } catch (error) {
    console.log("Erro completo MaisChat:", JSON.stringify(error.response?.data, null, 2));
    return handleError(error, res);
  }
});

/**
 * POST /orientacao/enviar-texto
 * Envia o template único (config.templates.orientacao = confirmacao_e_orientacao_v2)
 * preenchendo as 6 variáveis de body com o texto da coluna "Orientação" da planilha.
 * Body: { "celular": "48984077687", "proc": "USG - ABDOME TOTAL", "idProc": 16072 }
 */
app.post("/orientacao/enviar-texto", async (req, res) => {
  const { celular, proc, idProc } = req.body;
  if (!celular) return res.status(400).json({ sucesso: false, mensagem: "O campo 'celular' é obrigatório." });
  if (!proc && !idProc) return res.status(400).json({ sucesso: false, mensagem: "Informe 'proc' ou 'idProc'." });

  let texto = null;
  try {
    texto = await buscarOrientacaoTexto(idProc, proc);
  } catch (e) {
    console.log("Erro ao buscar texto da orientação:", e.message);
  }

  if (!texto) {
    return res.status(404).json({ sucesso: false, mensagem: "Orientação não encontrada para este procedimento." });
  }

  const partes = dividirTexto(texto);
  console.log(`Orientação dividida: ${partes.map((p, i) => `{{${i + 1}}}=${p.length}ch`).join(", ")}`);

  try {
    const destination = formatarCelular(celular);
    const response = await maischat.enviarOrientacaoComTexto(destination, partes, {
      ...contextoRequisicao(req),
      procedimento: proc,
      idProcedimento: idProc,
    });
    return res.status(200).json({
      sucesso: true,
      mensagem: "Orientação enviada!",
      destination,
      template: config.templates.orientacao,
      tamanhoTexto: texto.length,
      msgId: response.data?.data?.msgId,
    });
  } catch (error) {
    console.log("Erro completo MaisChat:", JSON.stringify(error.response?.data, null, 2));
    return handleError(error, res);
  }
});

/**
 * POST /orientacao/enviar-lote
 * Lista os agendamentos de uma data e dispara orientação (6 vars) para todos,
 * sem checar Status. Mais rápido (1 request por agendamento). Use quando quiser
 * mandar para todos do dia, mesmo quem ainda não confirmou.
 * Body: { "DataAgendamento": "2026-05-18T00:00:00Z" }
 */
app.post("/orientacao/enviar-lote", async (req, res) => {
  const { DataAgendamento } = req.body;
  if (!DataAgendamento) return res.status(400).json({ sucesso: false, mensagem: "O campo 'DataAgendamento' é obrigatório." });
  const data = new Date(DataAgendamento);
  if (isNaN(data.getTime())) return res.status(400).json({ sucesso: false, mensagem: "Formato de data inválido." });

  let agendamentos = [];
  try {
    agendamentos = await realclinic.listarAgendamentosPorData(DataAgendamento);
  } catch (error) {
    return handleError(error, res);
  }

  if (agendamentos.length === 0) {
    return res.status(200).json({ sucesso: true, total: 0, totalEnviados: 0, totalFalhas: 0, enviados: [], falhas: [] });
  }

  const enviados = [];
  const falhas = [];

  for (const ag of agendamentos) {
    const { Codigo, NomePaciente, NumeroTelefone, NomeProcedimento } = ag;

    if (!NumeroTelefone) {
      falhas.push({ Codigo, NomePaciente, motivo: "NumeroTelefone não encontrado." });
      continue;
    }

    let texto = null;
    try {
      texto = await buscarOrientacaoTexto(null, NomeProcedimento);
    } catch (e) {
      falhas.push({ Codigo, NomePaciente, motivo: `Erro ao buscar orientação: ${e.message}` });
      continue;
    }

    if (!texto) {
      falhas.push({ Codigo, NomePaciente, motivo: `Sem orientação cadastrada para "${NomeProcedimento}".` });
      continue;
    }

    try {
      const destination = formatarCelular(NumeroTelefone);
      const partes = dividirTexto(texto);
      const resultado = await maischat.enviarOrientacaoComTexto(destination, partes, {
        ...contextoRequisicao(req),
        codigo: Codigo,
        procedimento: NomeProcedimento,
      });
      if (resultado?.data?.data?.status === false) {
        falhas.push({ Codigo, NomePaciente, motivo: resultado.data.data.message });
      } else {
        enviados.push({ Codigo, NomePaciente, destination, tamanhoTexto: texto.length, msgId: resultado?.data?.data?.msgId });
      }
    } catch (err) {
      falhas.push({ Codigo, NomePaciente, motivo: err.response?.data?.message || err.message });
    }
  }

  return res.status(200).json({
    sucesso: true,
    total: agendamentos.length,
    totalEnviados: enviados.length,
    totalFalhas: falhas.length,
    enviados,
    falhas,
  });
});

/**
 * POST /orientacao/enviar-lote-confirmados
 * Lista os agendamentos de uma data, filtra os com Status === 4 (confirmados) e dispara
 * o template de orientação (6 vars) com o texto da planilha para cada um.
 * Body: { "DataAgendamento": "2026-05-18T00:00:00Z" }
 */
app.post("/orientacao/enviar-lote-confirmados", async (req, res) => {
  const { DataAgendamento } = req.body;
  if (!DataAgendamento) return res.status(400).json({ sucesso: false, mensagem: "O campo 'DataAgendamento' é obrigatório." });
  const data = new Date(DataAgendamento);
  if (isNaN(data.getTime())) return res.status(400).json({ sucesso: false, mensagem: "Formato de data inválido." });

  let agendamentos = [];
  try {
    agendamentos = await realclinic.listarAgendamentosPorData(DataAgendamento);
  } catch (error) {
    return handleError(error, res);
  }

  if (agendamentos.length === 0) {
    return res.status(200).json({ sucesso: true, total: 0, totalConfirmados: 0, totalEnviados: 0, totalFalhas: 0, enviados: [], falhas: [], naoConfirmados: [] });
  }

  const enviados = [];
  const falhas = [];
  const naoConfirmados = [];

  for (const ag of agendamentos) {
    const { Codigo, NomePaciente, NumeroTelefone, NomeProcedimento } = ag;

    let status = null;
    try {
      status = await realclinic.buscarStatusAgendamento(NumeroTelefone, Codigo, formatarParaRealclinic);
    } catch (e) {
      falhas.push({ Codigo, NomePaciente, motivo: `Erro ao consultar Status: ${e.response?.data?.message || e.message}` });
      continue;
    }

    if (status !== 4) {
      naoConfirmados.push({ Codigo, NomePaciente, status });
      continue;
    }

    if (!NumeroTelefone) {
      falhas.push({ Codigo, NomePaciente, motivo: "NumeroTelefone não encontrado." });
      continue;
    }

    let texto = null;
    try {
      texto = await buscarOrientacaoTexto(null, NomeProcedimento);
    } catch (e) {
      falhas.push({ Codigo, NomePaciente, motivo: `Erro ao buscar orientação: ${e.message}` });
      continue;
    }

    if (!texto) {
      falhas.push({ Codigo, NomePaciente, motivo: `Sem orientação cadastrada para "${NomeProcedimento}".` });
      continue;
    }

    try {
      const destination = formatarCelular(NumeroTelefone);
      const partes = dividirTexto(texto);
      const resultado = await maischat.enviarOrientacaoComTexto(destination, partes, {
        ...contextoRequisicao(req),
        codigo: Codigo,
        procedimento: NomeProcedimento,
      });
      if (resultado?.data?.data?.status === false) {
        falhas.push({ Codigo, NomePaciente, motivo: resultado.data.data.message });
      } else {
        enviados.push({ Codigo, NomePaciente, destination, tamanhoTexto: texto.length, msgId: resultado?.data?.data?.msgId });
      }
    } catch (err) {
      falhas.push({ Codigo, NomePaciente, motivo: err.response?.data?.message || err.message });
    }
  }

  return res.status(200).json({
    sucesso: true,
    total: agendamentos.length,
    totalConfirmados: enviados.length + falhas.filter(f => !f.motivo?.startsWith("Erro ao consultar Status")).length,
    totalEnviados: enviados.length,
    totalFalhas: falhas.length,
    totalNaoConfirmados: naoConfirmados.length,
    enviados,
    falhas,
    naoConfirmados,
  });
});

// ─── Inicialização ────────────────────────────────────────────────────────────

app.listen(config.port, () => {
  console.log(`Servidor rodando em http://localhost:${config.port}`);
  scheduler.iniciar();
});

// ─── Rotas: scheduler (disparo manual) ───────────────────────────────────────

/**
 * POST /scheduler/executar-confirmacoes
 * Dispara o job de confirmações imediatamente (sem esperar o cron).
 */
app.post("/scheduler/executar-confirmacoes", async (_req, res) => {
  try {
    const resultado = await scheduler.executarConfirmacoes();
    return res.status(200).json({ sucesso: true, ...resultado });
  } catch (error) {
    return handleError(error, res);
  }
});

/**
 * POST /scheduler/executar-lembretes
 * Dispara o job de lembretes imediatamente (sem esperar o cron).
 */
app.post("/scheduler/executar-lembretes", async (_req, res) => {
  try {
    const resultado = await scheduler.executarLembretes();
    return res.status(200).json({ sucesso: true, ...resultado });
  } catch (error) {
    return handleError(error, res);
  }
});
