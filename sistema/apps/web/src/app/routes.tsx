import { lazy } from 'react';
import { createBrowserRouter, createHashRouter, Link, Navigate, useLocation, useRouteError, type RouteObject } from 'react-router';
import { AppShell } from '@/components/layout/app-shell';
import { FinanceGate } from '@/components/layout/finance-gate';
import { Button } from '@/components/ui/button';
import { IS_DEMO } from '@/lib/demo';
import { SITE_PATH, SitePage } from '@/features/site/site-entry';
import { MFA_ENROLLMENT_PATH } from '@/features/auth/mfa-enrollment';

const LoginPage = lazy(() => import('@/features/auth/pages/login'));
const RegisterPage = lazy(() => import('@/features/auth/pages/register'));
const ForgotPasswordPage = lazy(() => import('@/features/auth/pages/forgot-password'));
const ResetPasswordPage = lazy(() => import('@/features/auth/pages/reset-password'));
const MfaEnrollmentPage = lazy(() => import('@/features/auth/pages/mfa-enrollment'));
const InvitePage = lazy(() => import('@/features/workspaces/pages/invite'));
// Client onboarding sent by the office (no login; `#/o/<token>` in the demo).
const PublicOnboardingPage = lazy(() => import('@/features/onboarding/pages/public-onboarding'));
const PublicDeliveryPage = lazy(() => import('@/features/deliveries/pages/public-delivery'));
const TermsPage = lazy(() => import('@/features/legal/pages/legal').then((m) => ({ default: m.TermsPage })));
const PrivacyPage = lazy(() => import('@/features/legal/pages/legal').then((m) => ({ default: m.PrivacyPage })));
const DashboardPage = lazy(() => import('@/features/dashboard/pages/dashboard'));
const StatementPage = lazy(() => import('@/features/statement/pages/statement'));
const PayablesPage = lazy(() => import('@/features/transactions/pages/payables'));
const ReceivablesPage = lazy(() => import('@/features/transactions/pages/receivables'));
const BoletosPage = lazy(() => import('@/features/boletos/pages/boletos'));
const TransfersPage = lazy(() => import('@/features/transfers/pages/transfers'));
const AccountsPage = lazy(() => import('@/features/accounts/pages/accounts'));
const CardsPage = lazy(() => import('@/features/cards/pages/cards'));
const CardDetailPage = lazy(() => import('@/features/cards/pages/card-detail'));
const CategoriesPage = lazy(() => import('@/features/categories/pages/categories'));
const GoalsPage = lazy(() => import('@/features/goals/pages/goals'));
const ContactsPage = lazy(() => import('@/features/contacts/pages/contacts'));
const ClientsPage = lazy(() => import('@/features/clients/pages/clients'));
// The client page (UX 2.3): the same component in both areas, each in its shell.
const ClientPage = lazy(() => import('@/features/clients/pages/client-page'));
const ReportsPage = lazy(() => import('@/features/reports/pages/reports'));
const ClientReportPage = lazy(() => import('@/features/reports/pages/client-report'));
const SettingsPage = lazy(() => import('@/features/settings/pages/settings'));
// Gestão de tarefas: Início, Tarefas, Auditoria, Recorrentes, Processos, Clientes, Relatórios, Cadastros.
const GestaoLayout = lazy(() => import('@/features/tasks/gestao-layout'));
const MyAreaPage = lazy(() => import('@/features/tasks/pages/my-area'));
const TaskHomePage = lazy(() => import('@/features/tasks/pages/home'));
const TasksPage = lazy(() => import('@/features/tasks/pages/tasks'));
const TaskAuditPage = lazy(() => import('@/features/tasks/pages/audit'));
const RecurringTasksPage = lazy(() => import('@/features/tasks/pages/recurring'));
const ProcessesPage = lazy(() => import('@/features/tasks/pages/processes'));
const TaskReportsPage = lazy(() => import('@/features/tasks/pages/task-reports'));
const RegistryReportPage = lazy(() => import('@/features/tasks/pages/registry-report'));
const TaskClientsPage = lazy(() => import('@/features/tasks/pages/clients'));
const TaskRegistryPage = lazy(() => import('@/features/tasks/pages/registry'));
// Phase 3: the contract template editor (`office`) and the contract of a client (finance).
const ContractEditorPage = lazy(() => import('@/features/office/pages/contract-editor'));
const ClientContractPage = lazy(() => import('@/features/office/pages/client-contract'));
// Yearly fee adjustment in batch (contract clause 3) and its letters.
const FeeAdjustmentPage = lazy(() => import('@/features/fee-adjustments/pages/fee-adjustment'));
const ServicePricesPage = lazy(() => import('@/features/service-prices/pages/service-prices'));
const FeeAdjustmentLettersPage = lazy(() => import('@/features/fee-adjustments/pages/letters'));

function NotFound() {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
      <p className="eyebrow text-brand-text">Erro 404</p>
      <h1 className="text-title font-semibold tracking-tight">Página não encontrada</h1>
      <p className="text-body-sm text-muted">O endereço acessado não existe ou foi movido.</p>
      <Button asChild className="mt-2">
        <Link to="/">Voltar ao início</Link>
      </Button>
    </div>
  );
}

