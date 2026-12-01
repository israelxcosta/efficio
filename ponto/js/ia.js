// Leitura de cartões de ponto difíceis (manuscritos, relógio mecânico, fotos) com visão do Claude.
// Opcional: usa a chave de API da própria empresa, guardada apenas neste navegador.
import { isoDate, monthDays, parseHM, fmtHM } from './time.js';
import { cap } from './platform.js';

const SDK_URL = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.16.0/+esm';
export const IA_MODEL = 'claude-opus-5-5';
const KEY = 'efficio-ponto-ia';

export function iaConfig() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}
export function setIaConfig(cfg) {
  if (!cfg || !cfg.apiKey) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify(cfg));
}
export const iaDisponivel = () => !!iaConfig().apiKey;

/** Na página do Claude, a leitura usa a conta Claude de quem está usando (sem chave de API). */
export async function sampleDisponivel() {
  const sample = await cap('sample');
  if (!sample) return null;
  const lim = await sample.limits().catch(() => null);
  return lim?.images ? { sample, maxImages: lim.images.maxCount } : null;
}

const EXEMPLO_JSON = '{"funcionario":{"nome":"","cpf":"","pis":"","matricula":""},"competencia":{"mes":11,"ano":2026},"registros":[{"dia":16,"mes":11,"ano":2026,"marcacoes":["09:58","16:34"],"ocorrencia":"","confianca":"alta","observacao":""}],"observacoes":""}';

/** Lê o cartão com a capacidade "sample" (imagens). Mesmo retorno de parseTimesheetText. */
export async function readWithSample(file, { year, month, onProgress, pdfToImages } = {}) {
  const ok = await sampleDisponivel();
  if (!ok) throw new Error('A leitura com IA não está disponível nesta visualização.');
  onProgress?.('Preparando imagens…');
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  let images = [file];
  if (isPdf) images = (await pdfToImages(file, { maxPages: ok.maxImages })).images;
  images = images.slice(0, ok.maxImages);
  onProgress?.('IA lendo o cartão (pode levar até 1–2 minutos; confirme a permissão se for solicitada)…');
  const prompt = `${buildPrompt({ year, month })}

As imagens anexadas são as páginas do cartão, em ordem. Responda somente com um objeto JSON neste formato (sem texto antes ou depois):
${EXEMPLO_JSON}
"ocorrencia" deve ser um destes valores: ${OCORRENCIAS.map((o) => `"${o}"`).join(', ')}. "confianca": "alta", "media" ou "baixa".`;
  let data;
  try {
    data = await ok.sample.json(prompt, { images, modelTier: 'complex' });
  } catch (e) {
    const msg = {
      not_granted: 'Permissão para usar o Claude não concedida.',
      sampling_disabled: 'O Claude não está disponível para esta conta.',
      rate_limited: 'Limite de uso atingido. Tente novamente mais tarde.',
      image_rejected: 'Imagem recusada (formato ou tamanho). Tente outra imagem.',
      invalid_json: 'A resposta da IA não veio no formato esperado. Tente novamente.',
      refused: 'A IA recusou processar este arquivo.',
    }[e?.code];
    throw new Error(msg || `Falha na leitura por IA (${e?.code || e?.message || 'erro'}).`);
  }
  if (!data || !Array.isArray(data.registros)) throw new Error('A resposta da IA não trouxe os registros do cartão.');
  return fromClaude(data, { year, month });
}

const OCORRENCIAS = ['', 'FOLGA', 'DSR', 'FERIADO', 'ATESTADO', 'FALTA', 'FERIAS', 'COMPENSADO', 'LICENCA', 'AFASTAMENTO', 'ABONO'];
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });

export const SCHEMA = obj({
  funcionario: obj({ nome: { type: 'string' }, cpf: { type: 'string' }, pis: { type: 'string' }, matricula: { type: 'string' } }),
  competencia: obj({ mes: { type: 'integer' }, ano: { type: 'integer' } }),
  registros: {
    type: 'array',
    items: obj({
      dia: { type: 'integer' },
      mes: { type: 'integer' },
      ano: { type: 'integer' },
      marcacoes: { type: 'array', items: { type: 'string' } },
      ocorrencia: { type: 'string', enum: OCORRENCIAS },
      confianca: { type: 'string', enum: ['alta', 'media', 'baixa'] },
      observacao: { type: 'string' },
    }),
  },
  observacoes: { type: 'string' },
});

