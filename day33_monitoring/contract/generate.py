"""Deterministic generator for our OpenAPI 3.0 subset. Python >= 3.9, no packages."""
import argparse
import json
from pathlib import Path

root = Path(__file__).resolve().parent
spec = json.loads((root / 'openapi.json').read_text())
schemas = spec['components']['schemas']
outputs = {}
java = root / 'generated/java/brain/api'
header = '// Generated from contract/openapi.json. Do not edit.\n'
java_head = 'package brain.api;\n\nimport java.util.*;\nimport jakarta.validation.constraints.*;\n\n'
kotlin = 'package brain.client\n\nimport retrofit2.http.*\n\n'
ts = ''
# Keep old Java constructors for appended optional fields.
legacy_tail = {'AgentDecisionRequest': 'selectedTaskIds', 'AgentProposal': 'changes', 'AgentReply': 'tasks',
               'Problem': 'retryAfterSeconds', 'StreamEvent': 'code', 'ConversationEvent': 'code'}


def typename(s, lang):
    if '$ref' in s:
        name = s['$ref'].split('/')[-1]
        if name not in schemas:
            raise ValueError(name)
        return name
    if s['type'] == 'array':
        item = typename(s['items'], lang)
        return f'{item}[]' if lang == 'ts' else f'List<{item}>'
    return {
        'uuid': ('UUID', 'String', 'string'),
        'date-time': ('java.time.Instant', 'String', 'string'),
        'string': ('String', 'String', 'string'),
        'integer': ('Integer', 'Int', 'number'),
        'int64': ('Long', 'Long', 'number'),
        'boolean': ('Boolean', 'Boolean', 'boolean'),
        'number': ('Double', 'Double', 'number'),
    }[s.get('format', s['type'])][('java', 'kt', 'ts').index(lang)]


for name, schema in schemas.items():
    if 'enum' in schema:
        values = ', '.join(schema['enum'])
        body = f'public enum {name} {{ {values} }}'
        kotlin += f'enum class {name} {{ {values} }}\n\n'
        ts += f'export type {name} = ' + ' | '.join(map(json.dumps, schema['enum'])) + '\n\n'
    else:
        j, k, t = [], [], []
        for field, prop in schema['properties'].items():
            required = field in schema.get('required', [])
            validation = '@NotNull ' if required else ''
            if 'maxLength' in prop:
                validation += f'@Size(min={prop["minLength"]}, max={prop["maxLength"]}) '
            j.append(f'{validation}{typename(prop, "java")} {field}')
            k.append(f'val {field}: {typename(prop, "kt")}' + ('' if required else '? = null'))
            t.append(field + ('' if required else '?') + ': ' + typename(prop, 'ts') + ('' if required else ' | null'))
        constructors = ''
        if name in legacy_tail:
            fields = list(schema['properties'])
            for end in range(fields.index(legacy_tail[name]), len(fields)):
                if fields[end] in schema.get('required', []):
                    raise ValueError(f'Expected an optional trailing {fields[end]} in {name}')
                params = ', '.join(typename(schema['properties'][f], 'java') + ' ' + f for f in fields[:end])
                constructors += (f'\n    public {name}({params}) {{\n'
                                 f'        this({", ".join(fields[:end])}, null);\n    }}\n')
        body = f'public record {name}(\n    ' + ',\n    '.join(j) + '\n) {' + constructors + '}'
        kotlin += f'data class {name}(\n    ' + ',\n    '.join(k) + '\n)\n\n'
        ts += f'export interface {name} {{\n  ' + '\n  '.join(t) + '\n}\n\n'
    outputs[java / (name + '.java')] = java_head + body + '\n'

