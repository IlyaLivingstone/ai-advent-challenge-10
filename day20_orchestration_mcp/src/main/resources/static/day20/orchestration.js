/* Day 20: панель трёх MCP-серверов — статус, каталог, коллизии и длинный сценарий. */
(function () {
    'use strict';

    const $ = id => document.getElementById(id);
    const UI = {
        view: $('orchestrationExperiment'),
        summary: $('orchSummary'),
        servers: $('orchServerList'),
        toolsMeta: $('orchToolsMeta'),
        collisions: $('orchCollision'),
        tools: $('orchToolList'),
        status: $('orchStatus'),
        result: $('orchScenarioResult'),
        normal: $('orchNormalButton'),
        failure: $('orchFailureButton'),
        refresh: $('orchRefreshButton')
    };
    const state = {status: null, tools: null, busy: false, interval: null};

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function clear(node) {
        if (node) node.replaceChildren();
    }

    function text(value) {
        return value === null || value === undefined || value === '' ? '—' : String(value);
    }

    function pretty(value) {
        if (value === null || value === undefined) return '—';
        if (typeof value === 'string') return value;
        try { return JSON.stringify(value, null, 2); } catch { return String(value); }
    }

    function duration(ms) {
        const value = Number(ms);
        if (!Number.isFinite(value)) return '—';
        return value < 1000 ? `${value} мс` : `${(value / 1000).toFixed(2)} с`;
    }

    function scenarioChatText(data) {
        const modeLabel = data.mode === 'failure'
            ? 'Проверка отказа crm'
            : 'Длинный сценарий MCP';
        const lines = [`### ${modeLabel}`];
        lines.push(data.ok
            ? '**Итог:** успешно'
            : `**Итог:** остановлен${data.stopReason ? ` — \`${data.stopReason}\`` : ''}`);
        if (data.report) {
            lines.push(`- report: \`${text(data.report.path)}\` · ${text(data.report.size)} Б · verified ${text(data.report.verified)}`);
        }
        lines.push('');
        lines.push('**Вызовы:**');
        const steps = Array.isArray(data.steps) ? data.steps : [];
        steps.forEach(step => {
            const state = step.ok ? 'ok' : step.unavailable ? 'unavailable' : 'error';
            lines.push(`- ${step.index}. \`${step.namespacedName}\` — ${state} · ${duration(step.durationMs)}`);
            if (!step.ok && step.error) lines.push(`  - ${step.error}`);
        });
        const structured = steps.map(step => step.result && step.result.structuredContent).filter(Boolean);
        const project = structured.find(value => value.project)?.project;
        const customer = structured.find(value => value.customer)?.customer;
        const tickets = structured.find(value => Array.isArray(value.tickets));
        if (project) {
            lines.push('');
            lines.push(`**Проект:** \`${project.id}\` «${project.name}» · customerId \`${project.customerId}\``);
        }
        if (customer) {
            lines.push(`**Клиент:** \`${customer.id}\` «${customer.name}» · plan ${text(customer.plan)}`);
        }
        if (tickets) {
            lines.push(`**Тикеты:** ${tickets.tickets.length}`);
        }
        if (!data.ok && data.error) {
            lines.push('');
            lines.push(`**Ошибка:** ${data.error}`);
        }
        return lines.join('\n');
    }

    async function saveScenarioToChat(data) {
        const chatText = scenarioChatText(data);
        const sessionId = typeof window.currentAgentSessionId === 'function'
            ? window.currentAgentSessionId() : null;
        let messageIndex;
        if (sessionId) {
            try {
                const saved = await request('/api/agent/scenario-note', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({sessionId, text: chatText})
                });
                messageIndex = saved && saved.messageIndex;
            } catch (error) {
                UI.status.textContent = 'Сценарий выполнен, но заметка в чат не сохранена: ' + error.message;
            }
        }
        if (typeof window.day20OrchestrationResult === 'function') {
            window.day20OrchestrationResult(chatText, messageIndex);
        }
    }

    async function request(url, options) {
        const response = await fetch(url, Object.assign({headers: {'Accept': 'application/json'}}, options || {}));
        const raw = await response.text();
        let data = null;
        if (raw) {
            try { data = JSON.parse(raw); } catch { data = {error: raw}; }
        }
        if (!response.ok) {
            throw new Error((data && (data.message || data.error)) || `HTTP ${response.status}`);
        }
        return data;
    }

    function stateClass(value) {
        return String(value || '').toLowerCase().replace(/[^a-z]/g, '');
    }

    function renderSummary(status) {
        clear(UI.summary);
        if (!status) {
            UI.summary.appendChild(element('span', 'muted-small', 'Нет данных статуса'));
            return;
        }
        const bits = [
            ['READY', status.readyCount],
            ['FAILED', status.failedCount],
            ['CLOSED', status.closedCount],
            ['tools', status.toolCount],
            ['collisions', Array.isArray(status.collisions) ? status.collisions.length : 0]
        ];
        bits.forEach(([label, value]) => {
            const chip = element('span', label === 'FAILED' && Number(value) > 0 ? 'bad' : null);
            chip.appendChild(document.createTextNode(label + ' '));
            chip.appendChild(element('b', null, text(value)));
            UI.summary.appendChild(chip);
        });
    }

    function serverCard(server) {
        const stateName = stateClass(server.state);
        const card = element('article', `orch-server state-${stateName || 'unknown'}`);
        const head = element('div', 'orch-server-head');
        head.appendChild(element('h3', null, text(server.name)));
        head.appendChild(element('span', `orch-state state-${stateName}`, text(server.state)));
        card.appendChild(head);

        const meta = element('div', 'orch-server-meta');
        meta.appendChild(element('span', null, `${text(server.kind)} · ${text(server.transport)}`));
        meta.appendChild(element('span', null, ` · tools: ${text(server.toolCount)}`));
        if (server.endpoint) meta.appendChild(element('div', null, `endpoint: ${server.endpoint}`));
        if (server.url) meta.appendChild(element('div', null, `url: ${server.url}`));
        if (server.command) meta.appendChild(element('div', null, `command: ${server.command}`));
        if (server.serverInfo) {
            meta.appendChild(element('div', null,
                `serverInfo: ${text(server.serverInfo.name)} ${text(server.serverInfo.version)} · protocol ${text(server.serverInfo.protocolVersion)}`));
        }
        card.appendChild(meta);

        if (server.lastError) {
            card.appendChild(element('div', 'orch-server-error', server.lastError));
        }

        const actions = element('div', 'orch-server-actions');
        const reconnect = element('button', null, 'Reconnect');
        reconnect.type = 'button';
        reconnect.addEventListener('click', () => connectionAction(server.name, 'reconnect', reconnect));
        const shutdown = element('button', 'danger', 'Shutdown');
        shutdown.type = 'button';
        shutdown.addEventListener('click', () => connectionAction(server.name, 'shutdown', shutdown));
        actions.appendChild(reconnect);
        actions.appendChild(shutdown);
        card.appendChild(actions);
        return card;
    }

    function renderServers(status) {
        clear(UI.servers);
        if (!status || !Array.isArray(status.servers) || !status.servers.length) {
            UI.servers.appendChild(element('span', 'muted-small', 'Соединения не инициализированы'));
            return;
        }
        status.servers.forEach(server => UI.servers.appendChild(serverCard(server)));
    }

    function renderTools(tools) {
        clear(UI.tools);
        clear(UI.collisions);
        if (!tools) {
            UI.toolsMeta.textContent = '—';
            UI.tools.appendChild(element('span', 'muted-small', 'Нет данных tools/list'));
            return;
        }
        const items = Array.isArray(tools.tools) ? tools.tools : [];
        UI.toolsMeta.textContent = `${items.length} инструментов · ${(tools.servers || []).length} серверов`;
        const collisions = Array.isArray(tools.collisions) ? tools.collisions : [];
        if (collisions.length) {
            UI.collisions.hidden = false;
            collisions.forEach(collision => {
                const row = element('div', null,
                    `Коллизия ${text(collision.remoteName)}: ${collision.servers.join(' / ')}`);
                UI.collisions.appendChild(row);
            });
        } else {
            UI.collisions.hidden = true;
        }
        const servers = Array.isArray(tools.servers) && tools.servers.length
            ? tools.servers
            : [...new Set(items.map(item => item.server))];
        servers.forEach(serverName => {
            const group = items.filter(item => item.server === serverName);
            if (!group.length) return;
            UI.tools.appendChild(element('div', 'orch-tool-server', serverName));
            group.forEach(tool => {
                const details = element('details', 'orch-tool');
                const summary = element('summary');
                summary.appendChild(element('b', null, tool.name));
                summary.appendChild(element('span', 'orch-tool-remote', tool.remoteName));
                details.appendChild(summary);
                details.appendChild(element('p', 'orch-tool-desc', text(tool.description)));
                details.appendChild(element('pre', null, pretty(tool.inputSchema)));
                UI.tools.appendChild(details);
            });
        });
    }

    function stepCard(step) {
        const details = element('details', `orch-step ${step.ok ? 'ok' : 'bad'}`);
        const summary = element('summary');
        summary.appendChild(element('span', 'orch-step-order', step.index));
        summary.appendChild(element('span', 'orch-step-name', `${step.namespacedName} → ${text(step.server)}`));
        summary.appendChild(element('span', 'orch-step-time', duration(step.durationMs)));
        details.appendChild(summary);
        const body = element('div', 'orch-step-body');
        body.appendChild(element('b', null, 'arguments'));
        body.appendChild(element('pre', null, pretty(step.arguments)));
        body.appendChild(element('b', null, step.ok ? 'result' : 'error'));
        body.appendChild(element('pre', step.ok ? null : 'bad',
            step.ok ? pretty(step.result) : text(step.error)));
        details.appendChild(body);
        return details;
    }

    function renderScenario(data) {
        clear(UI.result);
        if (!data) {
            UI.status.textContent = '—';
            UI.result.appendChild(element('span', 'muted-small', 'Нет результата'));
            return;
        }
        const head = element('div', 'orch-result-head');
        head.appendChild(element('b', data.ok ? 'orch-result-ok' : 'orch-result-bad', data.ok ? 'OK' : 'STOP'));
        head.appendChild(element('span', null, `режим: ${text(data.mode)} · ${duration(data.durationMs)}`));
        if (data.report) {
            head.appendChild(element('span', null,
                `report: ${data.report.exists ? 'written' : 'missing'} · verified ${text(data.report.verified)}`));
        }
        UI.result.appendChild(head);
        if (data.stopReason) {
            UI.result.appendChild(element('div', 'orch-stop', `stopReason: ${data.stopReason}`));
        }
        if (data.error) {
            UI.result.appendChild(element('div', 'orch-stop', data.error));
        }
        const steps = Array.isArray(data.steps) ? data.steps : [];
        const list = element('ol', 'orch-steps');
        steps.forEach(step => list.appendChild(stepCard(step)));
        UI.result.appendChild(list);
        if (data.report) {
            UI.result.appendChild(element('div', `orch-report ${data.report.verified ? '' : 'bad'}`,
                `файл: ${text(data.report.path)} · ${text(data.report.size)} Б · verified ${text(data.report.verified)}`));
        }
        UI.result.scrollIntoView({block: 'nearest'});
        UI.status.textContent = `${steps.length} шагов · ${data.ok ? 'успешно' : data.stopReason || 'остановлен'}`;
    }

    async function refresh() {
        if (!UI.summary) return;
        try {
            const [status, tools] = await Promise.all([
                request('/api/orchestration/status'),
                request('/api/orchestration/tools')
            ]);
            state.status = status;
            state.tools = tools;
            renderSummary(status);
            renderServers(status);
            renderTools(tools);
            UI.status.textContent = 'Готово';
        } catch (error) {
            UI.summary.textContent = 'Ошибка: ' + error.message;
            UI.servers.replaceChildren(element('p', 'muted-small', error.message));
            UI.toolsMeta.textContent = '—';
        }
    }

    async function runChatScenario(mode) {
        if (state.busy) return;
        if (typeof window.day20RunOrchestrationChat !== 'function') {
            UI.status.textContent = 'Перезагрузите страницу: чат ещё не инициализирован.';
            return;
        }
        state.busy = true;
        UI.normal.disabled = true;
        UI.failure.disabled = true;
        UI.status.textContent = mode === 'failure'
            ? 'Перевожу crm в FAILED и отправляю промпт в чат…'
            : 'Отправляю промпт в чат…';
        try {
            const started = await window.day20RunOrchestrationChat(mode);
            await refresh();
            if (mode === 'failure') {
                UI.status.textContent = started
                    ? 'Промпт отправлен в чат. crm FAILED; ответ и trace — в чате.'
                    : 'Не удалось отправить промпт.';
            } else {
                UI.status.textContent = started
                    ? 'Промпт отправлен в чат. Ход выполнения — в чате.'
                    : 'Не удалось отправить промпт.';
            }
        } catch (error) {
            UI.status.textContent = 'Ошибка запуска: ' + error.message;
        } finally {
            state.busy = false;
            UI.normal.disabled = false;
            UI.failure.disabled = false;
        }
    }

    async function connectionAction(server, action, button) {
        if (state.busy) return;
        state.busy = true;
        button.disabled = true;
        UI.status.textContent = `${server}: ${action}…`;
        try {
            await request(`/api/orchestration/connections/${encodeURIComponent(server)}/${action}`, {
                method: 'POST'
            });
            await refresh();
            UI.status.textContent = `${server}: ${action} выполнен`;
        } catch (error) {
            UI.status.textContent = `${server}: ${action} — ${error.message}`;
        } finally {
            state.busy = false;
            button.disabled = false;
        }
    }

    function bind() {
        if (!UI.view) return;
        UI.normal.addEventListener('click', () => runChatScenario('normal'));
        UI.failure.addEventListener('click', () => runChatScenario('failure'));
        UI.refresh.addEventListener('click', refresh);
        if (state.interval) clearInterval(state.interval);
        state.interval = setInterval(() => {
            if (UI.view.hidden || state.busy) return;
            refresh().catch(() => {});
        }, 10000);
        window.refreshOrchestrationPanel = refresh;
        if (typeof showExperiment === 'function') {
            showExperiment('orchestration');
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind, {once: true});
    } else {
        bind();
    }
})();
