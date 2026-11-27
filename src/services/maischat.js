const axios = require("axios");
const config = require("../config");
const { registrarOrientacao } = require("../auditoria");

async function enviarTemplate(payload) {
  return axios.post(
    `${config.maischat.baseUrl}/template/send/wppCloudAPI`,
    payload,
    { headers: { "Content-Type": "application/json", authorization: `Bearer ${config.maischat.token}` } }
  );
}

function payloadBase(destination) {
  return {
    type: "apiTemplate",
    broker: "wppCloudAPI",
    appId: config.whatsapp.appId,
    source: config.whatsapp.source,
    destination,
    token: config.whatsapp.token,
  };
}

async function enviarConfirmacao(destination, { nomePaciente, dia, mes, horario, nomeProfissional, urlParams, urlParamsCancelar }) {
  const components = [
    {
      type: "body",
      parameters: [
        { type: "text", text: nomePaciente },
        { type: "text", text: dia },
        { type: "text", text: mes },
        { type: "text", text: horario },
        { type: "text", text: nomeProfissional },
      ],
    },
    { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: urlParams }] },
  ];
  if (urlParamsCancelar) {
    components.push({ type: "button", sub_type: "url", index: "1", parameters: [{ type: "text", text: urlParamsCancelar }] });
  }
  return enviarTemplate({
    ...payloadBase(destination),
    template: {
      name: config.templates.confirmacao,
      language: config.templates.language,
      components,
    },
  });
}

// `auditoria` descreve quem originou o disparo (ver src/auditoria.js). Todo envio de
// orientação passa por aqui, então o registro na trilha nunca deixa de ser gravado.
async function enviarOrientacaoTemplate(destination, templateName, auditoria = {}) {
  try {
    const resultado = await enviarTemplate({
      ...payloadBase(destination),
      template: {
        name: templateName,
        language: config.templates.language,
        components: [],
      },
    });
    registrarOrientacao({ ...auditoria, destination, template: templateName, resultado });
    return resultado;
  } catch (erro) {
    registrarOrientacao({ ...auditoria, destination, template: templateName, erro });
    throw erro;
  }
}

// Envia o template único de orientação (config.templates.orientacao) com o texto da
// planilha dividido nas variáveis de body do template.
// `auditoria` descreve quem originou o disparo (ver src/auditoria.js).
async function enviarOrientacaoComTexto(destination, partes, auditoria = {}) {
  const template = config.templates.orientacao;
  const tamanhoTexto = partes.reduce((total, parte) => total + parte.trim().length, 0);
  try {
    const resultado = await enviarTemplate({
      ...payloadBase(destination),
      template: {
        name: template,
        language: config.templates.language,
        components: [{
          type: "body",
          parameters: partes.map((p) => ({ type: "text", text: p })),
        }],
      },
    });
    registrarOrientacao({ ...auditoria, destination, template, tamanhoTexto, resultado });
    return resultado;
  } catch (erro) {
    registrarOrientacao({ ...auditoria, destination, template, tamanhoTexto, erro });
    throw erro;
  }
}

async function enviarLembrete(destination, { nomePaciente, dataFormatada, horario, nomeProfissional }) {
  return enviarTemplate({
    ...payloadBase(destination),
    template: {
      name: config.templates.lembrete,
      language: config.templates.language,
      components: [{
        type: "body",
        parameters: [
          { type: "text", text: nomePaciente || "Paciente" },
          { type: "text", text: dataFormatada },
          { type: "text", text: horario || "" },
          { type: "text", text: nomeProfissional || "" },
        ],
      }],
    },
  });
}

module.exports = { enviarTemplate, enviarConfirmacao, enviarOrientacaoTemplate, enviarOrientacaoComTexto, enviarLembrete };
