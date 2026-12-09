/**
 * DSH Host plugin entry: the lifecycle service, the DSH main-chat observer and
 * the loopback Host API for the right-sidebar panel.
 *
 * The profile's only LLM route is `@deepseek-ai/dsh-llm-pi-ai` -> local Ollama
 * (apps/dsh-profile-local-llm/cordis.patch.yml). This plugin never registers a
 * provider and never talks to a cloud endpoint.
 */

import { createApiHandler } from './api.js';
import {
  API_ROOT,
  DEFAULT_BASE_URL,
  PROFILE_CATALOG,
  DEFAULT_MODEL,
} from './constants.js';
import { DshObserver } from './observe.js';
import { OllamaClient } from './ollama.js';
import { LifecycleService } from './service.js';

export const name = '@ilyalivingstone/dsh-local-llm-lab';
export const inject = ['webServer', 'llm', 'agents'];

function resolveBaseURL(config) {
  return process.env.LOCAL_LLM_BASE_URL
    || config?.baseURL
    || process.env.OLLAMA_BASE_URL
    || DEFAULT_BASE_URL;
}

function resolveModel(config) {
  return process.env.LOCAL_LLM_MODEL
    || config?.model
    || DEFAULT_MODEL;
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console;
  const ollama = new OllamaClient({
    baseURL: resolveBaseURL(config),
  });
  const service = new LifecycleService({
    ollama,
    model: resolveModel(config),
    catalog: config.catalog ?? PROFILE_CATALOG,
    config: config.lifecycle ?? {},
    logger,
    now: () => Date.now(),
  });
  const observer = new DshObserver({
    service,
    ollama,
    agents: ctx.agents,
    logger,
    config: config.lifecycle ?? {},
  });

  ctx.effect(() => {
    const disposeService = service.start();
    const disposeObserver = observer.start();
    return () => {
      disposeObserver();
      disposeService();
      observer.dispose();
    };
  }, 'local-llm-lab: lifecycle watchdogs');

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    try {
      observer.onAssistantStream(agent, frame);
    } catch (error) {
      logger.warn?.(`[local-llm-lab] assistant-stream observer failed: ${String(error)}`);
    }
  }, { global: true });

  ctx.on('session/event', (session, event) => {
    try {
      observer.onSessionEvent(session, event);
    } catch (error) {
      logger.warn?.(`[local-llm-lab] session observer failed: ${String(error)}`);
    }
  }, { global: true });

  ctx.on('agent/error', payload => {
    try {
      observer.onAgentError(payload);
    } catch (error) {
      logger.warn?.(`[local-llm-lab] agent error observer failed: ${String(error)}`);
    }
  }, { global: true });

  ctx.on('agent/status', payload => {
    try {
      observer.onAgentStatus(payload);
    } catch (error) {
      logger.warn?.(`[local-llm-lab] agent status observer failed: ${String(error)}`);
    }
  }, { global: true });

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_ROOT,
    handler: createApiHandler({ service, observer, logger }),
  }), 'local-llm-lab: loopback Host API');

  logger.info?.(`[local-llm-lab] local Ollama ${ollama.baseURL}, model ${service.model}`);
}

export { LifecycleService, DshObserver, OllamaClient };
