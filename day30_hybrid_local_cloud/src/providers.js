/**
 * Provider factory. With the env hard gate (`DAY30_OFFLINE=1`) the cloud
 * provider is not constructed at all (contract A5/A7): no key read path is
 * exercised and no cloud client exists. Per-request `mode=offline` is a routing
 * gate: a client created at startup is never called (0 attempts/egress/cost).
 */
import { createLocalProvider } from './provider-ollama.js';
import { createCloudProvider } from './provider-deepseek.js';

function disabledCloud(reason, message) {
  return {
    name: 'cloud',
    model: null,
    available: false,
    unavailable_reason: reason,
    unavailable_message: message,
    call: async () => {
      const error = new Error(message);
      error.code = 'cloud_unavailable';
      throw error;
    },
  };
}

export function createProviders({ config, env = process.env, fetchImpl = globalThis.fetch }) {
  const local = createLocalProvider({ config, env, fetchImpl });
  const envOffline = env.DAY30_OFFLINE === '1' || env.DAY30_OFFLINE === 'true';
  const keyPresent = typeof env.DEEPSEEK_API_KEY === 'string' && env.DEEPSEEK_API_KEY.trim() !== '';
  let cloud;
  let cloudConstructed = false;

  if (envOffline) {
    cloud = disabledCloud('offline_env', 'offline mode: cloud transport is hard-closed');
  } else if (!keyPresent) {
    cloud = disabledCloud(
      'no_api_key',
      'the cloud API key is not set in the gateway environment; cloud is disabled',
    );
  } else {
    cloud = createCloudProvider({ config, env, fetchImpl });
    cloudConstructed = true;
  }

  return {
    local,
    cloud,
    envOffline,
    cloudConfigured: keyPresent && !envOffline,
    cloudConstructed,
  };
}
