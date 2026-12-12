/**
 * Start the Day 30 gateway on 127.0.0.1:3097.
 *
 * Optional .env (git-ignored) is loaded if present: DEEPSEEK_API_KEY,
 * DEEPSEEK_BASE_URL, DAY30_OLLAMA_URL, DAY30_OFFLINE.
 */
import fs from 'node:fs';
import path from 'node:path';

import { APP_ROOT, loadConfig } from '../src/config.js';
import { createGateway } from '../src/server.js';

const envFile = path.join(APP_ROOT, '.env');
if (fs.existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    console.error(`[day30] cannot load .env: ${error.message}`);
  }
}

const config = loadConfig();
const gateway = createGateway({ config });

try {
  const info = await gateway.start();
  const cloud = gateway.cloudStatus();
  console.log(`[day30] gateway: ${info.url}`);
  console.log(`[day30] local:   ${gateway.providers.local.model} at ${gateway.providers.local.baseUrl}`);
  console.log(
    `[day30] cloud:   ${cloud.available ? `available (${cloud.model})` : `disabled (${cloud.reason})`}`,
  );
  console.log(`[day30] offline: ${gateway.providers.envOffline ? 'yes (hard gate)' : 'no'}`);
  console.log(`[day30] threshold: ${gateway.router.defaultThreshold}`);
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    console.error(`[day30] port ${config.routing.app.port} is already in use; not starting`);
  } else {
    console.error(`[day30] failed to start: ${error.message}`);
  }
  process.exit(1);
}

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`[day30] ${signal}: shutting down`);
  await gateway.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
