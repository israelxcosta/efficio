// CNAB 400 Bradesco (cobrança): build the remessa and read the retorno. Pure module (no I/O).
// Layout: Bradesco "Manual de Procedimentos Operacionais para Troca de Arquivos — Cobrança" (mar/2023).

export type ISODate = string; // YYYY-MM-DD

export type RemessaBoleto = {
  occurrence: '01' | '02';
  nossoNumero: number;
  documentNumber: string;
  dueDate: ISODate;
  issueDate: ISODate;
  amount: number; // cents
  discount: number; // cents, 0 = none
  payer: { document: string; name: string; address: string; zipCode: string };
  firstMessage: string; // <= 12
  summary: string; // <= 60
  messages: [string, string, string, string];
};

export type RemessaInput = {
  company: { code: string; name: string };
  account: { agency: string; account: string; accountDv: string; carteira: string };
  issuer: 'company' | 'bank';
  sequence: number;
  date: ISODate;
  fineBps: number; // 200 = 2%
  interestMonthlyBps: number; // 100 = 1% per month
  test?: boolean;
  boletos: RemessaBoleto[];
};

export type RetornoItem = {
  nossoNumero: number;
  occurrence: string;
  occurrenceDate: ISODate;
  creditDate: ISODate | null;
  amount: number;
  paid: number;
  discount: number;
  interest: number;
  fee: number;
  reasons: string[];
};

export type Retorno = { companyCode: string; date: ISODate; items: RetornoItem[] };

const RECORD = 400;
const MAX_TEST_BOLETOS = 10;
const MIN_MESSAGE = 41; // manual, nota 1

export function cnabText(value: string, size: number): string {
  const clean = value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 .,/&()$+-]/g, ' ');
  return clean.slice(0, size).padEnd(size, ' ');
}

export function cnabNumber(value: number | string, size: number): string {
  const digits = String(value).replace(/\D/g, '');
  return digits.slice(-size).padStart(size, '0');
}

// Módulo 11 base 7 over carteira(2) + nossoNumero(11).
export function bradescoNossoNumeroDv(carteira: string, nossoNumero: number): string {
  const base = cnabNumber(carteira, 2) + cnabNumber(nossoNumero, 11);
  let sum = 0;
  for (let i = 0; i < base.length; i++) {
    sum += Number(base[base.length - 1 - i]) * (2 + (i % 6));
  }
  const rest = sum % 11;
  if (rest === 0) return '0';
  if (rest === 1) return 'P';
  return String(11 - rest);
}

function ddmmaa(date: ISODate): string {
  const [y = '', m = '', d = ''] = date.split('-');
  return `${d}${m}${y.slice(-2)}`;
}

function fromDdmmaa(value: string): ISODate | null {
  if (!/^\d{6}$/.test(value) || value === '000000') return null;
  return `20${value.slice(4, 6)}-${value.slice(2, 4)}-${value.slice(0, 2)}`;
}

function money(cents: number): string {
  const [int = '0', dec = '00'] = (Math.abs(cents) / 100).toFixed(2).split('.');
  return `${int.replace(/\B(?=(\d{3})+$)/g, '.')},${dec}`;
}

// Fewer than 41 filled positions: complete with "." up to 41 (manual, nota 1).
function padMessage(line: string): string {
  const text = cnabText(line, 80).trimEnd();
  if (text === '') return '';
  return text.length < MIN_MESSAGE ? text.padEnd(MIN_MESSAGE, '.') : text;
}

