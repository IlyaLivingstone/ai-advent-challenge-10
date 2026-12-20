"""Verify the captured Day 33 control without opening any network connections."""
import json
import sys
from decimal import Decimal
from pathlib import Path

from bench import COLOR_ANSWER, NOTE, RAG_QUERY, require


def check(path):
    rows = [json.loads(line, parse_float=Decimal) for line in Path(path).read_text().splitlines()]
    metadata = [r for r in rows if r['name'] == 'phase']
    require(len(metadata) == 5 and all(r['variant'] == 'before' and r['health']['version'] == 'day33-frozen'
                                      for r in metadata), 'not the complete frozen Day 33 profile')
    scenarios = {r['name']: r for r in rows if r['name'] != 'phase'}
    expected = dict(repeat_rag=(5, 5, 5), unique_context=(5, 5, 6), burst_distinct_users=(5, 5, 5),
                    single_user_limit=(4, 4, 4), provider_429=(1, 0, 1), provider_503=(1, 0, 1),
                    provider_timeout=(1, 0, 1), budget_guard=(1, 1, 1), model_disabled=(1, 0, 0),
                    model_restored=(1, 1, 1))
    require(set(scenarios) == {*expected, 'disabled_non_llm_read'}, 'unexpected or missing scenarios')
    for name, (requests, successes, attempts) in expected.items():
        r = scenarios[name]
        p, m = r['provider'], r['monitor_summary']
        require((len(r['results']), r['successful'], p['attempts'], m['attempts']) ==
                (requests, successes, attempts, attempts), f'{name}: logical/HTTP-attempt mismatch')
        require(p['usage_samples_known'] == m['usage_known_attempts'] == m['cost_known_attempts'],
                f'{name}: usage coverage mismatch')
        known = p['known_subtotal_usd']
        require((None if known is None else Decimal(known)) == m.get('cost_usd') and
                p['known_prompt_tokens'] == m.get('input_tokens') and p['known_completion_tokens'] == m.get('output_tokens'),
                f'{name}: telemetry does not match fixture byte accounting')
        if name.startswith('provider_'):
            require(p['total_usd'] is None and p['usage_samples_unknown'] == 1 and m['errors'] == 1,
                    f'{name}: unknown usage counted as zero or successful')
    repeat = scenarios['repeat_rag']
    require(all(r['question'] == RAG_QUERY and r['answer'] == NOTE and r['sources'] == 1 for r in repeat['results']),
            'repeated RAG did not return the checked citation')
    unique = scenarios['unique_context']
    require(sum(c['context'] for c in unique['provider_calls']) == 2 and
            all(r['answer'] == COLOR_ANSWER for r in unique['results'][1:3]) and
            unique['results'][-1]['answer'] == 'Открытых задач: 0.', 'context/tool path not exercised')
    burst = scenarios['burst_distinct_users']
    require(burst['users'] == burst['parallel'] == burst['provider_peak_in_flight'] == 5,
            'burst did not reach 5 simultaneous provider executions')
    disabled = scenarios['disabled_non_llm_read']
    require(disabled['note_preserved'] and disabled['search_status'] == 200, 'non-LLM operation unavailable')
    print('PASS: Day 33 control, 10 scenarios; independent mock and DB usage/cost agree')


if __name__ == '__main__':
    check(sys.argv[1])
