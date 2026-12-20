"""Verify NAS Day 34 capture and print reproducible Markdown comparisons, offline."""
import json
import sys
from decimal import Decimal as D
from pathlib import Path
from statistics import median

from bench import COLOR_ANSWER, NOTE, RAG_QUERY, require, summarize_provider
from check_before import check as verify_before

MAIN = ('repeat_rag', 'unique_context', 'burst_distinct_users', 'single_user_limit')


def load(path):
    rows = [json.loads(line, parse_float=D) for line in Path(path).read_text().splitlines()]
    return {r['name']: r for r in rows if 'provider' in r}, rows


def validate(after, rows):
    phases = [r for r in rows if r['name'] == 'phase']
    require(len(phases) == 6 and all(r['variant'] == 'after' and r['health']['version'] == 'day34-local'
                                    for r in phases), 'not the complete Day 34 profile')
    expected = dict(repeat_rag=(5, 5, 1), unique_context=(5, 5, 6), burst_distinct_users=(5, 4, 4),
                    single_user_limit=(4, 3, 3), provider_429=(1, 1, 2), provider_503=(1, 1, 2),
                    provider_timeout=(1, 0, 2), provider_503_exhausted=(1, 0, 2), budget_guard=(1, 0, 0),
                    model_disabled=(1, 0, 0), model_disabled_rag_cold=(1, 0, 0), model_restored=(1, 1, 1))
    require(set(after) == set(expected), 'unexpected or missing Day 34 scenarios')
    for name, (requests, successes, attempts) in expected.items():
        r = after[name]
        p, m = r['provider'], r['monitor_summary']
        require(p == summarize_provider(r['provider_calls']), f'{name}: incorrect byte-derived tariff')
        for call in r['provider_calls']:
            if (u := call['usage']) is not None:
                require(u['prompt_tokens'] == (call['prompt_bytes'] + 3) // 4 and
                        u['completion_tokens'] == (call['output_bytes'] + 3) // 4,
                        f'{name}: byte-to-token calculation mismatch')
        require((len(r['results']), r['successful'], p['attempts'], m['attempts']) ==
                (requests, successes, attempts, attempts), f'{name}: request/attempt count mismatch')
        require(p['usage_samples_known'] == m['usage_known_attempts'] == m['cost_known_attempts'] and
                p['known_prompt_tokens'] == m.get('input_tokens') and p['known_completion_tokens'] == m.get('output_tokens'),
                f'{name}: usage mismatch')
        subtotal = p['known_subtotal_usd']
        require((None if subtotal is None else D(subtotal)) == m.get('cost_usd'), f'{name}: cost mismatch')
        require(r['history']['extra_turns'] == 0 and r['history']['mismatched_threads'] == 0,
                f'{name}: unexpected/missing/duplicate persisted turn')
        require(not p['usage_samples_unknown'] or p['total_usd'] is None, f'{name}: unknown usage counted as zero')
    repeat = after['repeat_rag']
    require(repeat['cache_delta'] == {'miss': 1, 'hit': 4} and
            len(repeat['provider_calls']) == 1 and repeat['provider_calls'][0]['model'] == 'deepseek-flash' and
            repeat['history']['threads'] == 5 and all(r['question'] == RAG_QUERY and r['answer'] == NOTE and
                                                   r['sources'] == 1 for r in repeat['results']),
            'cold/warm routed RAG did not return 5 checked citations with one routed wire attempt')
    unique = after['unique_context']
    require(sum(c['context'] for c in unique['provider_calls']) == 2 and
            all(r['answer'] == COLOR_ANSWER for r in unique['results'][1:3]) and
            unique['results'][-1]['answer'] == 'Открытых задач: 0.' and unique['cache_delta']['hit'] == 0 and
            {c['model'] for c in unique['provider_calls']} == {'deepseek-chat'},
            'context/tool path not preserved or comparison used an unexpected cache/model')
    burst = after['burst_distinct_users']
    require(burst['users'] == burst['parallel'] == 5 and burst['provider_peak_in_flight'] == 2 and
            burst['provider_calls'][2]['start_ms'] >= min(c['end_ms'] for c in burst['provider_calls'][:2]),
            'burst did not exercise the two provider slots and queued second wave')
    codes = dict(burst_distinct_users='llm_busy', single_user_limit='llm_rate_limited',
                 provider_timeout='llm_timeout', provider_503_exhausted='llm_unavailable',
                 budget_guard='llm_budget_exhausted', model_disabled='llm_unavailable',
                 model_disabled_rag_cold='llm_unavailable')
    for name, code in codes.items():
        failures = [r for r in after[name]['results'] if not r['ok']]
        require(len(failures) == 1 and failures[0]['code'] == code and failures[0]['message'] and
                failures[0].get('deltas', 0) == 0, f'{name}: missing or incorrect terminal refusal')
        if code in ('llm_busy', 'llm_rate_limited', 'llm_budget_exhausted'):
            require(int(failures[0]['retry_after']) > 0, f'{name}: no positive Retry-After')
        if name == 'single_user_limit':
            require(failures[0]['http'] == 429 and failures[0]['terminal'] is None, 'rate limit not before SSE')
    require(after['model_disabled_rag_cold']['cache_delta'] == {'miss': 0, 'hit': 0},
            'disabled RAG should stop before consulting the cache')
    non_llm = next(r for r in rows if r['name'] == 'disabled_non_llm_read')
    require(non_llm['note_preserved'] and non_llm['search_status'] == 200, 'non-LLM data unavailable')
    ledger = {r['point']: (r['utc_day'], D(r['charged_usd'])) for r in rows if r['name'] == 'ledger_snapshot'}
    require(len(ledger) == 4 and len({day for day, val in ledger.values()}) == 1 and
            ledger['before_tiny_budget'][1] == ledger['after_tiny_budget'][1] <= D('0.000001') and
            D('0') < ledger['final_standard_budget'][1] <= D('0.10') and
            D('0') < ledger['final_fault_budget'][1] <= D('0.15'), 'ledger exceeded a test ceiling or crossed UTC day')


