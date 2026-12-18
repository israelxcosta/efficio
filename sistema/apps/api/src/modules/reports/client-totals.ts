// Conferência por cliente (owner, 14/12/2026): every receivable of each client with due date in the period,
// split into fees, employee charges and the rest, with what was received and what is open. Interest, fines
// and card purchases stay out (they are not what was billed).
import { and, between, eq, isNull, sql } from 'drizzle-orm';
import { diffInDays, type ClientTotalsResponse } from '@effinance/shared';
import type { DbExecutor } from '../../db/client';
import { contacts, transactions } from '../../db/schema';
import { ValidationError } from '../../lib/errors';
import { getClientContacts } from '../clients/service';
import { ensureMaterialized } from '../transactions/series';

export async function clientTotalsReport(
  db: DbExecutor,
  workspaceId: string,
  q: { from: string; to: string; dueDate?: string },
): Promise<ClientTotalsResponse> {
  if (q.to < q.from) throw new ValidationError('Data inicial maior que a final');
  if (diffInDays(q.to, q.from) > 366 * 10) throw new ValidationError('Período máximo de 10 anos');
  await ensureMaterialized(db, workspaceId, q.to);
  const scope = and(
    eq(transactions.workspaceId, workspaceId),
    eq(transactions.type, 'income'),
    between(transactions.date, q.from, q.to),
    isNull(transactions.lateFeeOf),
    isNull(transactions.creditCardId),
  );
  // The due dates of the whole period (the filter lists them all, whatever day is chosen).
  const days = await db
    .select({
      date: transactions.date,
      clients: sql<number>`count(distinct ${transactions.contactId})::int`.mapWith(Number),
      total: sql<number>`coalesce(sum(${transactions.amount}), 0)::bigint`.mapWith(Number),
    })
    .from(transactions)
    .innerJoin(contacts, and(eq(contacts.workspaceId, transactions.workspaceId), eq(contacts.id, transactions.contactId), eq(contacts.kind, 'client')))
    .where(scope)
    .groupBy(transactions.date)
    .orderBy(transactions.date);
  const rows = await db
    .select({
      clientId: contacts.id,
      name: contacts.name,
      feeKind: transactions.feeKind,
      paid: transactions.paid,
      date: transactions.date,
      amount: sql<number>`coalesce(sum(${transactions.amount}), 0)::bigint`.mapWith(Number),
      entries: sql<number>`count(*)::int`.mapWith(Number),
      employees: sql<number>`coalesce(max(${transactions.employees}), 0)::int`.mapWith(Number),
    })
    .from(transactions)
    .innerJoin(contacts, and(eq(contacts.workspaceId, transactions.workspaceId), eq(contacts.id, transactions.contactId), eq(contacts.kind, 'client')))
    .where(and(scope, q.dueDate ? eq(transactions.date, q.dueDate) : undefined))
    .groupBy(contacts.id, contacts.name, transactions.feeKind, transactions.paid, transactions.date);

  const byClient = new Map<string, ClientTotalsResponse['items'][number]>();
  for (const r of rows) {
    const item =
      byClient.get(r.clientId) ??
      { client: { id: r.clientId, name: r.name }, document: null, dues: [], fees: 0, employees: 0, employeeCount: 0, others: 0, total: 0, received: 0, open: 0, entries: 0 };
    if (r.feeKind === 'fee') item.fees += r.amount;
    else if (r.feeKind === 'employees') {
      item.employees += r.amount;
      item.employeeCount = Math.max(item.employeeCount, r.employees);
    } else item.others += r.amount;
    item.total += r.amount;
    if (r.paid) item.received += r.amount;
    else item.open += r.amount;
    item.entries += r.entries;
    const date = String(r.date);
    let due = item.dues.find((d) => d.date === date);
    if (!due) {
      due = { date, amount: 0, open: 0 };
      item.dues.push(due);
    }
    due.amount += r.amount;
    if (!r.paid) due.open += r.amount;
    byClient.set(r.clientId, item);
  }
  // Situation per due date (Conferência, 18/12/2026) and the CPF/CNPJ under the name (decrypted).
  const documents = new Map((await getClientContacts(db, workspaceId, [...byClient.keys()])).map((c) => [c.id, c.document || null]));
  for (const item of byClient.values()) {
    item.dues.sort((a, b) => a.date.localeCompare(b.date));
    item.document = documents.get(item.client.id) ?? null;
  }
  const items = [...byClient.values()].sort((a, b) => a.client.name.localeCompare(b.client.name, 'pt-BR'));
  const total = { fees: 0, employees: 0, others: 0, total: 0, received: 0, open: 0 };
  for (const i of items) for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += i[k];
  return { items, total, dueDates: days.map((d) => ({ date: String(d.date), clients: d.clients, total: d.total })) };
}
