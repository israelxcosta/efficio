import Fastify, { type FastifyError, type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { Redis } from 'ioredis';
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { sql } from 'drizzle-orm';
import type { ApiError } from '@effinance/shared';
import { env, jobsEnabledOf } from './env';
import { runDailyJobs } from './jobs/daily';
import { DAILY_DIGEST_LOCK_KEY, DIGEST_SCHEDULE, runDailyDigest } from './jobs/daily-digest';
import { advisoryLock, startDailyScheduler } from './jobs/scheduler';
import { createDb, type Database } from './db/client';
import { setSecurityLogSink } from './lib/audit';
import { authPlugin } from './lib/auth';
import { configureKeyring } from './lib/crypto/keyring';
import { AppError, ForbiddenError, fromDatabaseError } from './lib/errors';
import { rateLimitKey } from './lib/ip';
import { serializeError, serializeRequest } from './lib/log';
import { auditLogRetentionMonths, billingEnabled, type Platform } from './lib/platform';
import { OutboxMailer } from './lib/mail-outbox';
import { tenantRoutes } from './lib/tenant-routes';
import { authRoutes } from './modules/auth/routes';
import { billingRoutes } from './modules/billing/routes';
import { openFinanceWebhookRoutes } from './modules/open-finance/routes';
import { settleOpenFinanceJobs } from './modules/open-finance/webhooks';
import { isMutation } from './modules/workspaces/access';
import { inviteRoutes, workspaceRoutes } from './modules/workspaces/routes';
import { domainRoutes, publicRoutes, scopedRoutes } from './routes';
import { createKeyProvider, createPlatform } from './setup';

declare module 'fastify' {
  interface FastifyInstance {
    /** System connection (owner role). Financial data is only touched through `req.db` (RLS). */
    db: Database;
  }
}

/** Default per-client (IP, IPv6 /64) budget of every route without a limit of its own. */
export const GLOBAL_RATE_LIMIT_PER_MINUTE = 300;

/** Readiness answers 503 when the database does not answer `select 1` within this time. */
export const READINESS_TIMEOUT_MS = 2_000;

/** Whether the database answers (`select 1`), giving up after `timeoutMs`. Never throws. */
export async function databaseReady(db: Database, timeoutMs = READINESS_TIMEOUT_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    // The failure is handled on the query itself: one that rejects after the timeout must not surface
    // as an unhandled rejection.
    const query = Promise.resolve()
      .then(() => db.execute(sql`select 1`))
      .then(
        () => true,
        () => false,
      );
    return await Promise.race([query, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * HSTS of the API responses: the same header Caddy sends for the site (deploy/Caddyfile), so the browser
 * never sees two policies for the same host. No `preload`: it is a commitment for the whole domain and
 * every subdomain, to be taken only after checking them (and then in both places at once).
 */
export const HSTS_MAX_AGE_SECONDS = 63_072_000;
export function hstsPolicy(production: boolean) {
  return production ? { maxAge: HSTS_MAX_AGE_SECONDS, includeSubDomains: true, preload: false } : false;
}

/** Generic body of a 4xx raised by the framework or a plugin (not by our code). */
export function clientErrorBody(statusCode: number): ApiError {
  if (statusCode === 413) return { error: 'payload_too_large', message: 'O conteúdo enviado é grande demais.' };
  if (statusCode === 415) return { error: 'unsupported_media_type', message: 'Envie os dados em JSON' };
  if (statusCode === 404) return { error: 'not_found', message: 'Rota não encontrada' };
  if (statusCode === 405) return { error: 'method_not_allowed', message: 'Método não permitido' };
  return { error: 'bad_request', message: 'Requisição inválida.' };
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions['logger'];
  /** Overrides of the services built from env (tests). */
  platform?: Partial<Platform>;
}

export async function buildApp(options: BuildAppOptions = {}) {
  // No personal data or secrets in logs: URLs lose personal query values and invite tokens, errors
  // lose SQL parameters and quoted values (lib/log.ts). Applied to custom logger options too.
  const logHygiene = {
    redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    serializers: { req: serializeRequest, err: serializeError },
  };
  const logger: FastifyServerOptions['logger'] =
    options.logger === undefined
      ? {
          level: env.LOG_LEVEL,
          ...logHygiene,
          ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
        }
      : typeof options.logger === 'object' && options.logger !== null
        ? { ...logHygiene, ...options.logger }
        : options.logger;
  const app = Fastify({
    logger,
    // Only the first N hops (load balancer) may set X-Forwarded-For; a client cannot spoof its IP.
    trustProxy: (_address: string, hop: number) => hop < env.TRUST_PROXY,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Bodiless POSTs (refresh, logout, cancel…) may still say application/json: treat "" as no body.
  // The default parser stays in charge otherwise (it rejects __proto__/constructor poisoning).
  const jsonParser = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    if (body === '') return done(null, undefined);
    jsonParser(req, String(body), done);
  });

  const { db, client } = createDb();
  app.decorate('db', db);
  setSecurityLogSink((level, line, message) => app.log[level](line, message));
  configureKeyring({ provider: await createKeyProvider(env, (m) => app.log.warn(m)), db });
  const basePlatform = { ...(await createPlatform(env)), ...options.platform };
  // Every e-mail goes through the log (lib/mail-outbox.ts): one at a time, retried when it can be.
  // Its own small pool (audit 03/12/2026): a delivery waits for its e-mail inside the request's
  // transaction, so logging it on the same pool could leave every connection waiting for another.
  const mailPool = createDb(undefined, { max: 2 });
  const outbox =
    basePlatform.mailer instanceof OutboxMailer
      ? basePlatform.mailer
      : new OutboxMailer(basePlatform.mailer, mailPool.db, {
          gapMs: env.NODE_ENV === 'test' ? 0 : 1000,
          dailyLimit: basePlatform.mailDailyLimit ?? env.MAIL_DAILY_LIMIT,
          log: app.log,
        });
  app.decorate('platform', { ...basePlatform, mailer: outbox, mailDailyLimit: basePlatform.mailDailyLimit ?? env.MAIL_DAILY_LIMIT });
  // Daily maintenance (retention + recurring obligations, ~03:00 America/Sao_Paulo): a single API
  // instance on the VPS. Failures are logged; the API keeps serving.
  if (jobsEnabledOf(env)) {
    const scheduler = startDailyScheduler({
      name: 'daily-maintenance',
      log: app.log,
      tryLock: advisoryLock(client),
      run: () =>
        runDailyJobs({
          db,
          billingEnabled: billingEnabled(app.platform),
          log: app.log,
          auditLogRetentionMonths: auditLogRetentionMonths(app.platform),
          mailer: app.platform.mailer,
          appUrl: app.platform.appUrl,
          drive: app.platform.drive,
        }),
    });
    // Pending tasks of each person by e-mail, 08:00 on business days (owner, 02/12/2026).
    const digest = startDailyScheduler({
      name: 'daily-digest',
      log: app.log,
      schedule: DIGEST_SCHEDULE,
      tryLock: advisoryLock(client, DAILY_DIGEST_LOCK_KEY),
      run: () => runDailyDigest({ db, mailer: app.platform.mailer, appUrl: app.platform.appUrl, log: app.log }),
    });
    // New attempts of the queued e-mails, every minute (a single API instance on the VPS).
    let retrying = false;
    const retryTimer = setInterval(() => {
      if (retrying) return;
      retrying = true;
      outbox
        .retryDue()
        .catch((err: unknown) => app.log.error({ err }, 'e-mail retry failed'))
        .finally(() => (retrying = false));
    }, 60_000);
    retryTimer.unref?.();
    app.addHook('onClose', async () => {
      scheduler.stop();
      digest.stop();
      clearInterval(retryTimer);
    });
  }
  const redis = env.REDIS_URL ? new Redis(env.REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 1 }) : null;
  app.addHook('onClose', async () => {
    // E-mails already handed over finish and are logged (at most 10 s) before the pool closes.
    await Promise.race([outbox.idle(), new Promise((r) => setTimeout(r, 10_000).unref?.())]);
    await mailPool.client.end({ timeout: 5 });
    // Webhook syncs still running use the pool.
    await settleOpenFinanceJobs();
    await client.end({ timeout: 5 });
    await redis?.quit();
  });

  // The API only serves JSON: lock everything a browser could render or embed.
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
    },
    crossOriginResourcePolicy: { policy: 'same-site' },
    // Same as `frame-ancestors 'none'` for browsers that only know the old header.
    frameguard: { action: 'deny' },
    hsts: hstsPolicy(env.NODE_ENV === 'production'),
  });
  await app.register(cors, { origin: env.CORS_ORIGIN, credentials: true });
  // Financial and personal data must not linger in browser/proxy caches (unless a route says otherwise).
  app.addHook('onSend', async (_req, reply, payload) => {
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    return payload;
  });
  // Every route has a default per-client budget (threat model T9: a route without its own limit is not
  // unlimited); routes with stricter needs set `config.rateLimit`, the health checks opt out. Keyed per
  // client IP, an IPv6 client per /64 (it controls the whole prefix): lib/ip.ts.
  await app.register(rateLimit, {
    global: true,
    max: app.platform.relaxedRateLimits ? 100_000 : GLOBAL_RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    keyGenerator: (req) => rateLimitKey(req.ip),
    ...(redis ? { redis } : {}),
  });

  // CSRF: cookies are SameSite, and in addition every state-changing request must come from an
  // allowed origin (when the browser says where it comes from) and carry JSON — a cross-site form
  // or a "simple" text/plain request is rejected.
  app.addHook('onRequest', async (req) => {
    if (!isMutation(req.method)) return;
    const origin = req.headers.origin;
    if (origin && !env.CORS_ORIGIN.includes(origin)) throw new ForbiddenError('Origem não permitida');
    const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined;
    const type = String(req.headers['content-type'] ?? '').toLowerCase();
    if (hasBody && !type.startsWith('application/json')) {
      throw new AppError(415, 'unsupported_media_type', 'Envie os dados em JSON');
    }
  });

  await app.register(authPlugin);

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const body: ApiError = {
        error: 'validation_error',
        message: error.validation[0]?.message ?? 'Dados inválidos',
        details: error.validation.map((v) => ({
          path: v.instancePath.replace(/^\//, '').replace(/\//g, '.'),
          message: v.message,
        })),
      };
      return reply.code(400).send(body);
    }
    if (error instanceof AppError) {
      const body: ApiError = { error: error.code, message: error.message, details: error.details };
      return reply.code(error.statusCode).send(body);
    }
    if (error.statusCode === 429) {
      return reply.code(429).send({ error: 'too_many_requests', message: 'Muitas tentativas. Aguarde um pouco.' });
    }
    const conflict = fromDatabaseError(error);
    if (conflict) {
      const body: ApiError = { error: conflict.code, message: conflict.message };
      return reply.code(conflict.statusCode).send(body);
    }
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      // Framework errors (parser, body size, media type…): a generic answer, never Fastify's internal
      // codes and messages (`FST_ERR_CTP_*` tell the stack and its version).
      return reply.code(error.statusCode).send(clientErrorBody(error.statusCode));
    }
    request.log.error({ err: error }, 'unhandled error');
    const body: ApiError = { error: 'internal_error', message: 'Erro inesperado. Tente novamente.' };
    return reply.code(500).send(body);
  });

  app.setNotFoundHandler((_req, reply) => {
    reply.code(404).send({ error: 'not_found', message: 'Rota não encontrada' } satisfies ApiError);
  });

  await app.register(
    async (api) => {
      // Liveness: the process answers (no dependency checked, so a database hiccup never restarts it).
      // Health checks (load balancer, deploy, Docker) are polled constantly: no rate limit.
      api.get('/health', { config: { rateLimit: false } }, async () => ({ status: 'ok' }));
      // Readiness (load balancer / deploy): the database answers. No detail leaves on failure.
      api.get('/health/ready', { config: { rateLimit: false } }, async (req, reply) => {
        if (await databaseReady(app.db)) return { status: 'ok' };
        req.log.warn('readiness check failed: database unavailable');
        return reply.code(503).send({ status: 'unavailable' });
      });
      await api.register(authRoutes, { prefix: '/auth' });
      await api.register(workspaceRoutes, { prefix: '/workspaces' });
      await api.register(inviteRoutes, { prefix: '/invites' });
      await api.register(billingRoutes, { prefix: '/billing' });
      await api.register(tenantRoutes, { routes: domainRoutes });
      for (const { prefix, plugin } of scopedRoutes) await api.register(plugin, { prefix });
      // Public: authenticated by the secret in the path (never by a session).
      await api.register(openFinanceWebhookRoutes, { prefix: '/open-finance/webhooks' });
      for (const { prefix, plugin } of publicRoutes) await api.register(plugin, { prefix });
    },
    { prefix: '/api' },
  );

  return app;
}

export type App = Awaited<ReturnType<typeof buildApp>>;