export function buildPrompt({ year, month }) {
  return `Transcreva este cartão de ponto / espelho de ponto brasileiro para JSON. Ele pode ser impresso por relógio mecânico (números em matriz de pontos, às vezes bem claros), preenchido à mão, fotografado ou escaneado, e pode ter mais de uma página (por exemplo 1ª e 2ª quinzena).

Regras:
- Crie um item em "registros" para cada dia que tenha marcações ou uma ocorrência escrita (Folga, Domingo, Feriado, Atestado, Falta, Férias etc.). Omita dias totalmente em branco.
- "marcacoes": horários no formato HH:MM, na ordem em que aconteceram (entrada, saída, entrada, saída…), lendo as colunas da esquerda para a direita (Manhã, Tarde, Extra). Ignore colunas de totais, horas extras, saldo, valores em R$ e o pequeno símbolo ou código do dia da semana que relógios mecânicos imprimem antes do horário. Traços ou riscos significam "sem marcação".
- Não invente horários. Se um número estiver ilegível ou ambíguo, transcreva o melhor palpite, use "confianca": "baixa" e explique em "observacao". Use "alta" só quando a leitura for inequívoca.
- "Domingo" escrito no lugar das marcações → "ocorrencia": "DSR"; "Folga" → "FOLGA"; "Feriado" → "FERIADO"; atestado → "ATESTADO"; falta → "FALTA"; férias → "FERIAS". Sem ocorrência → "".
- "dia": número do dia na linha do cartão. "mes" e "ano": do cabeçalho do cartão (campos Mês/Ano ou período). Se o cartão não indicar, use mes ${month} e ano ${year}, informados pelo usuário.
- "funcionario": nome, CPF, PIS e matrícula se estiverem no cartão; caso contrário, "".
- "competencia": mês e ano do cartão (0 se não houver).
- "observacoes": anote anomalias relevantes para a apuração (rasuras, horários fora de ordem, marcações manuscritas em cartão de relógio, linhas cortadas na imagem).`;
}

/** Converte a resposta do Claude para o formato do leitor de texto ({ funcionario, periodo, registros, avisos }). */
export function fromClaude(data, { year, month } = {}) {
  const f = data.funcionario || {};
  const funcionario = Object.fromEntries(Object.entries({ nome: f.nome, cpf: f.cpf, pis: f.pis, matricula: f.matricula }).filter(([, v]) => v && String(v).trim()));
  const comp = data.competencia || {};
  const avisos = [];
  if (data.observacoes && data.observacoes.trim()) avisos.push(`Observação da leitura: ${data.observacoes.trim()}`);
  const byDate = new Map();
  for (const r of data.registros || []) {
    const mes = r.mes || comp.mes || month;
    const ano = r.ano || comp.ano || year;
    if (!mes || !ano || !r.dia || r.dia < 1 || r.dia > monthDays(ano, mes).length) {
      avisos.push(`Dia inválido ignorado: ${r.dia}/${r.mes}/${r.ano}`);
      continue;
    }
    const date = isoDate(ano, mes, r.dia);
    const marcacoes = (r.marcacoes || []).map((t) => parseHM(t)).filter((m) => m !== null).map(fmtHM);
    const invalidas = (r.marcacoes || []).length - marcacoes.length;
    const rec = byDate.get(date) || { date, marcacoes: [], ocorrencia: null, raw: '', confianca: 'alta' };
    rec.marcacoes.push(...marcacoes);
    if (r.ocorrencia) rec.ocorrencia = r.ocorrencia;
    if (r.confianca !== 'alta' || invalidas || rec.marcacoes.length % 2) rec.confianca = 'baixa';
    rec.raw = [rec.raw, r.observacao, invalidas ? `${invalidas} horário(s) inválido(s)` : ''].filter(Boolean).join(' · ') || 'Leitura por IA';
    byDate.set(date, rec);
  }
  const registros = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (!registros.length) avisos.push('A IA não encontrou marcações no arquivo.');
  return { funcionario, periodo: null, registros, avisos };
}

const toBase64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

async function imageBlock(file) {
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('Imagem inválida'));
    i.src = URL.createObjectURL(file);
  });
  const scale = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const data = c.toDataURL('image/jpeg', 0.9).split(',')[1];
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } };
}

/** Lê o arquivo (imagem ou PDF) com o Claude. Retorna o mesmo formato de parseTimesheetText. */
export async function readWithClaude(file, { year, month, onProgress } = {}) {
  const { apiKey } = iaConfig();
  if (!apiKey) throw new Error('Configure a chave da API em Empresa e backup → Leitura com IA.');
  onProgress?.('Preparando arquivo para a IA…');
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  const fileBlock = isPdf
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: toBase64(await file.arrayBuffer()) } }
    : await imageBlock(file);
  onProgress?.('Carregando cliente da API…');
  const { default: Anthropic } = await import(SDK_URL);
  // A chave fica só neste navegador e vai direto para a API da Anthropic (sem servidor intermediário).
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  onProgress?.('IA lendo o cartão (pode levar até 1 minuto)…');
  let response;
  try {
    response = await client.beta.messages.create({
      model: IA_MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content: [fileBlock, { type: 'text', text: buildPrompt({ year, month }) }] }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Chave da API inválida ou revogada.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Limite de uso da API atingido. Tente novamente em instantes.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Sem conexão com a API da Anthropic.');
    if (e instanceof Anthropic.APIError) throw new Error(`Erro da API (${e.status ?? '?'}): ${e.message}`);
    throw e;
  }
  if (response.stop_reason === 'refusal') throw new Error('A IA recusou processar este arquivo.');
  if (response.stop_reason === 'max_tokens') throw new Error('Resposta da IA incompleta (arquivo muito longo). Divida o arquivo e tente de novo.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('A resposta da IA não veio no formato esperado.');
  }
  return fromClaude(data, { year, month });
}