def aggregate(rows):
    requests = [r for row in rows for r in row['results']]
    calls = [r for row in rows for r in row['provider_calls']]
    p = summarize_provider(calls)
    latencies = [r['ms'] for r in requests]
    refusals = sum(not r['ok'] and r.get('code') in ('llm_busy', 'llm_rate_limited', 'llm_budget_exhausted') for r in requests)
    count = sum(r['ok'] for r in requests)
    price = (D(p['total_usd']) / count).quantize(D('0.000001')) if count and p['total_usd'] is not None else '—'
    return (len(requests), count, refusals, len(requests) - count - refusals, p['attempts'],
            f"{p['usage_samples_known']}/{p['attempts']}",
            sum(row.get('cache_delta', {}).get('hit', 0) for row in rows),
            f"{p['known_prompt_tokens']}/{p['known_completion_tokens']}", p['total_usd'], price,
            f'{median(latencies):.3f}/{max(latencies):.3f}')


def table(before, after):
    print('| Набор | День | Запросы | Успехи | Отказы | Ошибки | Попытки API модели | Usage | Hits кэша | Вход/выход, токены | USD | USD/успех | Медиана/макс, мс |')
    print('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
    for title, keys in [('Основные 19', MAIN), ('Равные 10 успехов', MAIN[:2]), *((k, [k]) for k in MAIN)]:
        for day, results in ((33, before), (34, after)):
            print('|', ' | '.join(map(str, (title, day, *aggregate([results[k] for k in keys])))), '|')


def same_workload(before, after):
    for name in (*MAIN, 'provider_429', 'provider_503', 'provider_timeout', 'budget_guard',
                 'model_disabled', 'model_restored'):
        left, right = before[name], after[name]
        shape = lambda row: (row['parallel'], row['users'], row['schedule'],
                             [(r['path'], r['question']) for r in row['results']])
        require(shape(left) == shape(right), f'{name}: baseline and candidate input profiles differ')


if __name__ == '__main__':
    verify_before(sys.argv[1])
    before, _ = load(sys.argv[1])
    after, rows = load(sys.argv[2])
    validate(after, rows)
    same_workload(before, after)
    print('PASS: NAS Day 34 guard, budget, cache, history and independent usage/cost checks')
    table(before, after)
