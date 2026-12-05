require('dotenv').config({ quiet: true });
const express = require('express');
const swaggerUi = require('swagger-ui-express');
const openApi = require('./docs/openapi');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createRestPool } = require('./config/restDatabase');
const createImageStore = require('./services/imageStore');
const createLogger = require('./middleware/logger');
const auth = require('./middleware/auth');
const errorHandler = require('./middleware/errorHandler');
const pagesRoutes = require('./routes/pages');
const imageRoutes = require('./routes/fileImages');
const restApi = require('./routes/restApi');
const AppError = require('./services/errors');

function createApp(options = {}) {
  const app = express();
  const restPool = options.restPool ?? createRestPool();
  const store = createImageStore(options.dataFile || process.env.DATA_FILE || path.join(__dirname, 'data/images.json'));
  const logger = createLogger(options.logFile || process.env.LOG_FILE || path.join(__dirname, 'logs/app.log'), options.logConsole !== false);
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.locals.formatDate = value => new Date(value).toLocaleString('ru-RU');
  app.locals.flushLogs = logger.flush;
  app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.set('X-Request-Id', req.requestId);
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(auth);
  app.use(logger.middleware);
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/openapi.json', (req, res) => res.json(openApi));
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(null, {
    customSiteTitle: 'Swagger UI — Конвертер изображений',
    swaggerOptions: { url: '/openapi.json', docExpansion: 'none', validatorUrl: null }
  }));
  app.use('/api/v1', restApi(options.apiToken ?? process.env.API_TOKEN, logger.checkWritable, restPool));
  app.use(express.json({ limit: '16kb', strict: true }));
  app.use(express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 20 }));
  const requireAdmin = (req, res, next) => {
    if (!req.user.isAuth) return next(new AppError(403, 'FORBIDDEN', 'Это действие доступно только администратору.'));
    next();
  };
  app.use('/api/images', imageRoutes(store, requireAdmin));
  app.use('/', pagesRoutes(store, logger, requireAdmin));
  app.use((req, res) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) return res.status(404).json({ error: 'Ресурс не найден.' });
    res.status(404).render('404', { url: req.originalUrl });
  });
  app.use((err, req, res, next) => {
    if (err.status === 404 && !req.path.startsWith('/api/')) {
      return res.status(404).render('404', { url: req.originalUrl });
    }
    next(err);
  });
  app.use(errorHandler);
  return app;
}

async function start() {
  const port = process.env.PORT || 3000;
  const pool = createRestPool();
  try {
    await pool.query('SELECT id FROM rest_images LIMIT 0');
    const app = createApp({ restPool: pool });
    const server = app.listen(port);
    await once(server, 'listening');
    console.log(`Сервер: http://localhost:${port}`);
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;

    const shutdown = () => {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      server.close(async () => {
        try {
          await app.locals.flushLogs();
        } finally {
          await pool.end();
        }
      });
      server.closeIdleConnections();
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    await pool.end();
    throw error;
  }
}

if (require.main === module) {
  start().catch(error => {
    console.error('Не удалось запустить сервер:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { createApp };
