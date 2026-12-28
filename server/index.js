import { config } from './config.js';
import { createServices } from './composition.js';
import { logBootBanner } from './boot.js';
import { startRuntimeServer } from './runtimeServer.js';

const services = createServices(config);

startRuntimeServer(services, { host: config.host, port: config.port })
  .then(({ ensured }) => {
    logBootBanner({ ensured, config, ...services });
  })
  .catch(e => {
    console.error('\n❌ 启动失败:\n');
    console.error(e.message);
    process.exit(1);
  });