interfaces = {}
kotlin += 'interface BrainApi {\n'
ts += '''export type Transport = (url: string, init: RequestInit) => Promise<Response>
export class ApiError extends Error {
  constructor(public status: number, public problem: Problem) { super(problem.message) }
}
export class BrainApi {
  constructor(private send: Transport = fetch.bind(globalThis)) {}
  private async request<T>(url: string, init: RequestInit, stream: boolean): Promise<T> {
    const response = await this.send(url, init)
    if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => ({code: 'HTTP', message: String(response.status)})))
    return stream ? response as T : response.json()
  }
'''
for path, entries in spec['paths'].items():
    for method, op in entries.items():
        name = op['operationId']
        group = 'Synapse' if path.startswith('/api/v1/synapse/') else 'Conversation' if path.startswith('/api/v1/conversations') else 'Agent' if '/agent/' in path else 'Tasks' if path.startswith('/api/v1/tasks') else 'Auth' if '/auth/' in path else 'Knowledge' if name in ('search', 'related', 'history', 'chat') else 'Notes'
        mime, result = next(iter(op['responses']['200']['content'].items()))
        stream = mime == 'text/event-stream'
        jt, kt, tt = ('SseEmitter', 'okhttp3.ResponseBody', 'Response') if stream else [typename(result['schema'], lang) for lang in ('java', 'kt', 'ts')]
        j, k, t, optional_k, optional_t = [], [], [], [], []
        url = path
        headers = [f"'Accept': '{mime}'"]
        for param in op.get('parameters', []):
            key, loc, s = param['name'], param['in'], param['schema']
            var = key[0].lower() + key[1:].replace('-', '')
            spring, retrofit = {'path': ('PathVariable', 'Path'), 'query': ('RequestParam', 'Query'), 'header': ('RequestHeader', 'Header')}[loc]
            if loc == 'header' and not param.get('required', False):
                j.append(f'@{spring}(value="{key}", required=false) {typename(s,"java")} {var}')
                optional_k.append(f'@{retrofit}("{key}") {var}: {typename(s,"kt")}? = null')
                optional_t.append(f'{var}?: {typename(s,"ts")}')
                headers.append(f"...({var} === undefined ? {{}} : {{ '{key}': String({var}) }})")
                continue
            j.append(f'@{spring}("{key}") {typename(s,"java")} {var}')
            k.append(f'@{retrofit}("{key}") {var}: {typename(s,"kt")}')
            t.append(f'{var}: {typename(s,"ts")}')
            expr = '${encodeURIComponent(String(' + var + '))}'
            if loc == 'header':
                headers.append(f"'{key}': {var}")
            elif loc == 'path':
                url = url.replace('{' + key + '}', expr)
            else:
                url += ('&' if '?' in url else '?') + key + '=' + expr
        payload = ''
        if 'requestBody' in op:
            s = op['requestBody']['content']['application/json']['schema']
            j.append('@jakarta.validation.Valid @RequestBody ' + typename(s, 'java') + ' body')
            k.append('@Body body: ' + typename(s, 'kt'))
            t.append('body: ' + typename(s, 'ts'))
            headers.append("'Content-Type': 'application/json'")
            payload = ', body: JSON.stringify(body)'
        t.append('signal?: AbortSignal')
        t.extend(optional_t)
        k.extend(optional_k)
        interfaces.setdefault(group, []).append(f'    @{method.title()}Mapping(path="{path}", produces="{mime}")\n    {jt} {name}(' + ', '.join(j) + ');')
        if stream:
            kotlin += '    @Streaming\n'
        kotlin += f'    @{method.upper()}("{path}")\n    suspend fun {name}(' + ', '.join(k) + f'): retrofit2.Response<{kt}>\n\n'
        ts += f'  {name}(' + ', '.join(t) + f'): Promise<{tt}> {{\n    return this.request(`{url}`, {{ method: \'{method.upper()}\', headers: {{ ' + ', '.join(headers) + ' }, signal' + payload + ' }, ' + json.dumps(stream) + ')\n  }\n'
for group, methods in interfaces.items():
    outputs[java / (group + 'Api.java')] = java_head + 'import org.springframework.web.bind.annotation.*;\nimport org.springframework.web.servlet.mvc.method.annotation.SseEmitter;\n\npublic interface ' + group + 'Api {\n' + '\n\n'.join(methods) + '\n}\n'
outputs[root / 'generated/ts/api.ts'] = ts + '}\n'
outputs[root / 'generated/kotlin/brain/client/BrainApi.kt'] = kotlin + '}\n'
parser = argparse.ArgumentParser()
parser.add_argument('--check', action='store_true')
check = parser.parse_args().check
for target, content in outputs.items():
    data = (header + content).encode()
    if check:
        if not target.is_file() or target.read_bytes() != data:
            raise SystemExit(f'Stale generated file: {target}')
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
for target in (root / 'generated').rglob('*'):
    if target.is_file() and target.suffix in ('.java', '.kt', '.ts') and target not in outputs:
        raise SystemExit(f'Remove obsolete generated file: {target}')
print(f'{len(outputs)} files {"checked" if check else "generated"}')