export function boletoMessages(items: { description: string; amount: number }[]): {
  lines: [string, string, string, string];
  summary: string;
} {
  const SEP = ' / ';
  // an over-long description is shortened so " R$ <valor>" always fits in 80
  const texts = items.map((i) => {
    const price = ` R$ ${money(i.amount)}`;
    return cnabText(i.description, 80 - price.length).trimEnd() + price;
  });
  const lines: string[] = ['', '', '', ''];
  const cur = () => lines[line] ?? '';
  let line = 0;
  let used = 0;
  for (const text of texts) {
    const next = cur() === '' ? text : cur() + SEP + text;
    if (next.length <= 80) {
      lines[line] = next;
      used++;
    } else if (cur() !== '' && line < 3) {
      line++;
      lines[line] = text;
      used++;
    } else break;
  }
  if (used < texts.length) {
    // last line must end with "+N ITENS"; drop items from it until it fits
    for (;;) {
      const hidden = texts.length - used;
      const tag = `+${hidden} ITENS`;
      const candidate = cur() === '' ? tag : `${cur()}${SEP}${tag}`;
      if (candidate.length <= 80) {
        lines[line] = candidate;
        break;
      }
      const cut = cur().lastIndexOf(SEP);
      if (cut < 0) {
        used--; // the single item on this line is hidden too
        lines[line] = `+${texts.length - used} ITENS`;
        break;
      }
      lines[line] = cur().slice(0, cut);
      used--;
    }
  }
  return {
    lines: lines.map(padMessage) as [string, string, string, string],
    summary: summarize(items.map((i) => cnabText(i.description, 80).trim())),
  };
}

function summarize(descriptions: string[]): string {
  if (descriptions.length === 0) return '';
  if (descriptions.length === 1) return (descriptions[0] ?? '').slice(0, 60);
  const word = (d: string) => (d.split(' ')[0] ?? '').replace(/[.,]+$/, '');
  if (descriptions.length === 2) return `${word(descriptions[0] ?? '')} E ${word(descriptions[1] ?? '')}`.slice(0, 60);
  const rest = descriptions.length - 2;
  return `${word(descriptions[0] ?? '')}, ${word(descriptions[1] ?? '')} E ${rest} ${rest === 1 ? 'SERVICO' : 'SERVICOS'}`.slice(0, 60);
}

export function remessaFileName(date: ISODate, daySequence: number, test?: boolean): string {
  const [, m = '', d = ''] = date.split('-');
  return `CB${d}${m}${cnabNumber(daySequence, 2)}.${test ? 'TST' : 'REM'}`;
}

/** Juros de mora por dia (posições 161–173): the monthly rate over 30 days, rounded to the cent. The PDF prints the same value. */
export function dailyInterest(amount: number, interestMonthlyBps: number): number {
  return Math.round((amount * interestMonthlyBps) / 10000 / 30);
}

