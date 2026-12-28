import express from 'express';
import path from 'path';
import { createTutorialsRouter } from './routes/tutorials.js';
import { createRuntimeRouter } from './routes/runtime.js';
import { createLabRouter } from './routes/lab.js';
import { createPackagesRouter } from './routes/packages.js';
import { createSavesRouter } from './routes/saves.js';
import { createStepsRouter } from './routes/steps.js';
import { createCommandsRouter } from './routes/commands.js';
import { createLiveStateRouter } from './routes/liveState.js';
import { createFsRouter } from './routes/fs.js';
import { createDevRouter } from './routes/dev.js';
import { errorHandler } from './http/errorMiddleware.js';
import { withRuntimeTraceReason } from './runtime/RuntimeTrace.js';

export function createApp(services) {
  const { config } = services;
  const app = express();
  app.use(express.json({ limit: '8mb' }));

  const nodeModules = config.nodeModulesDir;
  app.use('/vendor/monaco-editor', express.static(path.join(nodeModules, 'monaco-editor')));
  app.use('/vendor/xterm', express.static(path.join(nodeModules, '@xterm/xterm')));
  app.use('/vendor/addon-fit', express.static(path.join(nodeModules, '@xterm/addon-fit')));
  app.use('/vendor/addon-web-links', express.static(path.join(nodeModules, '@xterm/addon-web-links')));
  app.use('/vendor/marked', express.static(path.join(nodeModules, 'marked')));
  app.use('/vendor/dompurify', express.static(path.join(nodeModules, 'dompurify')));
  app.use('/shared', express.static(config.sharedDir));
  app.use(express.static(config.clientDir));

  app.use((req, res, next) => {
    const reason = `http:${req.method} ${req.path}`;
    withRuntimeTraceReason(reason, () => next());
  });

  app.use(createTutorialsRouter(services));
  app.use(createRuntimeRouter(services));
  app.use(createLabRouter(services));
  app.use(createPackagesRouter(services));
  app.use(createSavesRouter(services));
  app.use(createStepsRouter(services));
  app.use(createCommandsRouter(services));
  app.use(createLiveStateRouter(services));
  app.use(createFsRouter(services));
  app.use(createDevRouter(services));
  app.use(errorHandler);

  return app;
}
