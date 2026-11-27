// Trilha de auditoria dos envios de orientação.
//
// A orientação pode ser disparada por 5 caminhos diferentes (clique no botão do
// template, chamadas unitárias e chamadas em lote), todos acionáveis de fora da
// API. Este módulo registra, em uma linha JSON por envio, qual caminho originou
// a mensagem e quem fez a chamada, para que a origem de qualquer disparo possa
// ser identificada no log.

// Mantém DDI, DDD e os 4 últimos dígitos; o miolo vira asterisco (LGPD).
function mascararCelular(celular) {
  const digitos = String(celular ?? "").replace(/\D/g, "");
  if (digitos.length <= 4) return "***";
  if (digitos.length <= 8) return `${"*".repeat(digitos.length - 4)}${digitos.slice(-4)}`;
  return `${digitos.slice(0, 4)}${"*".repeat(digitos.length - 8)}${digitos.slice(-4)}`;
}

// Identifica a chamada HTTP que originou o envio: rota, ação, IP de origem e
// user-agent (revela se o acesso veio de uma pessoa ou de um robô/pré-carregador).
function contextoRequisicao(req) {
  if (!req) return { origem: "interno" };
  const encaminhado = req.headers?.["x-forwarded-for"];
  return {
    origem: `${req.method} ${req.path}`,
    acao: req.query?.action,
    ip: (typeof encaminhado === "string" ? encaminhado.split(",")[0].trim() : null) || req.ip,
    userAgent: req.get?.("user-agent"),
  };
}

function registrarOrientacao({ destination, template, resultado, erro, ...dados }) {
  const registro = {
    ts: new Date().toISOString(),
    ...dados,
    destination: mascararCelular(destination),
    template,
  };

  if (erro) {
    registro.status = "erro";
    registro.motivo = erro.response?.data?.message || erro.message;
  } else if (resultado?.data?.data?.status === false) {
    registro.status = "recusado";
    registro.motivo = resultado.data.data.message;
  } else {
    registro.status = "enviado";
    registro.msgId = resultado?.data?.data?.msgId;
  }

  console.log(`[Orientacao] ${JSON.stringify(registro)}`);
}

// Registra cada acesso aos links de confirmar/cancelar: abertura da página (GET),
// execução da ação (POST) e links rejeitados. Permite provar quem alterou o agendamento.
function registrarAcaoAgendamento({ celular, ...dados }) {
  const registro = {
    ts: new Date().toISOString(),
    ...dados,
    celular: mascararCelular(celular),
  };
  console.log(`[AcaoAgendamento] ${JSON.stringify(registro)}`);
}

module.exports = { mascararCelular, contextoRequisicao, registrarOrientacao, registrarAcaoAgendamento };