/**
 * Error boundary of every route (audit 13/12/2026, W13-2): the router's default screen prints the error
 * message and stack. This one says nothing about the error (it goes to the console only) and offers a
 * reload, which also fixes a screen whose code changed after an update.
 */
function RouteError() {
  const error = useRouteError();
  console.error(error);
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
      <h1 className="text-title font-semibold tracking-tight">Algo deu errado</h1>
      <div className="mt-2 flex gap-2">
        <Button onClick={() => window.location.reload()}>Recarregar</Button>
        <Button variant="outline" onClick={() => window.location.assign(IS_DEMO ? '#/' : '/')}>
          Voltar ao início
        </Button>
      </div>
    </div>
  );
}

/** /contatos became /fornecedores (clients have their own page): keep the query (?editar=<id>). */
function LegacyContactsRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/fornecedores${search}`} replace />;
}

const appRoutes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  { path: '/cadastro', element: <RegisterPage /> },
  { path: '/esqueci-senha', element: <ForgotPasswordPage /> },
  { path: '/redefinir-senha', element: <ResetPasswordPage /> },
  // Mandatory two-step verification (`REQUIRE_MFA`): outside the shell, like the login.
  { path: MFA_ENROLLMENT_PATH, element: <MfaEnrollmentPage /> },
  { path: '/convite/:token', element: <InvitePage /> },
  // Same screen after the token leaves the address bar (it stays in the history state).
  { path: '/convite', element: <InvitePage /> },
  { path: '/termos', element: <TermsPage /> },
  { path: '/privacidade', element: <PrivacyPage /> },
  { path: '/o/:token', element: <PublicOnboardingPage /> },
  { path: '/d/:token', element: <PublicDeliveryPage /> },
  // The office's public site, signed in or not (visitors also get it at `/`, see AppShell).
  { path: SITE_PATH, element: <SitePage /> },
  {
    path: '/',
    element: <AppShell />,
    children: [
      // Gestão de tarefas: the start page of everyone after login.
      {
        element: <GestaoLayout />,
        children: [
          { index: true, element: <TaskHomePage /> },
          { path: 'tarefas', element: <TasksPage /> },
          { path: 'tarefas/auditoria', element: <TaskAuditPage /> },
          { path: 'tarefas/recorrentes', element: <RecurringTasksPage /> },
          { path: 'tarefas/processos', element: <ProcessesPage /> },
          { path: 'tarefas/clientes', element: <TaskClientsPage /> },
          { path: 'tarefas/clientes/:id', element: <ClientPage /> },
          { path: 'tarefas/relatorios', element: <TaskReportsPage /> },
          { path: 'tarefas/relatorios/cadastro', element: <RegistryReportPage /> },
          { path: 'tarefas/cadastros', element: <TaskRegistryPage /> },
          // Common route (the rail stays the current area's), in this layout for the task sheets.
          { path: 'minha-area', element: <MyAreaPage /> },
        ],
      },
      // Financeiro (administrators): the same addresses as before, the panel moved to /financeiro.
      // Collaborators see "Acesso restrito" at these URLs and none of these pages mount.
      {
        element: <FinanceGate />,
        children: [
          { path: 'financeiro', element: <DashboardPage /> },
          { path: 'extrato', element: <StatementPage /> },
          { path: 'contas-a-pagar', element: <PayablesPage /> },
          { path: 'contas-a-receber', element: <ReceivablesPage /> },
          { path: 'boletos', element: <BoletosPage /> },
          { path: 'transferencias', element: <TransfersPage /> },
          { path: 'contas', element: <AccountsPage /> },
          { path: 'cartoes', element: <CardsPage /> },
          { path: 'cartoes/:id', element: <CardDetailPage /> },
          { path: 'categorias', element: <CategoriesPage /> },
          { path: 'tabela-de-servicos', element: <ServicePricesPage /> },
          { path: 'metas', element: <GoalsPage /> },
          { path: 'clientes', element: <ClientsPage /> },
          { path: 'clientes/:id', element: <ClientPage /> },
          { path: 'clientes/:id/contrato', element: <ClientContractPage /> },
          { path: 'clientes/reajuste', element: <FeeAdjustmentPage /> },
          { path: 'clientes/reajuste/:id/cartas', element: <FeeAdjustmentLettersPage /> },
          { path: 'fornecedores', element: <ContactsPage /> },
          // Old address of the suppliers page (bookmarks, links in e-mails).
          { path: 'contatos', element: <LegacyContactsRedirect /> },
          { path: 'relatorios', element: <ReportsPage /> },
          { path: 'relatorios/cliente/:id', element: <ClientReportPage /> },
        ],
      },
      { path: 'configuracoes', element: <SettingsPage /> },
      { path: 'configuracoes/contrato', element: <ContractEditorPage /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];

/** Every top-level route catches its errors (and its children's) with {@link RouteError}. */
export const routes: RouteObject[] = appRoutes.map((route) => ({ ...route, errorElement: <RouteError /> }));

// The demo build is served from a single static page, so it routes on the URL hash.
export function createAppRouter() {
  return (IS_DEMO ? createHashRouter : createBrowserRouter)(routes);
}
