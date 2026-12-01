// Análise de conformidade legal e sugestões de melhoria sobre a apuração mensal.
import { fmtDur, fmtDate } from './time.js';

const brl = (v) => (v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const ALERT_INFO = {
  INTRA_SUPRIMIDO: { nivel: 'alto', titulo: 'Intervalo intrajornada suprimido', base: 'CLT art. 71 §4º; Súm. 437 TST' },
  INTERJORNADA: { nivel: 'alto', titulo: 'Descanso entre jornadas inferior ao mínimo', base: 'CLT art. 66; OJ 355 SDI-1; Súm. 110 TST' },
  HE_ACIMA_LIMITE: { nivel: 'medio', titulo: 'Horas extras acima de 2h diárias', base: 'CLT art. 59 caput' },
  JORNADA_EXCESSIVA: { nivel: 'alto', titulo: 'Jornada diária acima de 10 horas', base: 'CLT art. 59; NR-17 (fadiga)' },
  INTERVALO_EXCESSIVO: { nivel: 'medio', titulo: 'Intervalo superior a 2 horas', base: 'CLT art. 71 caput (exige acordo escrito ou CCT)' },
  MARCACAO_IMPAR: { nivel: 'medio', titulo: 'Marcações ímpares/incompletas', base: 'Portaria MTP 671/2021 — tratamento de marcações' },
  SEM_MARCACAO: { nivel: 'medio', titulo: 'Dias previstos sem marcação', base: 'Lei 605/49 art. 6º (falta injustificada afeta DSR)' },
  FERIADO_TRABALHADO: { nivel: 'medio', titulo: 'Trabalho em feriado', base: 'Lei 605/49 art. 9º; Súm. 146 TST' },
  FALTA_INJUSTIFICADA: { nivel: 'info', titulo: 'Ausências não abonadas', base: 'Lei 605/49 art. 6º — perda do DSR da semana' },
};

export function analyzeMonth(result) {
  const { days, totais, valores, employee, rules, banco } = result;
  const active = days.filter((d) => !d.futuro);
  const alertas = [];
  const sugestoes = [];

  // alertas diários agregados
  const byCode = new Map();
  for (const d of active) for (const a of d.alertas || []) {
    if (!byCode.has(a.codigo)) byCode.set(a.codigo, []);
    byCode.get(a.codigo).push(d.date);
  }
  for (const [codigo, datas] of byCode) {
    const info = ALERT_INFO[codigo] || { nivel: 'info', titulo: codigo, base: '' };
    alertas.push({ codigo, ...info, dias: datas, detalhe: `${datas.length} dia(s): ${datas.slice(0, 8).map(fmtDate).join(', ')}${datas.length > 8 ? '…' : ''}` });
  }

  // 7 dias consecutivos de trabalho (art. 67 CLT; OJ 410 SDI-1)
  let streak = 0;
  let streakStart = null;
  const longos = [];
  for (const d of active) {
    if (d.trabalhadoReal > 0) {
      if (!streak) streakStart = d.date;
      streak++;
      if (streak === 7) longos.push(streakStart);
    } else streak = 0;
  }
  if (longos.length) alertas.push({ codigo: 'DSR_SETIMO_DIA', nivel: 'alto', titulo: 'Sete ou mais dias seguidos sem descanso semanal', base: 'CF art. 7º XV; CLT art. 67; OJ 410 SDI-1 (pagamento em dobro)', dias: longos, detalhe: `Sequências iniciadas em ${longos.map(fmtDate).join(', ')}` });

  // domingos: nenhum de folga no mês
  const domingos = active.filter((d) => new Date(`${d.date}T12:00:00Z`).getUTCDay() === 0);
  if (domingos.length >= 3 && domingos.every((d) => d.trabalhadoReal > 0)) {
    alertas.push({ codigo: 'SEM_DOMINGO', nivel: 'medio', titulo: 'Nenhum domingo de folga no mês', base: 'Lei 605/49 art. 1º; Lei 10.101/2000 art. 6º par. único (comércio: 1 domingo a cada 3 semanas)', dias: domingos.map((d) => d.date), detalhe: 'Revise a escala de revezamento.' });
  }

  // registro britânico
  const comPonto = active.filter((d) => d.punches?.length >= 2 && d.exp?.periodos?.length);
  const britanicos = comPonto.filter((d) => {
    const prev = d.exp.periodos.flat();
    return prev.length === d.punches.length && prev.every((t, i) => t === d.punches[i]);
  });
  if (britanicos.length >= 10 && britanicos.length / comPonto.length >= 0.8) {
    alertas.push({ codigo: 'PONTO_BRITANICO', nivel: 'alto', titulo: 'Marcações invariáveis ("ponto britânico")', base: 'Súm. 338 III TST — cartões inválidos como prova; ônus da prova passa ao empregador', dias: britanicos.map((d) => d.date), detalhe: `${britanicos.length} de ${comPonto.length} dias com horários idênticos ao previsto.` });
    sugestoes.push({ titulo: 'Adotar registro eletrônico fidedigno', detalhe: 'Implante REP-C/REP-A/REP-P (Portaria MTP 671/2021) e oriente o registro real de entrada e saída; registros uniformes são desconsiderados em juízo.', impacto: 'Reduz risco de condenação com base na jornada alegada pelo empregado.' });
  }

  alertas.sort((a, b) => ['alto', 'medio', 'info'].indexOf(a.nivel) - ['alto', 'medio', 'info'].indexOf(b.nivel));

  // ---- sugestões ----
  const diasTrab = totais.diasTrabalhados || 0;
  const diasComHE = active.filter((d) => d.extras > 0).length;
  const habitual = diasTrab > 0 && (diasComHE / diasTrab >= 0.5 || totais.extras >= 20 * 60);
  if (habitual && !banco) {
    sugestoes.push({
      titulo: 'Horas extras habituais — avaliar compensação ou banco de horas',
      detalhe: `HE em ${diasComHE} de ${diasTrab} dias (${fmtDur(totais.extras)}). HE habituais integram DSR (Súm. 172), 13º (Súm. 45), férias (Súm. 151) e FGTS (Súm. 63). Alternativas: banco de horas por acordo individual escrito com compensação em até 6 meses (CLT art. 59 §5º) ou compensação no mesmo mês (art. 59 §6º).`,
      impacto: `Custo mensal estimado de HE + reflexo DSR: ${brl(valores.heTotal + valores.dsr)}.`,
    });
  }
  const salario = Number(employee.salario) || 0;
  if (salario && valores.total > salario * 0.6) {
    sugestoes.push({ titulo: 'Redimensionar quadro ou escala', detalhe: `Adicionais do mês (${brl(valores.total)}) superam 60% do salário-base. Compare com o custo de uma contratação adicional ou revise a escala de trabalho.`, impacto: 'Possível redução de custo e de passivo trabalhista.' });
  }
  if (totais.intraSuprimido > 0) {
    sugestoes.push({ titulo: 'Garantir a fruição do intervalo intrajornada', detalhe: `Foram ${fmtDur(totais.intraSuprimido)} de intervalo suprimido. A supressão gera pagamento indenizatório com adicional de ${rules.intrajornada.pct}% (art. 71 §4º). CCT pode reduzir o intervalo para 30 min (art. 611-A III).`, impacto: `Custo no mês: ${brl(valores.intra)}.` });
  }
  if (totais.interSuprimido > 0) {
    sugestoes.push({ titulo: 'Respeitar 11h entre jornadas', detalhe: 'Ajuste trocas de turno e horas extras de fim de dia; o tempo suprimido é pago como hora extra (OJ 355 SDI-1).', impacto: `Custo no mês: ${brl(valores.inter)}.` });
  }
  if (totais.noturno > 0 && active.filter((d) => d.noturno > 0).length >= diasTrab / 2) {
    sugestoes.push({ titulo: 'Adicional noturno habitual integra a remuneração', detalhe: 'Pago com habitualidade, o adicional noturno integra o salário para todos os efeitos (Súm. 60 I TST) e incide sobre as HE noturnas (OJ 97 SDI-1).', impacto: `Adicional noturno do mês: ${brl(valores.noturno + valores.oj97)}.` });
  }
  if (banco && banco.saldo > 0) {
    sugestoes.push({ titulo: 'Programar compensação do banco de horas', detalhe: `Saldo positivo de ${fmtDur(banco.saldo)}. Horas não compensadas no prazo (${rules.bancoHoras.prazoMeses} meses por acordo individual) devem ser pagas como extras (art. 59 §3º).`, impacto: 'Evita pagamento acumulado com adicional na rescisão ou no vencimento.' });
  }
  if (byCode.has('MARCACAO_IMPAR') || byCode.has('SEM_MARCACAO')) {
    sugestoes.push({ titulo: 'Tratar marcações pendentes antes do fechamento', detalhe: 'Solicite justificativa ao empregado, lance atestados/abonos ou corrija marcações com registro de motivo (Portaria 671/2021 exige trilha das alterações).', impacto: 'Evita descontos indevidos e inconsistências na folha.' });
  }
  if (totais.debito > 0 && !banco) {
    sugestoes.push({ titulo: 'Atrasos e saídas antecipadas', detalhe: `Débito de ${fmtDur(totais.debito)} no mês. Avalie lançar atestados/declarações pendentes; faltas injustificadas podem implicar perda do DSR (Lei 605/49 art. 6º).`, impacto: `Desconto potencial: ${brl(valores.descontoDebito)}.` });
  }
  return { alertas, sugestoes };
}