export function buildRemessa(input: RemessaInput): string {
  if (input.test && input.boletos.length > MAX_TEST_BOLETOS) {
    throw new Error(`Arquivo de teste aceita no maximo ${MAX_TEST_BOLETOS} boletos.`);
  }
  const records: string[] = [];
  const push = (body: string) => {
    if (body.length !== 394) throw new Error(`CNAB record body must be 394 chars, got ${body.length}`);
    records.push(body + cnabNumber(records.length + 1, 6));
  };
  const { account, company } = input;
  const carteira = cnabNumber(account.carteira, 2);

  push(
    '01REMESSA01' +
      cnabText('COBRANCA', 15) +
      cnabNumber(company.code, 20) +
      cnabText(company.name, 30) +
      '237' +
      cnabText('BRADESCO', 15) +
      ddmmaa(input.date) +
      ' '.repeat(8) +
      'MX' +
      cnabNumber(input.sequence, 7) +
      ' '.repeat(277),
  );

  const interestPerDay = (amount: number) => dailyInterest(amount, input.interestMonthlyBps);

  for (const b of input.boletos) {
    const nn = cnabNumber(b.nossoNumero, 11);
    const dv = bradescoNossoNumeroDv(carteira, b.nossoNumero);
    const doc = b.payer.document.replace(/\D/g, '');
    const zip = cnabNumber(b.payer.zipCode, 8);
    const hasDiscount = b.discount > 0;
    const messages = b.messages.map(padMessage);
    const hasMessages = messages.some((m) => m !== '');
    push(
      '1' +
        '0'.repeat(19) +
        '0' +
        cnabNumber(carteira, 3) +
        cnabNumber(account.agency, 5) +
        cnabNumber(account.account, 7) +
        cnabText(account.accountDv, 1) +
        cnabText(`EF${nn}`, 25) +
        '000' +
        (input.fineBps > 0 ? '2' : '0') +
        cnabNumber(input.fineBps, 4) +
        nn +
        dv +
        '0'.repeat(10) +
        (input.issuer === 'company' ? '2' : '1') +
        ' ' +
        ' '.repeat(11) +
        '2' +
        '  ' +
        b.occurrence +
        cnabText(b.documentNumber, 10) +
        ddmmaa(b.dueDate) +
        cnabNumber(b.amount, 13) +
        '0'.repeat(8) +
        '12' +
        'N' +
        ddmmaa(b.issueDate) +
        '0000' +
        cnabNumber(interestPerDay(b.amount), 13) +
        (hasDiscount ? ddmmaa(b.dueDate) : '000000') +
        cnabNumber(hasDiscount ? b.discount : 0, 13) +
        '0'.repeat(26) +
        (doc.length > 11 ? '02' : '01') +
        cnabNumber(doc, 14) +
        cnabText(b.payer.name, 40) +
        cnabText(b.payer.address, 40) +
        cnabText(b.firstMessage, 12) +
        zip +
        cnabText(b.summary, 60),
    );
    if (hasMessages) {
      push(
        '2' +
          messages.map((m) => m.padEnd(80, ' ')).join('') +
          '0'.repeat(38) +
          ' '.repeat(7) +
          cnabNumber(carteira, 3) +
          cnabNumber(account.agency, 5) +
          cnabNumber(account.account, 7) +
          cnabText(account.accountDv, 1) +
          nn +
          dv,
      );
    }
  }
  push('9' + ' '.repeat(393));
  // Every record ends with CR LF (0D0A). No 0x1A after the trailer: the Net Empresa validator read it as a
  // 1-byte record and refused the file ("tamanho do registro inválido", owner 18/12/2026, CB181201.REM).
  return records.join('\r\n') + '\r\n';
}

export function parseRetorno(text: string): Retorno {
  const lines = text
    .replace(/\x1A/g, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '');
  const first = lines[0] ?? '';
  if (!first.startsWith('02RETORNO01COBRANCA')) {
    throw new Error('Arquivo invalido: nao e um retorno de cobranca CNAB 400 (esperado cabecalho 02RETORNO01COBRANCA).');
  }
  if (first.slice(76, 79) !== '237') throw new Error('Arquivo invalido: o retorno nao e do Bradesco (banco 237).');
  let companyCode = '';
  let date = '';
  const items: RetornoItem[] = [];
  const slice = (l: string, from: number, to: number) => l.slice(from - 1, to); // 1-based inclusive
  const cents = (l: string, from: number, to: number) => Number(slice(l, from, to).trim() || '0');
  for (const line of lines) {
    if (line[0] === '0') {
      companyCode = slice(line, 27, 46).trim();
      date = fromDdmmaa(slice(line, 95, 100)) ?? '';
    } else if (line[0] === '1') {
      const reasonsRaw = slice(line, 319, 328).padEnd(10, ' ');
      const reasons: string[] = [];
      for (let i = 0; i < 10; i += 2) {
        const r = reasonsRaw.slice(i, i + 2);
        if (r.trim() !== '' && r !== '00') reasons.push(r);
      }
      items.push({
        nossoNumero: Number(slice(line, 71, 81)),
        occurrence: slice(line, 109, 110),
        occurrenceDate: fromDdmmaa(slice(line, 111, 116)) ?? '',
        creditDate: fromDdmmaa(slice(line, 296, 301)),
        amount: cents(line, 153, 165),
        paid: cents(line, 254, 266),
        discount: cents(line, 241, 253),
        interest: cents(line, 267, 279),
        fee: cents(line, 176, 188),
        reasons,
      });
    }
  }
  return { companyCode, date, items };
}
